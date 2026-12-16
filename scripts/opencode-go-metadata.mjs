/** Pure Models.dev -> pi-ai metadata conversion helpers. */

export const THINKING_LEVELS = Object.freeze([
  'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
])

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** Read the unique effort values in their published order. */
export function remoteEffortValues(remote) {
  if (!Array.isArray(remote?.reasoning_options)) return []
  const values = []
  for (const option of remote.reasoning_options) {
    if (option?.type !== 'effort' || !Array.isArray(option.values)) continue
    for (const value of option.values) {
      if (typeof value === 'string' && value.length > 0 && !values.includes(value)) values.push(value)
    }
  }
  return values
}

/**
 * Explicitly null every unsupported level. This matters because DSH treats an
 * absent mapping for off/minimal/low/medium/high as supported by default.
 */
export function thinkingLevelMapFromRemote(remote) {
  const values = remoteEffortValues(remote)
  if (values.length === 0) return undefined
  const map = {}
  for (const level of THINKING_LEVELS) {
    if (level === 'off') {
      map.off = values.includes('none') ? 'none' : values.includes('off') ? 'off' : null
    } else {
      map[level] = values.includes(level) ? level : null
    }
  }
  return map
}

export function effortStatus(remote) {
  if (remote === undefined || remote === null) return 'NO_REMOTE_ENTRY'
  return thinkingLevelMapFromRemote(remote) === undefined ? 'NO_EFFORT_METADATA' : 'VERIFIED'
}

/**
 * Reconcile only the metadata covered by this repair. Wire identity and
 * behavior (id, api, baseUrl, compat) deliberately remain untouched.
 */
export function reconcileExistingModel(local, remote, { suppressUnverified = false } = {}) {
  const entry = structuredClone(local)
  const changes = []
  const status = effortStatus(remote)
  const publishedMap = thinkingLevelMapFromRemote(remote)

  if (publishedMap !== undefined) {
    if (!sameJson(entry.thinkingLevelMap, publishedMap)) {
      changes.push({ field: 'thinkingLevelMap', from: entry.thinkingLevelMap, to: publishedMap })
      entry.thinkingLevelMap = publishedMap
    }
  } else if (suppressUnverified) {
    // DSH rejects a reasoning model whose effort list is empty. With no
    // verified effort metadata, advertise no reasoning control at all rather
    // than an all-null map. The endpoint's own default still governs thinking.
    if (entry.reasoning !== false) {
      changes.push({ field: 'reasoning', from: entry.reasoning, to: false })
      entry.reasoning = false
    }
    if (Object.hasOwn(entry, 'thinkingLevelMap')) {
      changes.push({ field: 'thinkingLevelMap', from: entry.thinkingLevelMap, to: null, removed: true })
      delete entry.thinkingLevelMap
    }
  }

  const capacities = [
    ['contextWindow', positiveInteger(remote?.limit?.context)],
    ['maxTokens', positiveInteger(remote?.limit?.output)],
  ]
  for (const [field, value] of capacities) {
    if (value !== undefined && entry[field] !== value) {
      changes.push({ field, from: entry[field], to: value })
      entry[field] = value
    }
  }

  return {
    entry,
    changes,
    effortStatus: status,
    unverified: suppressUnverified && status !== 'VERIFIED',
  }
}

function remoteInput(remote) {
  const published = Array.isArray(remote?.modalities?.input) ? remote.modalities.input : []
  const input = published.filter((value) => value === 'text' || value === 'image')
  return input.length > 0 ? [...new Set(input)] : ['text']
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function remoteCost(remote) {
  return {
    input: nonNegativeNumber(remote?.cost?.input),
    output: nonNegativeNumber(remote?.cost?.output),
    cacheRead: nonNegativeNumber(remote?.cost?.cache_read),
    cacheWrite: nonNegativeNumber(remote?.cost?.cache_write),
  }
}

/**
 * Add a model with current per-model metadata. Only transport behavior comes
 * from the family template; capabilities, limits and costs do not.
 */
export function buildModelFromRemote({ template, id, name, remote }) {
  if (remote === undefined || remote === null) throw new Error(`no Models.dev entry for ${id}`)
  const effortMap = thinkingLevelMapFromRemote(remote)
  const entry = {
    id,
    name: typeof remote.name === 'string' && remote.name.length > 0 ? remote.name : name,
    api: template.api,
    provider: template.provider,
    baseUrl: template.baseUrl,
    // A reasoning model with no verified selectable effort is invalid in DSH,
    // so unverified effort metadata becomes "no harness effort control".
    reasoning: remote.reasoning === true && effortMap !== undefined,
    input: remoteInput(remote),
    cost: remoteCost(remote),
    contextWindow: positiveInteger(remote?.limit?.context) ?? template.contextWindow,
    maxTokens: positiveInteger(remote?.limit?.output) ?? template.maxTokens,
    compat: structuredClone(template.compat),
    type: 'chat',
  }
  if (effortMap !== undefined) entry.thinkingLevelMap = effortMap
  if (entry.input.includes('image') && template.inputLimits !== undefined) {
    entry.inputLimits = structuredClone(template.inputLimits)
  }
  return entry
}
