/**
 * dsh-model-catalog-autosync
 *
 * Keeps the model list of every *configured* `llm-pi-ai` provider route in step
 * with what its endpoint actually serves.
 *
 * Why this exists
 * ---------------
 * The shipped `dsh-llm-pi-ai` adapter answers "which models can this provider
 * serve?" from pi-ai's installed snapshot and never contacts the endpoint, so a
 * model released after the pinned pi-ai version cannot appear, and a route the
 * user narrowed by hand stays frozen at whatever was typed. This plugin closes
 * that gap through the official seams only (`llm`, `settings`, `tools`,
 * `credentials`): it interrogates the endpoint, merges the reply into the
 * route's own `models` list, and writes it back with a revision-checked
 * settings mutation.
 *
 * Design rules
 * ------------
 * 1. No provider is hard-coded. Routes come from
 *    `llm.listConfigurableProviders()`; each route's settings namespace and
 *    path come from the same directory, so a provider added later (Kimi Code,
 *    OpenAI, a relay, a local vLLM) is picked up with no plugin change.
 * 2. Nothing is ever removed in the default `append` mode, and a route whose
 *    `models` value cannot be read is refused rather than rewritten.
 * 3. A route that still inherits the installed catalog is *not* silently
 *    narrowed: writing a live-only list would drop every catalog model the
 *    endpoint does not re-advertise. Such a route is reported as
 *    `SEED_REQUIRED` unless `seedFromListing` (or `mode: mirror`) explicitly
 *    asks for the replacement.
 * 4. `reasoningEfforts` and `compat` are never synthesized: an entry that
 *    leaves them unset inherits the catalog capability, which is more correct
 *    than anything derivable from a bare listing.
 * 5. Every failure is per route and leaves that route's configuration exactly
 *    as it was, with a stable reason code in the report.
 *
 * @module dsh-model-catalog-autosync
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CatalogUpdateManager, SUPPORTED_UPDATE_PROVIDERS } from './update-manager.js'
import { mountUpdateUi } from './update-ui.js'
import { piAiDistOf } from './runtime-catalog.js'
import { activateCatalogOverlays } from './overlay-loader.js'

/** The plugin's Cordis name. */
export const name = 'model-catalog-autosync'

/**
 * `settings` and `llm` are the two seams this plugin cannot work without.
 * `timer` is optional: `ctx.get('timer')` plus global timers are used, and a
 * profile that mounts no timer simply loses the scheduled pass.
 * `tools` and `credentials` are read through `ctx.get`, never injected.
 */
export const inject = ['settings', 'llm', 'webServer']

/** The largest delay a timer holds without wrapping. */
const MAX_TIMER_MS = 2_147_483_647

/** Protocols whose model listing this build can read. */
const LISTABLE = new Set([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
])

/** The OpenAI listing dialect, shared by every OpenAI-shaped protocol. */
const OPENAI_FAMILY = new Set(['openai-completions', 'openai-responses'])

/** Protocol guesses for providers whose route names none. */
const API_BY_PROVIDER = {
  anthropic: 'anthropic-messages',
  'anthropic-messages': 'anthropic-messages',
  google: 'google-generative-ai',
  gemini: 'google-generative-ai',
  'google-generative-ai': 'google-generative-ai',
  openai: 'openai-responses',
  'openai-responses': 'openai-responses',
  'openai-codex': 'openai-responses',
}

/** Endpoint fallbacks for routes whose catalog entry carries none. */
const FALLBACK_BASE_URL = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  deepseek: 'https://api.deepseek.com',
  moonshotai: 'https://api.moonshot.ai/v1',
  'kimi-coding': 'https://api.kimi.com/coding/v1',
  opencode: 'https://opencode.ai/inference',
  'opencode-go': 'https://opencode.ai/inference/go',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  xai: 'https://api.x.ai/v1',
  mistral: 'https://api.mistral.ai/v1',
}

/** Configuration defaults, merged over whatever the loader row supplies. */
const DEFAULTS = {
  enabled: true,
  dryRun: true,
  startupDelayMs: 15000,
  intervalMs: 6 * 60 * 60 * 1000,
  timeoutMs: 30000,
  mode: 'append',
  seedFromListing: false,
  maxModels: 2000,
  include: [],
  exclude: [],
  filterNonChat: true,
  apiOverrides: {},
  baseUrlOverrides: {},
  toolEnabled: true,
  logEveryPass: false,
  reportFile: '',
}

/**
 * Ids that are not chat models. A listing endpoint happily advertises
 * embeddings, rerankers, speech and image models, and classifier routes; none
 * of them belongs in a chat picker, and writing one into `models` would offer
 * it as a selectable model that cannot answer a conversation.
 */
const NON_CHAT_PATTERN = /(^|[-_/])(embedding|embeddings|embed|rerank|moderation|whisper|tts|dall-e|gpt-image|imagen|veo|sora|decision|classifier)([-_/]|$)/i

/** Whether a listed id looks like a chat model. */
function isChatModel(model) {
  return !NON_CHAT_PATTERN.test(model.id)
}

/** The manual refresh tool's name. */
const TOOL_NAME = 'refresh_model_catalog'

/* ------------------------------------------------------------------ helpers */

/** Read a non-empty trimmed string. */
function str(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** Read a positive integer from a number or numeric string. */
function positiveInt(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(n)) return undefined
  const t = Math.trunc(n)
  return t > 0 ? t : undefined
}

/** Read a string array, dropping everything else. */
function stringArray(value) {
  if (!Array.isArray(value)) return []
  return value.filter((entry) => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
}

/** Read a flat string record. */
function stringRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && entry.length > 0) out[key] = entry
  }
  return out
}

/** Merge the row config over the defaults. */
function readConfig(raw) {
  const source = typeof raw === 'object' && raw !== null ? raw : {}
  const config = { ...DEFAULTS }
  if (typeof source.enabled === 'boolean') config.enabled = source.enabled
  if (typeof source.dryRun === 'boolean') config.dryRun = source.dryRun
  if (typeof source.seedFromListing === 'boolean') config.seedFromListing = source.seedFromListing
  if (typeof source.toolEnabled === 'boolean') config.toolEnabled = source.toolEnabled
  if (typeof source.logEveryPass === 'boolean') config.logEveryPass = source.logEveryPass
  if (typeof source.filterNonChat === 'boolean') config.filterNonChat = source.filterNonChat
  config.startupDelayMs = Math.min(positiveInt(source.startupDelayMs) ?? DEFAULTS.startupDelayMs, MAX_TIMER_MS)
  const interval = positiveInt(source.intervalMs)
  config.intervalMs = interval === undefined ? DEFAULTS.intervalMs : Math.min(interval, MAX_TIMER_MS)
  config.timeoutMs = positiveInt(source.timeoutMs) ?? DEFAULTS.timeoutMs
  config.maxModels = positiveInt(source.maxModels) ?? DEFAULTS.maxModels
  config.mode = source.mode === 'mirror' ? 'mirror' : 'append'
  config.include = stringArray(source.include)
  config.exclude = stringArray(source.exclude)
  config.apiOverrides = stringRecord(source.apiOverrides)
  config.baseUrlOverrides = stringRecord(source.baseUrlOverrides)
  config.reportFile = str(source.reportFile) ?? ''
  return config
}

/** Follow a path through nested plain objects. */
function navigate(root, path) {
  let node = root
  for (const segment of path) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return undefined
    node = node[segment]
  }
  return node
}

/** Remove trailing slashes without touching the scheme separator. */
function trimSlashes(url) {
  let end = url.length
  while (end > 0 && url.charCodeAt(end - 1) === 47) end -= 1
  return url.slice(0, end)
}

/** A no-op logger for a context that exposes none. */
const SILENT = { info() {}, warn() {}, debug() {}, error() {} }

/* -------------------------------------------------------------- route plan */

/**
 * Decide the listing dialect for one route.
 *
 * Order: an explicit route `api`, an explicit override, a provider-name guess,
 * an endpoint sniff, then the OpenAI dialect every compatible gateway accepts.
 */
function resolveApi(provider, profile, baseURL, config) {
  const explicit = str(profile?.api) ?? str(config.apiOverrides[provider])
  if (explicit !== undefined) return explicit
  const guessed = API_BY_PROVIDER[provider]
  if (guessed !== undefined) return guessed
  const lower = baseURL.toLowerCase()
  if (lower.includes('anthropic')) return 'anthropic-messages'
  if (lower.includes('generativelanguage') || lower.includes('aiplatform')) return 'google-generative-ai'
  return 'openai-completions'
}

/**
 * Best-effort endpoint for a provider whose route and directory entry carry
 * none: read pi-ai's shipped provider data from the installation. This is what
 * makes a credential-only route such as `opencode-go` refreshable without a
 * hard-coded table, and it returns `undefined` on any layout change instead of
 * guessing.
 */
const catalogEndpointCache = new Map()

function catalogEndpoint(ctx, provider) {
  if (catalogEndpointCache.has(provider)) return catalogEndpointCache.get(provider)
  let found
  let root
  try { root = path.join(piAiDistOf(ctx), 'providers') } catch { /* optional catalog endpoint fallback */ }
  if (root !== undefined) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(root, 'data', `${provider}.json`), 'utf8'))
      for (const protocol of Object.values(data)) {
        if (typeof protocol !== 'object' || protocol === null) continue
        for (const model of Object.values(protocol)) {
          const url = str(model?.baseUrl) ?? str(model?.baseURL)
          if (url !== undefined && !url.includes('{')) {
            found = url
            break
          }
        }
        if (found !== undefined) break
      }
    } catch {
      /* not every provider ships a data file */
    }
    if (found === undefined) {
      try {
        const source = fs.readFileSync(path.join(root, `${provider}.js`), 'utf8')
        const match = /baseUrl:\s*["'`]([^"'`]+)["'`]/.exec(source)
        if (match !== null && !match[1].includes('{')) found = match[1]
      } catch {
        /* ignore an unreadable or renamed provider module */
      }
    }
  }
  catalogEndpointCache.set(provider, found)
  return found
}

/**
 * Plan one pass: which configured routes can be interrogated, and how.
 *
 * A directory entry is not a configured route — pi-ai lists every provider it
 * ships whether or not the user configured it — so the route's profile is read
 * out of the live settings value and unconfigured entries are dropped.
 */
function planRoutes({ ctx, entries, descriptors, config }) {
  const byNs = new Map(descriptors.map((descriptor) => [descriptor.ns, descriptor]))
  const include = new Set(config.include)
  const exclude = new Set(config.exclude)
  const routes = []
  const skipped = []

  for (const entry of entries) {
    const provider = entry.provider
    if (include.size > 0 && !include.has(provider)) continue
    if (exclude.has(provider)) continue

    const descriptor = byNs.get(entry.settingsNs)
    if (descriptor === undefined) {
      skipped.push({ provider, reason: 'NO_SETTINGS_FORM', detail: `namespace "${entry.settingsNs}" has no live form` })
      continue
    }
    const profile = navigate(descriptor.value, entry.settingsPath)
    if (typeof profile !== 'object' || profile === null || Array.isArray(profile)) {
      skipped.push({ provider, reason: 'NOT_CONFIGURED', detail: 'the route has no stored profile' })
      continue
    }

    const baseURL =
      str(profile.baseURL) ??
      str(config.baseUrlOverrides[provider]) ??
      str(entry.defaultBaseURL) ??
      catalogEndpoint(ctx, provider) ??
      FALLBACK_BASE_URL[provider]
    if (baseURL === undefined) {
      skipped.push({ provider, reason: 'NO_ENDPOINT', detail: 'no baseURL on the route and none known for the provider' })
      continue
    }

    const api = resolveApi(provider, profile, baseURL, config)
    if (!LISTABLE.has(api)) {
      skipped.push({ provider, reason: 'UNSUPPORTED_PROTOCOL', detail: `protocol "${api}" has no readable listing` })
      continue
    }

    // Writing `models` makes the route authoritative for every model it holds,
    // and pi-ai then needs a route-level endpoint for entries the catalog does
    // not describe. A provider that ships per-model endpoints and no
    // provider-level one (a multi-protocol gateway such as opencode-go) would
    // have all of them replaced by a single endpoint, so its catalog is read
    // but never written: the pass reports the difference instead.
    const writableEndpoint =
      str(profile.baseURL) !== undefined ||
      str(entry.defaultBaseURL) !== undefined ||
      str(config.baseUrlOverrides[provider]) !== undefined

    routes.push({
      provider,
      displayName: entry.displayName ?? provider,
      settingsNs: entry.settingsNs,
      settingsPath: entry.settingsPath,
      baseURL,
      api,
      writableEndpoint,
      // Whether this pass had to guess the dialect from the provider name or
      // endpoint rather than read it off the route.
      needsApi: str(profile.api) === undefined,
      // pi-ai also refuses a catalog-unknown model on a route without an
      // endpoint of its own, so a dictionary-only route records the one the
      // listing was read from.
      needsBaseURL: str(profile.baseURL) === undefined,
      apiKeyEnv: str(profile.apiKeyEnv),
      envNames: [...(entry.nativeAuth?.env ?? [])],
      headers: stringRecord(profile.headers),
      existingModels: 'models' in profile ? profile.models : undefined,
      catalogKnown: entry.declared === false,
    })
  }

  return { routes, skipped }
}

/* ---------------------------------------------------------------- listings */

/** The listing URL for one protocol and endpoint. */
function listingUrl(api, baseURL, apiKey) {
  const base = trimSlashes(baseURL.trim())
  if (OPENAI_FAMILY.has(api)) return `${base}/models`
  if (api === 'anthropic-messages') {
    const root = base.endsWith('/v1') ? base.slice(0, -3) : base
    return `${root}/v1/models?limit=1000`
  }
  if (api === 'google-generative-ai') {
    const root = base.includes('/v1beta') ? base : `${base}/v1beta`
    const key = apiKey === undefined ? '' : `&key=${encodeURIComponent(apiKey)}`
    return `${root}/models?pageSize=1000${key}`
  }
  throw Object.assign(new Error(`protocol "${api}" has no model listing`), { code: 'DISCOVERY_UNSUPPORTED' })
}

/** Request headers for one listing call. */
function listingHeaders(api, apiKey, extra) {
  const out = { accept: 'application/json' }
  if (api === 'anthropic-messages') {
    out['anthropic-version'] = '2023-06-01'
    if (apiKey !== undefined) out['x-api-key'] = apiKey
  } else if (api === 'google-generative-ai') {
    if (apiKey !== undefined) out['x-goog-api-key'] = apiKey
  } else if (apiKey !== undefined) {
    out.authorization = `Bearer ${apiKey}`
  }
  for (const [key, value] of Object.entries(extra ?? {})) out[key.toLowerCase()] = value
  return out
}

/** Read the first present capacity among several spellings. */
function firstCapacity(candidates) {
  for (const candidate of candidates) {
    const value = positiveInt(candidate)
    if (value !== undefined) return value
  }
  return undefined
}

/** Normalize one raw listing entry into `{ id, name?, contextWindow?, maxTokens? }`. */
function toCandidate(raw, key) {
  if (typeof raw === 'string') {
    const id = str(raw)
    return id === undefined ? undefined : { id }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const entry = raw
  // Google names models "models/gemini-…".
  const rawId = str(key) ?? str(entry.id) ?? str(entry.name)
  if (rawId === undefined) return undefined
  const id = rawId.startsWith('models/') ? rawId.slice('models/'.length) : rawId
  const name = str(entry.display_name) ?? str(entry.displayName) ?? (id === rawId ? undefined : str(entry.name))
  const topProvider = typeof entry.top_provider === 'object' && entry.top_provider !== null ? entry.top_provider : undefined
  const contextWindow = firstCapacity([
    entry.contextWindow,
    entry.context_window,
    entry.context_length,
    entry.max_input_tokens,
    entry.inputTokenLimit,
    topProvider?.context_length,
  ])
  const maxTokens = firstCapacity([
    entry.maxTokens,
    entry.max_tokens,
    entry.max_output_tokens,
    entry.max_completion_tokens,
    entry.outputTokenLimit,
    topProvider?.max_completion_tokens,
  ])
  const model = { id }
  if (name !== undefined && name !== id) model.name = name
  if (contextWindow !== undefined) model.contextWindow = contextWindow
  if (maxTokens !== undefined) model.maxTokens = maxTokens
  return model
}

/** Normalize a listing reply body into candidates, in endpoint order. */
function parseListing(payload) {
  const out = []
  const seen = new Set()
  const push = (candidate) => {
    if (candidate === undefined || seen.has(candidate.id)) return
    seen.add(candidate.id)
    out.push(candidate)
  }

  if (Array.isArray(payload)) {
    for (const entry of payload) push(toCandidate(entry))
    if (out.length === 0) throw Object.assign(new Error('the reply was an array with no readable entries'), { code: 'INVALID_LISTING' })
    return out
  }
  if (typeof payload !== 'object' || payload === null) {
    throw Object.assign(new Error('the reply was not a JSON object'), { code: 'INVALID_LISTING' })
  }

  if (Array.isArray(payload.data)) for (const entry of payload.data) push(toCandidate(entry))
  if (Array.isArray(payload.models)) {
    for (const entry of payload.models) push(toCandidate(entry))
  } else if (typeof payload.models === 'object' && payload.models !== null) {
    for (const [key, entry] of Object.entries(payload.models)) push(toCandidate(entry, key))
  }
  if (out.length === 0) {
    throw Object.assign(new Error('the reply carried no model entries this build can read'), { code: 'INVALID_LISTING' })
  }
  return out
}

/** Collect a cursor for the next page, or `undefined` at the end. */
function nextCursor(api, body) {
  if (api === 'anthropic-messages') {
    if (body?.has_more === true && str(body?.last_id) !== undefined) return { after: body.last_id }
    return undefined
  }
  if (api === 'google-generative-ai') {
    const token = str(body?.nextPageToken)
    return token === undefined ? undefined : { pageToken: token }
  }
  return undefined
}

/** Append a cursor to a listing URL. */
function withCursor(api, url, cursor) {
  if (cursor === undefined) return url
  if (api === 'anthropic-messages') {
    return cursor.after === undefined ? url : `${url}&after_id=${encodeURIComponent(cursor.after)}`
  }
  return `${url}&pageToken=${encodeURIComponent(cursor.pageToken)}`
}

/** Fetch and parse one listing page. */
async function fetchPage(url, api, apiKey, headers, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('listing timeout')), timeoutMs)
  try {
    const response = await globalThis.fetch(url, {
      method: 'GET',
      headers: listingHeaders(api, apiKey, headers),
      signal: controller.signal,
    })
    if (!response.ok) {
      throw Object.assign(new Error(`${url} answered ${response.status} ${response.statusText}`.trim()), {
        code: 'LISTING_HTTP_ERROR',
        status: response.status,
      })
    }
    try {
      return await response.json()
    } catch (error) {
      throw Object.assign(new Error(`${url} did not return JSON: ${String(error)}`), { code: 'INVALID_LISTING' })
    }
  } catch (error) {
    if (error && error.code) throw error
    throw Object.assign(new Error(`${url} failed: ${String(error)}`), {
      code: controller.signal.aborted ? 'LISTING_ABORTED' : 'LISTING_TRANSPORT_ERROR',
    })
  } finally {
    clearTimeout(timer)
  }
}

/** The listing URLs worth trying for an OpenAI-shaped gateway, most likely first. */
function openaiCandidates(baseURL) {
  const base = trimSlashes(baseURL)
  const out = [`${base}/models`]
  if (!/\/v\d+[a-z0-9]*$/i.test(base)) out.push(`${base}/v1/models`)
  return out
}

/**
 * Interrogate one endpoint. Bounded by `timeoutMs`; a hung gateway cannot stall
 * the pass. An OpenAI-shaped gateway that answers 404/405 on `{base}/models` is
 * retried at `{base}/v1/models`, because relays publish either root. Paging is
 * followed for the two dialects that publish a cursor.
 */
async function listModels({ api, baseURL, apiKey, headers, timeoutMs }) {
  if (typeof globalThis.fetch !== 'function') {
    throw Object.assign(new Error('this runtime has no global fetch'), { code: 'NO_FETCH' })
  }
  const candidates = OPENAI_FAMILY.has(api) ? openaiCandidates(baseURL) : [listingUrl(api, baseURL, apiKey)]
  let body
  let first
  let lastError
  for (const candidate of candidates) {
    try {
      body = await fetchPage(candidate, api, apiKey, headers, timeoutMs)
      first = candidate
      break
    } catch (error) {
      lastError = error
      if (error?.status !== 404 && error?.status !== 405) throw error
    }
  }
  if (body === undefined || first === undefined) {
    throw lastError ?? Object.assign(new Error('no candidate listing endpoint answered'), { code: 'LISTING_HTTP_ERROR' })
  }

  const collected = []
  const seen = new Set()
  let url = first
  for (let page = 0; page < 20; page += 1) {
    const current = page === 0 ? body : await fetchPage(url, api, apiKey, headers, timeoutMs)
    for (const model of parseListing(current)) {
      if (seen.has(model.id)) continue
      seen.add(model.id)
      collected.push(model)
    }
    const cursor = nextCursor(api, current)
    if (cursor === undefined) break
    url = withCursor(api, first, cursor)
  }

  return collected
}

/* ------------------------------------------------------------------- merge */

/** Build a stored entry for a model the route does not list yet. */
function buildEntry(live) {
  const entry = { id: live.id }
  if (live.name !== undefined) entry.name = live.name
  if (live.contextWindow !== undefined) entry.contextWindow = live.contextWindow
  if (live.maxTokens !== undefined) entry.maxTokens = live.maxTokens
  return entry
}

/** The ids a stored `models` value already covers, or a refusal. */
function readExisting(value) {
  if (value === undefined || value === null) return { ok: true, entries: [] }
  if (!Array.isArray(value)) return { ok: false, detail: `the stored "models" value is a ${typeof value}, not a list` }
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { ok: false, detail: `models[${index}] is not an object` }
    }
    if (str(entry.id) === undefined) return { ok: false, detail: `models[${index}] has no usable "id"` }
  }
  return { ok: true, entries: [...value] }
}

/**
 * Merge the live listing into the stored value.
 *
 * `append` keeps every stored entry in order and appends the ids the endpoint
 * added; `mirror` rewrites the list to exactly what the endpoint serves. A
 * route that inherits the catalog (`existing === undefined`) is refused in
 * `append` mode unless `seedFromListing` allows the one-time narrowing.
 */
function mergeModels({ existing, live, mode, seedFromListing, maxModels, treatEmptyAsInherited }) {
  const read = readExisting(existing)
  if (!read.ok) return { ok: false, reason: 'EXISTING_UNREADABLE', detail: read.detail }

  // A settings form materializes an absent list as `[]`, so an empty list on a
  // route that still inherits the catalog cannot be told apart from a
  // hand-written empty one. Treat it as inheritance, or the first pass would
  // silently narrow the catalog to whatever the endpoint happens to advertise.
  const inheritsCatalog =
    existing === undefined ||
    existing === null ||
    (treatEmptyAsInherited === true && Array.isArray(existing) && existing.length === 0)
  if (inheritsCatalog && mode === 'append' && !seedFromListing) {
    return {
      ok: false,
      reason: 'SEED_REQUIRED',
      detail:
        'the route still inherits the installed catalog; writing the live list would drop every catalog model the endpoint does not re-advertise (set seedFromListing: true or mode: mirror to allow it)',
    }
  }

  if (mode === 'mirror') {
    const models = live.slice(0, maxModels).map(buildEntry)
    return { ok: true, models, added: models.map((entry) => entry.id), kept: 0, truncated: live.length > maxModels, changed: true }
  }

  const entries = read.entries
  const kept = entries.length
  const present = new Set(entries.map((entry) => entry.id))
  const added = []
  let truncated = false
  for (const model of live) {
    if (kept + added.length >= maxModels) {
      truncated = true
      break
    }
    if (present.has(model.id)) continue
    present.add(model.id)
    entries.push(buildEntry(model))
    added.push(model.id)
  }
  return { ok: true, models: entries, added, kept, truncated, changed: added.length > 0 }
}

/* ------------------------------------------------------------------- write */

/** Persist one route's merged list through the settings seam, with a re-check. */
async function writeModels(settings, route, models) {
  const path = [...route.settingsPath, 'models']
  const ops = [{ op: 'set', path, value: models }]
  // pi-ai refuses a stored model the catalog does not describe unless the route
  // names its wire protocol. A route that only ever inherited the catalog has
  // none, so the same write records the dialect this pass interrogated with.
  if (route.needsApi) ops.push({ op: 'set', path: [...route.settingsPath, 'api'], value: route.api })
  if (route.needsBaseURL) ops.push({ op: 'set', path: [...route.settingsPath, 'baseURL'], value: route.baseURL })
  const describe = () => settings.describe().find((descriptor) => descriptor.ns === route.settingsNs)

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let revision
    try {
      revision = describe()?.revision
    } catch (error) {
      return ['SETTINGS_UNREADABLE', String(error)]
    }
    try {
      await settings.mutate(route.settingsNs, ops, revision)
    } catch (error) {
      if (attempt === 0) continue
      return ['WRITE_REJECTED', String(error)]
    }
    try {
      const written = navigate(describe()?.value, path)
      if (Array.isArray(written) && written.length >= models.length) return undefined
      return ['WRITE_NOT_APPLIED', 'the seam accepted the write but the stored value did not change']
    } catch {
      return undefined
    }
  }
  return ['WRITE_REJECTED', 'the settings seam rejected the write twice']
}

/* ---------------------------------------------------------------- the pass */

/** Resolve the credential reference a route names, falling back to its env names. */
async function resolveKey(ctx, route) {
  if (route.apiKeyEnv !== undefined) {
    const credentials = safeService(ctx, 'credentials')
    if (credentials?.resolve !== undefined) {
      try {
        const resolved = await credentials.resolve(route.apiKeyEnv)
        if (str(resolved?.value) !== undefined) return resolved.value
      } catch {
        /* fall through to the environment */
      }
    }
    if (str(process.env[route.apiKeyEnv]) !== undefined) return process.env[route.apiKeyEnv]
  }
  for (const envName of route.envNames) {
    if (str(process.env[envName]) !== undefined) return process.env[envName]
  }
  return undefined
}

/** Read a service, tolerating a profile that did not mount it. */
function safeService(ctx, key) {
  try {
    const resolved = ctx.get(key)
    return typeof resolved === 'object' && resolved !== null ? resolved : undefined
  } catch {
    return undefined
  }
}

/**
 * Run a pass outside the loader's HMR transaction.
 *
 * `apply` runs inside an HMR transaction, and Node's async context carries that
 * marker into timers created here. Writing settings starts another transaction,
 * which the loader refuses to nest. The HMR service owns the marker, so the
 * timer callback exits it before doing any work; without an HMR service the
 * wrapper is a plain call.
 */
function runOutsideTransaction(ctx, fn) {
  try {
    const executing = safeService(ctx, 'hmr')?.executing
    if (executing !== undefined && typeof executing.getStore === 'function' && typeof executing.exit === 'function') {
      if (executing.getStore() !== undefined) return executing.exit(fn)
    }
  } catch {
    /* an HMR service with another shape is not a reason to skip the pass */
  }
  return fn()
}

/** Build the per-route failure outcome. */
function failure(provider, reason, detail, extra = {}) {
  return { provider, status: 'failed', reason, detail, added: [], kept: 0, ...extra }
}

/** Run one pass. */
async function runPass(ctx, config, trigger, only, updateManager) {
  const llm = safeService(ctx, 'llm')
  const settings = safeService(ctx, 'settings')
  const logger = ctx.logger ?? SILENT
  const started = Date.now()
  const report = { at: started, trigger, routes: [], updated: 0, added: 0, failed: 0, skipped: 0, durationMs: 0 }

  if (llm?.listConfigurableProviders === undefined || settings?.mutate === undefined) {
    logger.warn('[autosync] the "llm" and "settings" services are required; the pass is inert')
    return report
  }

  let entries, descriptors
  try {
    entries = llm.listConfigurableProviders()
    descriptors = settings.describe()
  } catch (error) {
    logger.warn(`[autosync] could not read the live composition: ${String(error)}`)
    return report
  }

  const scoped = only === undefined ? config : { ...config, include: only, exclude: [] }
  const { routes, skipped } = planRoutes({ ctx, entries, descriptors, config: scoped })
  for (const entry of skipped) {
    report.routes.push({ provider: entry.provider, status: 'skipped', reason: entry.reason, detail: entry.detail, added: [], kept: 0 })
    report.skipped += 1
  }

  for (const route of routes) {
    const routeStarted = Date.now()
    const apiKey = await resolveKey(ctx, route)
    let live
    try {
      live = await listModels({
        api: route.api,
        baseURL: route.baseURL,
        apiKey,
        headers: route.headers,
        timeoutMs: config.timeoutMs,
      })
    } catch (error) {
      report.routes.push(failure(route.provider, error?.code ?? 'LISTING_ERROR', String(error?.message ?? error), {
        api: route.api,
        endpoint: route.baseURL,
        durationMs: Date.now() - routeStarted,
      }))
      report.failed += 1
      continue
    }

    if (updateManager?.handles(route.provider)) {
      // The live endpoint supplies candidate ids; Models.dev supplies the
      // per-model capabilities. These providers only write after user approval.
      await updateManager.preview(route.provider, live.map((model) => model.id))
      report.routes.push({
        provider: route.provider,
        status: 'skipped',
        reason: 'REVIEW_REQUIRED',
        added: [],
        kept: 0,
        advertised: live.length,
        filtered: live.length - (config.filterNonChat ? live.filter(isChatModel).length : live.length),
        api: route.api,
        endpoint: route.baseURL,
        durationMs: Date.now() - routeStarted,
        detail: 'catalog changes are held for review in the update popover',
      })
      report.skipped += 1
      continue
    }

    if (!route.writableEndpoint) {
      report.routes.push({
        provider: route.provider,
        status: 'skipped',
        reason: 'NEEDS_ENDPOINT',
        added: [],
        kept: 0,
        advertised: live.length,
        filtered: live.length - (config.filterNonChat ? live.filter(isChatModel).length : live.length),
        api: route.api,
        endpoint: route.baseURL,
        durationMs: Date.now() - routeStarted,
        detail:
          'the provider ships per-model endpoints and no provider-level one, so writing models would replace every model\'s own baseURL; set baseURL on the route (or baseUrlOverrides) if you want this route pinned to the live list',
      })
      report.skipped += 1
      continue
    }

    const chatLive = config.filterNonChat ? live.filter(isChatModel) : live
    const merged = mergeModels({
      existing: route.existingModels,
      live: chatLive,
      mode: config.mode,
      seedFromListing: config.seedFromListing,
      maxModels: config.maxModels,
      treatEmptyAsInherited: route.catalogKnown,
    })
    if (!merged.ok) {
      report.routes.push({
        provider: route.provider,
        status: merged.reason === 'SEED_REQUIRED' ? 'skipped' : 'failed',
        reason: merged.reason,
        detail: merged.detail,
        added: [],
        kept: 0,
        advertised: live.length,
        durationMs: Date.now() - routeStarted,
      })
      if (merged.reason === 'SEED_REQUIRED') report.skipped += 1
      else report.failed += 1
      continue
    }

    const base = {
      provider: route.provider,
      advertised: live.length,
      filtered: live.length - chatLive.length,
      kept: merged.kept,
      api: route.api,
      endpoint: route.baseURL,
      durationMs: Date.now() - routeStarted,
    }
    if (!merged.changed) {
      report.routes.push({ ...base, status: 'unchanged', added: [] })
      continue
    }
    if (config.dryRun) {
      report.routes.push({ ...base, status: 'updated', reason: 'DRY_RUN', added: merged.added, detail: 'computed but not written' })
      report.updated += 1
      report.added += merged.added.length
      continue
    }

    const writeFailure = await writeModels(settings, route, merged.models)
    if (writeFailure !== undefined) {
      report.routes.push(failure(route.provider, writeFailure[0], writeFailure[1], { ...base, advertised: live.length }))
      report.failed += 1
      continue
    }

    report.routes.push({ ...base, status: 'updated', added: merged.added, ...(merged.truncated ? { truncated: true } : {}) })
    report.updated += 1
    report.added += merged.added.length
    try {
      // Adapters publish this when their advertised catalog changes; clients
      // reload on it, so a running picker sees the new ids without a restart.
      llm.emit?.('llm/models-updated', route.provider)
    } catch {
      /* notification is optional */
    }
  }

  report.durationMs = Date.now() - started
  logReport(logger, report, config)
  persistReport(report, config)
  return report
}

/**
 * Keep the last pass on disk, so a user can see what happened without reading
 * a log stream. This file is a report, never configuration: a missing or
 * read-only home simply skips it.
 */
function persistReport(report, config) {
  try {
    const home = str(process.env.DSH_HOME) ?? path.join(os.homedir(), '.dsh')
    const file =
      config.reportFile.length > 0 ? config.reportFile : path.join(home, 'model-catalog-autosync', 'last-report.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const body = {
      at: new Date(report.at).toISOString(),
      trigger: report.trigger,
      dryRun: config.dryRun,
      mode: config.mode,
      seedFromListing: config.seedFromListing,
      updated: report.updated,
      added: report.added,
      failed: report.failed,
      skipped: report.skipped,
      durationMs: report.durationMs,
      routes: report.routes,
    }
    fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  } catch {
    /* reporting must never fail a pass */
  }
}

/** Render a pass into the log. */
function logReport(logger, report, config) {
  const changed = report.routes.filter((route) => route.status === 'updated')
  for (const route of changed) {
    const suffix = route.reason === 'DRY_RUN' ? ' (dry run: would add)' : ''
    const cap = route.truncated === true ? ` [capped at ${config.maxModels}]` : ''
    logger.info(`[autosync] ${route.provider} (${route.api}): +${route.added.length}${suffix} — ${route.added.join(', ')}${cap}`)
  }
  for (const route of report.routes) {
    if (route.status === 'failed') {
      logger.warn(`[autosync] ${route.provider}: ${route.reason} — ${route.detail ?? ''}`)
    } else if (route.status === 'skipped' && route.reason !== 'NOT_CONFIGURED') {
      logger.warn(`[autosync] ${route.provider}: skipped (${route.reason}) — ${route.detail ?? ''}`)
    }
  }
  if (changed.length === 0 && report.failed === 0 && !config.logEveryPass) return
  logger.info(
    `[autosync] ${report.trigger}: ${report.routes.length} route(s), ${report.updated} updated, ` +
      `${report.added} model(s) added, ${report.failed} failed, ${report.skipped} skipped in ${report.durationMs}ms` +
      (config.dryRun ? ' (dry run)' : ''),
  )
}

/** One-line summary for the tool result. */
function summarize(report, config) {
  const lines = [
    `${report.routes.length} route(s) examined, ${report.updated} updated, ${report.added} model(s) added, ` +
      `${report.failed} failed, ${report.skipped} skipped (${report.durationMs}ms${config.dryRun ? ', dry run' : ''})`,
  ]
  for (const route of report.routes) {
    if (route.status === 'updated') {
      lines.push(`- ${route.provider}: ${route.reason === 'DRY_RUN' ? 'would add' : 'added'} ${route.added.join(', ')}`)
    } else if (route.status === 'failed') {
      lines.push(`- ${route.provider}: failed (${route.reason}) ${route.detail ?? ''}`.trim())
    } else if (route.status === 'skipped' && route.reason !== 'NOT_CONFIGURED') {
      lines.push(`- ${route.provider}: skipped (${route.reason}) ${route.detail ?? ''}`.trim())
    }
  }
  return lines.join('\n')
}

/* -------------------------------------------------------------------- mount */

/** Build the manual refresh tool definition. */
function manualTool(run) {
  return {
    name: TOOL_NAME,
    description:
      'Query every configured model-provider route for the models its endpoint currently serves and write ' +
      'the new ids into that route\'s model list. Existing entries are kept in order; nothing is removed ' +
      'unless the plugin is configured with mirror mode. Use it after a provider releases a model, or when ' +
      'a newly added provider does not show its models in the picker.',
    parameters: {
      provider: { type: 'string', description: 'Refresh only this provider route key. Omit to refresh every configured route.' },
      dryRun: { type: 'boolean', description: 'Report what would change without writing it.' },
    },
    output: { schema: { type: 'string' } },
    execute: async (args) => {
      const provider = str(args?.provider)
      const only = provider === undefined ? undefined : [provider]
      const outcome = await run('tool', only, typeof args?.dryRun === 'boolean' ? args.dryRun : undefined)
      return summarize(outcome.report, outcome.config)
    },
  }
}

/**
 * Mount the plugin.
 *
 * @param ctx - the Cordis context.
 * @param rawConfig - the loader row's config.
 */
export function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig)
  const logger = ctx.logger ?? SILENT
  if (!config.enabled) {
    logger.info('[autosync] disabled by configuration')
    return
  }
  const settings = safeService(ctx, 'settings')
  const llm = safeService(ctx, 'llm')
  if (settings === undefined || llm === undefined) {
    logger.warn('[autosync] the "settings" and "llm" services are both required; plugin is inert')
    return
  }

  const timers = new Set()
  const clearAll = () => {
    for (const handle of timers) {
      clearTimeout(handle)
      clearInterval(handle)
    }
    timers.clear()
  }
  // Cordis disposes an effect when the plugin unloads or the row is disabled.
  try {
    if (typeof ctx.effect === 'function') ctx.effect(() => clearAll)
    else ctx.on('dispose', clearAll)
  } catch {
    /* a context without lifecycle hooks still runs the timers */
  }

  const updateManager = new CatalogUpdateManager(ctx)
  let running = false
  const run = async (trigger, only, dryRunOverride) => {
    const effective = dryRunOverride === undefined ? config : { ...config, dryRun: dryRunOverride }
    if (running) {
      logger.debug?.(`[autosync] ${trigger}: a pass is already running`)
      return { report: { at: Date.now(), trigger, routes: [], updated: 0, added: 0, failed: 0, skipped: 0, durationMs: 0 }, config: effective }
    }
    running = true
    try {
      return { report: await runPass(ctx, effective, trigger, only, updateManager), config: effective }
    } catch (error) {
      logger.warn(`[autosync] ${trigger} pass failed: ${String(error)}`)
      return { report: { at: Date.now(), trigger, routes: [], updated: 0, added: 0, failed: 0, skipped: 0, durationMs: 0 }, config: effective }
    } finally {
      running = false
    }
  }

  const activation = setTimeout(() => {
    void runOutsideTransaction(ctx, async () => {
      try { await activateCatalogOverlays(ctx) } catch (error) {
        logger.warn(`[autosync] saved catalog activation failed; restart DSH to retry: ${String(error)}`)
      }
    })
  }, 0)
  timers.add(activation)
  const first = setTimeout(() => {
    void runOutsideTransaction(ctx, () => run('startup'))
  }, config.startupDelayMs)
  timers.add(first)
  if (config.intervalMs > 0) {
    timers.add(setInterval(() => void runOutsideTransaction(ctx, () => run('interval')), config.intervalMs))
  }

  mountUpdateUi(ctx, updateManager, async () => {
    await run('ui-check', SUPPORTED_UPDATE_PROVIDERS, true)
  })

  if (config.toolEnabled) {
    const tools = safeService(ctx, 'tools')
    if (tools?.register === undefined) {
      logger.debug?.('[autosync] no tools service; the manual refresh tool is unavailable')
    } else {
      try {
        tools.register(manualTool((trigger, only, dryRun) => runOutsideTransaction(ctx, () => run(trigger, only, dryRun))))
      } catch (error) {
        logger.warn(`[autosync] could not register ${TOOL_NAME}: ${String(error)}`)
      }
    }
  }

  logger.info(
    `[autosync] mounted (first pass in ${config.startupDelayMs}ms, ` +
      (config.intervalMs > 0 ? `then every ${Math.round(config.intervalMs / 60000)}min` : 'periodic pass off') +
      `, mode ${config.mode}${config.dryRun ? ', dry run' : ''})`,
  )
}
