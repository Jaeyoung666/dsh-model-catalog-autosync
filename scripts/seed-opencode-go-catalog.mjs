/**
 * Seed and reconcile OpenCode Go chat models in the installed pi-ai catalog.
 *
 * Why this exists: `opencode-go` has no provider-level endpoint. Every model
 * entry carries its own `baseUrl` and protocol, and the four protocols are
 * dispatched by a wrapper. Writing a route-level `api`/`baseURL` collapses all
 * of them onto one protocol and one path. The catalog file is the layer where
 * each model can keep its own protocol.
 *
 * Metadata policy
 * ---------------
 * - Existing models: reconcile `thinkingLevelMap`, `contextWindow` and
 *   `maxTokens` from the current Models.dev entry for that exact model id.
 * - New models: only api/baseUrl/compat and image transport limits come from a
 *   family template. Capabilities, limits, costs and effort maps come from the
 *   exact Models.dev entry instead of being cloned from another model.
 * - The 12 models added by the original cloning script are marked as having no
 *   DSH reasoning control when their current upstream effort metadata is absent;
 *   their cloned thinking maps are removed. DSH rejects an all-null map for a
 *   reasoning model. The endpoint still uses its own default thinking behavior.
 *   Other legacy entries with absent upstream effort metadata keep their shipped
 *   metadata.
 * - id/api/baseUrl/compat are never changed for an existing entry.
 *
 * This edits an installed DSH file. A DSH upgrade replaces it: re-run this
 * script after upgrading. `--dry-run` prints the plan without writing anything.
 * Set DSH_CATALOG_PATH to repair a copy, or DSH_MODELS_DEV_JSON to use a saved
 * Models.dev `opencode-go` provider object in offline tests.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 "<DSH exe>" scripts/seed-opencode-go-catalog.mjs [--dry-run]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildModelFromRemote,
  reconcileExistingModel,
  thinkingLevelMapFromRemote,
} from './opencode-go-metadata.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = path.resolve(SCRIPT_DIR, '..')
const CATALOG = process.env.DSH_CATALOG_PATH
  ?? 'D:/deepseekharness/resources/app/dsh/node_modules/@earendil-works/pi-ai/dist/providers/data/opencode-go.json'
const MODELS_DEV_URL = 'https://models.dev/api.json?type=all'
const dryRun = process.argv.includes('--dry-run')

/** Chat ids the endpoint advertised when this seed list was captured. */
const LIVE_IDS = [
  'deepseek-v4.1-flash', 'deepseek-v4-pro', 'glm-5.3', 'grok-4.7',
  'muse-spark-1.2-contributor', 'muse-spark-1.3-contributor', 'glm-5.3-flash',
  'gpt-5.6-luna', 'gpt-6-luna', 'claude-haiku-5-5', 'hy3', 'hy4-preview',
  'kimi-k2.7-code', 'kimi-k3', 'mimo-v2.6-flash', 'mimo-v2.6-pro', 'minimax-m3',
  'minimax-m3.1-flash', 'step-5-preview', 'beam-free', 'qwen3.8-max',
  'qwen3.8-flash', 'qwen3.7-plus', 'kimi-k3.1-pro', 'iceman-contributor-free',
  'gemini-4-argon', 'hy4', 'hy4-flash-free', 'qwen4-max', 'longcat-2.5',
  'hungerg-free', 'jev-1.14',
]

/** The entries created by the original whole-entry cloning implementation. */
const ORIGINAL_SEEDED_IDS = new Set([
  'minimax-m3.1-flash', 'step-5-preview', 'beam-free', 'kimi-k3.1-pro',
  'iceman-contributor-free', 'gemini-4-argon', 'hy4', 'hy4-flash-free',
  'qwen4-max', 'longcat-2.5', 'hungerg-free', 'jev-1.14',
])

/** Which existing entry supplies transport defaults for a new model family. */
const TEMPLATE_RULES = [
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
const DEFAULT_TEMPLATE = ['openai-completions', 'cat-jam-free']

function titleCase(id) {
  return id
    .split('-')
    .map((part) => (/^[a-z]/.test(part) ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ')
}

async function loadRemoteProvider() {
  if (process.env.DSH_MODELS_DEV_JSON) {
    const file = path.resolve(process.env.DSH_MODELS_DEV_JSON)
    return { source: `file:${file}`, provider: JSON.parse(fs.readFileSync(file, 'utf8')) }
  }
  const response = await fetch(MODELS_DEV_URL, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`Models.dev answered ${response.status} ${response.statusText}`)
  const payload = await response.json()
  const provider = payload['opencode-go']
  if (provider?.models === undefined) throw new Error('Models.dev reply has no opencode-go.models object')
  return { source: MODELS_DEV_URL, provider }
}

function printableMap(map) {
  if (map === undefined) return '(inherited/default)'
  if (map === null) return '(removed)'
  const enabled = Object.entries(map).filter(([, value]) => value !== null).map(([level, value]) => `${level}:${value}`)
  return enabled.length > 0 ? enabled.join(',') : '(no selectable effort; unverified)'
}

function printableChange(change) {
  if (change.field === 'thinkingLevelMap') {
    return `${printableMap(change.from)} -> ${printableMap(change.to)}`
  }
  return `${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}`
}

const { source, provider: remoteProvider } = await loadRemoteProvider()
const remoteModels = remoteProvider.models
const raw = fs.readFileSync(CATALOG, 'utf8')
const catalog = JSON.parse(raw)
const locations = new Map()
for (const [api, group] of Object.entries(catalog)) {
  for (const [key, entry] of Object.entries(group)) {
    if (key.startsWith('chat:')) locations.set(entry.id, { api, group, key, entry })
  }
}

const report = {
  at: new Date().toISOString(),
  dryRun,
  catalog: CATALOG,
  source,
  existingChatModels: locations.size,
  updates: [],
  additions: [],
  skipped: [],
  unverified: [],
}

/* Reconcile every current entry against its own exact upstream model id. */
for (const [id, location] of locations) {
  const remote = remoteModels[id]
  const result = reconcileExistingModel(location.entry, remote, {
    suppressUnverified: ORIGINAL_SEEDED_IDS.has(id),
  })
  if (result.unverified) {
    report.unverified.push({ id, reason: result.effortStatus, action: 'REASONING_CONTROL_DISABLED' })
  }
  if (result.changes.length > 0) {
    location.group[location.key] = result.entry
    report.updates.push({ id, api: location.api, effortStatus: result.effortStatus, changes: result.changes })
  }
}

/* Add missing live ids/* Add missing live ids only when their own current metadata is available. */
for (const id of LIVE_IDS) {
  if (locations.has(id)) continue
  const remote = remoteModels[id]
  if (remote === undefined) {
    report.skipped.push({ id, reason: 'NO_REMOTE_ENTRY' })
    continue
  }
  const rule = TEMPLATE_RULES.find(([pattern]) => pattern.test(id))
  const [api, templateId] = rule === undefined ? DEFAULT_TEMPLATE : [rule[1], rule[2]]
  const group = catalog[api]
  const template = group?.[`chat:${templateId}`]
  if (template === undefined) {
    report.skipped.push({ id, reason: 'NO_TRANSPORT_TEMPLATE', api, templateId })
    continue
  }
  group[`chat:${id}`] = buildModelFromRemote({ template, id, name: titleCase(id), remote })
  report.additions.push({
    id,
    api,
    transportTemplate: templateId,
    effortStatus: thinkingLevelMapFromRemote(remote) === undefined ? 'NO_EFFORT_METADATA' : 'VERIFIED',
  })
}

console.log(`catalog: ${CATALOG}`)
console.log(`source: ${source}`)
console.log(`existing chat entries: ${report.existingChatModels}`)
console.log(`updates: ${report.updates.length}; additions: ${report.additions.length}; skipped: ${report.skipped.length}`)
for (const update of report.updates) {
  console.log(`  ~ ${update.id} [${update.effortStatus}]`)
  for (const change of update.changes) console.log(`      ${change.field}: ${printableChange(change)}`)
}
for (const addition of report.additions) {
  console.log(`  + ${addition.id} (${addition.api}; transport only from ${addition.transportTemplate}; ${addition.effortStatus})`)
}
for (const item of report.unverified) console.log(`  ! ${item.id}: ${item.reason}; no harness reasoning control`)
for (const item of report.skipped) console.log(`  - ${item.id}: ${item.reason}`)

if (dryRun) {
  console.log('dry run: no catalog, backup or report files written')
  process.exit(0)
}
if (report.updates.length === 0 && report.additions.length === 0) {
  console.log('nothing to do; catalog already matches the repair policy')
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backup = `${CATALOG}.bak-${stamp}`
fs.copyFileSync(CATALOG, backup)
fs.writeFileSync(CATALOG, `${JSON.stringify(catalog)}\n`, 'utf8')

/* Read-back validation catches truncated or otherwise invalid writes. */
const written = JSON.parse(fs.readFileSync(CATALOG, 'utf8'))
if (JSON.stringify(written) !== JSON.stringify(catalog)) {
  throw new Error(`read-back mismatch after writing ${CATALOG}; backup is ${backup}`)
}

report.backup = backup
report.resultingChatModels = Object.values(written)
  .reduce((count, group) => count + Object.keys(group).filter((key) => key.startsWith('chat:')).length, 0)
const reportDir = path.join(PLUGIN_DIR, 'reports')
fs.mkdirSync(reportDir, { recursive: true })
const reportFile = path.join(reportDir, 'opencode-go-metadata-repair-latest.json')
fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

console.log(`backup: ${backup}`)
console.log(`report: ${reportFile}`)
console.log(`read-back: ok (${report.resultingChatModels} chat entries)`)
console.log('written; restart DSH to load the repaired catalog')
