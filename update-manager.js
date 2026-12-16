import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import {
  buildModelFromRemote,
  reconcileExistingModel,
  thinkingLevelMapFromRemote,
} from './scripts/opencode-go-metadata.mjs'

const MODELS_DEV_URL = 'https://models.dev/api.json?type=all'
const DEFAULT_DATA_ROOT = 'D:/deepseekharness/resources/app/dsh/node_modules/@earendil-works/pi-ai/dist/providers/data'
const NON_CHAT_PATTERN = /(^|[-_/])(embedding|embeddings|embed|rerank|moderation|whisper|tts|dall-e|gpt-image|chatgpt-image|imagen|veo|sora|decision|classifier)([-_/]|$)/i
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const ORIGINAL_SEEDED_IDS = new Set([
  'minimax-m3.1-flash', 'step-5-preview', 'beam-free', 'kimi-k3.1-pro',
  'iceman-contributor-free', 'gemini-4-argon', 'hy4', 'hy4-flash-free',
  'qwen4-max', 'longcat-2.5', 'hungerg-free', 'jev-1.14',
])
const OPENCODE_TEMPLATE_RULES = [
  [/^claude/, 'anthropic-messages', 'claude-haiku-5-5'],
  [/^minimax/, 'anthropic-messages', 'minimax-m3'],
  [/^qwen/, 'anthropic-messages', 'qwen3.8-max'],
  [/^gemini/, 'google-generative-ai', 'gemini-4-argon-contributor'],
  [/^(gpt|grok|muse)/, 'openai-responses', 'gpt-5.6-luna'],
  [/^kimi/, 'openai-completions', 'kimi-k3'],
  [/^step/, 'openai-completions', 'step-5-preview-free'],
  [/^longcat/, 'openai-completions', 'longcat-2.0'],
  [/^hy/, 'openai-completions', 'hy4-preview'],
]
const PROVIDERS = {
  'opencode-go': {
    remoteId: 'opencode-go',
    rules: OPENCODE_TEMPLATE_RULES,
    defaultTemplate: ['openai-completions', 'cat-jam-free'],
  },
  'kimi-coding': {
    remoteId: 'kimi-code-plan-cn',
    rules: [],
    defaultTemplate: ['openai-completions', 'kimi-for-coding'],
  },
  openai: {
    remoteId: 'openai',
    rules: [],
    defaultTemplate: ['openai-responses', 'gpt-6-luna'],
  },
}
export const SUPPORTED_UPDATE_PROVIDERS = Object.freeze(Object.keys(PROVIDERS))

function titleCase(id) {
  return id.split('-').map((part) => /^[a-z]/.test(part) ? part[0].toUpperCase() + part.slice(1) : part).join(' ')
}

function catalogPath(provider = 'opencode-go') {
  if (provider === 'opencode-go' && process.env.DSH_CATALOG_PATH) return process.env.DSH_CATALOG_PATH
  const override = process.env[`DSH_CATALOG_PATH_${provider.replaceAll('-', '_').toUpperCase()}`]
  if (override) return override
  const install = process.env.DSH_INSTALL_DIR
  const root = install === undefined
    ? DEFAULT_DATA_ROOT
    : path.resolve(install, '..', '..', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
  return path.join(root, `${provider}.json`)
}

function statePath(provider = 'opencode-go') {
  const home = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
  const suffix = provider === 'opencode-go' ? '' : `-${provider}`
  return path.join(home, 'model-catalog-autosync', `update-state${suffix}.json`)
}

function reportPath(provider = 'opencode-go') {
  const specific = process.env[`DSH_METADATA_REPORT_PATH_${provider.replaceAll('-', '_').toUpperCase()}`]
  if (specific) return specific
  if (provider === 'opencode-go' && process.env.DSH_METADATA_REPORT_PATH) return process.env.DSH_METADATA_REPORT_PATH
  const filename = provider === 'opencode-go' ? 'opencode-go-metadata-repair-latest.json' : `${provider}-catalog-update-latest.json`
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'reports', filename)
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function fingerprint(report) {
  return createHash('sha256').update(JSON.stringify({
    updates: report.updates,
    additions: report.additions,
    unverified: report.unverified,
  })).digest('hex').slice(0, 24)
}

function locationsOf(catalog) {
  const locations = new Map()
  for (const [api, group] of Object.entries(catalog)) {
    for (const [key, entry] of Object.entries(group)) {
      if (key.startsWith('chat:')) locations.set(entry.id, { api, group, key, entry })
    }
  }
  return locations
}

/** Build the exact same preview used by the UI and by the apply operation. */
export function createOpenCodeGoPlan({ provider = 'opencode-go', catalog, remoteModels, liveIds, source = MODELS_DEV_URL }) {
  const providerConfig = PROVIDERS[provider]
  if (providerConfig === undefined) throw new Error(`unsupported catalog provider: ${provider}`)
  const next = structuredClone(catalog)
  const locations = locationsOf(next)
  const report = {
    provider,
    detectedAt: new Date().toISOString(),
    source,
    catalogPath: catalogPath(provider),
    liveCount: Array.isArray(liveIds) ? liveIds.length : Object.keys(remoteModels).length,
    existingChatModels: locations.size,
    updates: [],
    additions: [],
    skipped: [],
    unverified: [],
  }

  for (const [id, location] of locations) {
    const result = reconcileExistingModel(location.entry, remoteModels[id], {
      suppressUnverified: provider === 'opencode-go' && ORIGINAL_SEEDED_IDS.has(id),
    })
    if (result.unverified) report.unverified.push({ id, reason: result.effortStatus, action: 'REASONING_CONTROL_DISABLED' })
    if (result.changes.length > 0) {
      location.group[location.key] = result.entry
      report.updates.push({ id, api: location.api, effortStatus: result.effortStatus, changes: result.changes })
    }
  }

  const candidates = Array.isArray(liveIds) ? liveIds : Object.keys(remoteModels)
  for (const id of [...new Set(candidates)]) {
    if (locations.has(id) || NON_CHAT_PATTERN.test(id)) continue
    const remote = remoteModels[id]
    if (remote === undefined) {
      report.skipped.push({ id, reason: 'NO_REMOTE_ENTRY' })
      continue
    }
    const rule = providerConfig.rules.find(([pattern]) => pattern.test(id))
    const [api, templateId] = rule === undefined ? providerConfig.defaultTemplate : [rule[1], rule[2]]
    const group = next[api]
    const template = group?.[`chat:${templateId}`]
    if (template === undefined) {
      report.skipped.push({ id, reason: 'NO_TRANSPORT_TEMPLATE', api, templateId })
      continue
    }
    group[`chat:${id}`] = buildModelFromRemote({ template, id, name: titleCase(id), remote })
    const effort = thinkingLevelMapFromRemote(remote) === undefined ? 'NO_EFFORT_METADATA' : 'VERIFIED'
    report.additions.push({ id, api, transportTemplate: templateId, effortStatus: effort })
    if (effort !== 'VERIFIED') report.unverified.push({ id, reason: effort, action: 'REASONING_CONTROL_DISABLED' })
  }
  report.fingerprint = fingerprint(report)
  return { catalog: next, report }
}

let modelsDevCache = { at: 0, payload: undefined, promise: undefined }

async function fetchModelsDevPayload() {
  const now = Date.now()
  if (modelsDevCache.payload !== undefined && now - modelsDevCache.at < 60_000) return modelsDevCache.payload
  if (modelsDevCache.promise !== undefined) return modelsDevCache.promise
  modelsDevCache.promise = (async () => {
    const response = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`Models.dev answered ${response.status} ${response.statusText}`)
    const payload = await response.json()
    modelsDevCache = { at: Date.now(), payload, promise: undefined }
    return payload
  })()
  try { return await modelsDevCache.promise } finally { modelsDevCache.promise = undefined }
}

async function fetchRemoteModels(provider) {
  const remoteId = PROVIDERS[provider]?.remoteId
  if (remoteId === undefined) throw new Error(`unsupported catalog provider: ${provider}`)
  const payload = await fetchModelsDevPayload()
  const remoteProvider = payload[remoteId]
  if (remoteProvider?.models === undefined) throw new Error(`Models.dev reply has no ${remoteId}.models object`)
  return remoteProvider.models
}

function supportedLevels(model) {
  if (!model.reasoning) return []
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level]
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

function assertLoadable(catalog) {
  const invalid = []
  for (const group of Object.values(catalog)) {
    for (const model of Object.values(group)) {
      if (model.reasoning && supportedLevels(model).length === 0) invalid.push(model.id)
    }
  }
  if (invalid.length > 0) throw new Error(`invalid reasoning metadata: ${invalid.join(', ')}`)
}

function publicPending(report) {
  return {
    provider: report.provider,
    fingerprint: report.fingerprint,
    detectedAt: report.detectedAt,
    source: report.source,
    liveCount: report.liveCount,
    updates: report.updates,
    additions: report.additions,
    skipped: report.skipped,
    unverified: report.unverified,
  }
}

/** Host-owned state machine: check -> pending -> user apply/dismiss. */
export class OpenCodeGoUpdateManager {
  constructor(ctx, provider = 'opencode-go') {
    if (PROVIDERS[provider] === undefined) throw new Error(`unsupported catalog provider: ${provider}`)
    this.ctx = ctx
    this.provider = provider
    this.stateFile = statePath(provider)
    const saved = readJson(this.stateFile, {})
    this.dismissedFingerprint = typeof saved.dismissedFingerprint === 'string' ? saved.dismissedFingerprint : undefined
    this.lastApplied = saved.lastApplied
    this.pending = undefined
    this.plan = undefined
    this.checking = false
    this.lastChecked = undefined
    this.lastError = undefined
    this.inflight = undefined
    this.restartRequired = false
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true })
      fs.writeFileSync(this.stateFile, JSON.stringify({
        dismissedFingerprint: this.dismissedFingerprint,
        lastApplied: this.lastApplied,
      }, null, 2))
    } catch { /* a read-only home disables persistence, not the update flow */ }
  }

  status() {
    return {
      ok: true,
      provider: this.provider,
      checking: this.checking,
      lastChecked: this.lastChecked,
      lastApplied: this.lastApplied,
      error: this.lastError,
      pending: this.pending === undefined ? undefined : publicPending(this.pending),
      dismissedFingerprint: this.dismissedFingerprint,
      restartRequired: this.restartRequired,
    }
  }

  async preview(liveIds) {
    if (this.inflight !== undefined) return this.inflight
    this.checking = true
    this.lastError = undefined
    this.inflight = (async () => {
      try {
        const remoteModels = await fetchRemoteModels(this.provider)
        const file = catalogPath(this.provider)
        const current = JSON.parse(fs.readFileSync(file, 'utf8'))
        const plan = createOpenCodeGoPlan({ provider: this.provider, catalog: current, remoteModels, liveIds })
        this.lastChecked = new Date().toISOString()
        if (plan.report.updates.length === 0 && plan.report.additions.length === 0) {
          this.pending = undefined
          this.plan = undefined
        } else if (plan.report.fingerprint === this.dismissedFingerprint) {
          this.pending = undefined
          this.plan = plan
        } else {
          this.pending = plan.report
          this.plan = plan
        }
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error)
      } finally {
        this.checking = false
        this.inflight = undefined
      }
      return this.status()
    })()
    return this.inflight
  }

  dismiss() {
    if (this.pending !== undefined) this.dismissedFingerprint = this.pending.fingerprint
    this.pending = undefined
    this.saveState()
    return this.status()
  }

  async apply() {
    if (this.plan === undefined || this.pending === undefined) {
      return { ...this.status(), ok: false, error: 'NO_PENDING_UPDATE' }
    }
    const plan = this.plan
    assertLoadable(plan.catalog)
    const file = catalogPath(this.provider)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = `${file}.bak-${stamp}`
    fs.copyFileSync(file, backup)
    fs.writeFileSync(file, `${JSON.stringify(plan.catalog)}\n`, 'utf8')
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assertLoadable(written)
    if (JSON.stringify(written) !== JSON.stringify(plan.catalog)) throw new Error('catalog read-back mismatch')

    const appliedAt = new Date().toISOString()
    const reportFile = reportPath(this.provider)
    fs.mkdirSync(path.dirname(reportFile), { recursive: true })
    fs.writeFileSync(reportFile, `${JSON.stringify({ ...plan.report, appliedAt, appliedBy: 'plugin-user', backup }, null, 2)}\n`, 'utf8')
    this.lastApplied = {
      provider: this.provider,
      at: appliedAt,
      fingerprint: plan.report.fingerprint,
      updates: plan.report.updates.length,
      additions: plan.report.additions.length,
      backup,
      reportFile,
    }
    this.pending = undefined
    this.plan = undefined
    this.dismissedFingerprint = undefined
    this.restartRequired = true
    this.saveState()
    return { ...this.status(), applied: true, restartRequired: true }
  }
}

/** Aggregate independent provider previews into one user-facing update flow. */
export class CatalogUpdateManager {
  constructor(ctx) {
    this.managers = new Map(SUPPORTED_UPDATE_PROVIDERS.map((provider) => [provider, new OpenCodeGoUpdateManager(ctx, provider)]))
  }

  handles(provider) {
    return this.managers.has(provider)
  }

  async preview(provider, liveIds) {
    const manager = this.managers.get(provider)
    if (manager === undefined) return this.status()
    await manager.preview(liveIds)
    return this.status()
  }

  status() {
    const statuses = [...this.managers.values()].map((manager) => manager.status())
    const reports = statuses.filter((status) => status.pending !== undefined).map((status) => status.pending)
    let pending
    if (reports.length > 0) {
      const flatten = (field) => reports.flatMap((report) => report[field].map((item) => ({ ...item, provider: report.provider })))
      pending = {
        fingerprint: createHash('sha256').update(reports.map((report) => report.fingerprint).join(':')).digest('hex').slice(0, 24),
        detectedAt: reports.map((report) => report.detectedAt).sort().at(-1),
        liveCount: reports.reduce((sum, report) => sum + report.liveCount, 0),
        providers: reports,
        updates: flatten('updates'),
        additions: flatten('additions'),
        skipped: flatten('skipped'),
        unverified: flatten('unverified'),
      }
    }
    const errors = statuses.filter((status) => status.error).map((status) => `${status.provider}: ${status.error}`)
    const checked = statuses.map((status) => status.lastChecked).filter(Boolean).sort()
    return {
      ok: true,
      checking: statuses.some((status) => status.checking),
      lastChecked: checked.at(-1),
      lastApplied: statuses.map((status) => status.lastApplied).filter(Boolean),
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      pending,
      restartRequired: statuses.some((status) => status.restartRequired),
    }
  }

  dismiss() {
    for (const manager of this.managers.values()) {
      if (manager.pending !== undefined) manager.dismiss()
    }
    return this.status()
  }

  async apply() {
    const applicable = [...this.managers.values()].filter((manager) => manager.pending !== undefined)
    if (applicable.length === 0) return { ...this.status(), ok: false, error: 'NO_PENDING_UPDATE' }
    const appliedProviders = []
    const failures = []
    for (const manager of applicable) {
      try {
        const result = await manager.apply()
        if (result.applied) appliedProviders.push(manager.provider)
        else failures.push({ provider: manager.provider, error: result.error ?? 'APPLY_FAILED' })
      } catch (error) {
        failures.push({ provider: manager.provider, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return {
      ...this.status(),
      ok: failures.length === 0,
      applied: appliedProviders.length > 0 && failures.length === 0,
      appliedProviders,
      failures,
      restartRequired: appliedProviders.length > 0 || this.status().restartRequired,
    }
  }
}
