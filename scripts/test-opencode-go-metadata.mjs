import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildModelFromRemote,
  reconcileExistingModel,
  thinkingLevelMapFromRemote,
} from './opencode-go-metadata.mjs'

const kimiRemote = {
  id: 'kimi-k3.1-pro',
  name: 'Kimi K3.1 Pro',
  reasoning: true,
  reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
  modalities: { input: ['text', 'image', 'video'] },
  limit: { context: 1048576, output: 1048576 },
  cost: { input: 2, output: 10, cache_read: 0.2, cache_write: 2 },
}

test('K3.1 Pro publishes exactly low/high/max and no off', () => {
  assert.deepEqual(thinkingLevelMapFromRemote(kimiRemote), {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  })
})

test('none maps to the OpenAI off spelling', () => {
  const map = thinkingLevelMapFromRemote({
    reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high'] }],
  })
  assert.equal(map.off, 'none')
  assert.equal(map.low, 'low')
  assert.equal(map.high, 'high')
  assert.equal(map.max, null)
})

test('existing reconciliation preserves identity and transport fields', () => {
  const local = {
    id: 'kimi-k3.1-pro',
    api: 'openai-completions',
    provider: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    contextWindow: 1048576,
    maxTokens: 131072,
    thinkingLevelMap: { off: null, low: null, high: null, max: 'max' },
    compat: { supportsDeveloperRole: false, maxTokensField: 'max_tokens' },
  }
  const result = reconcileExistingModel(local, kimiRemote)
  assert.equal(result.entry.id, local.id)
  assert.equal(result.entry.api, local.api)
  assert.equal(result.entry.baseUrl, local.baseUrl)
  assert.deepEqual(result.entry.compat, local.compat)
  assert.equal(result.entry.maxTokens, 1048576)
  assert.deepEqual(result.entry.thinkingLevelMap, thinkingLevelMapFromRemote(kimiRemote))
  assert.deepEqual(local.thinkingLevelMap, { off: null, low: null, high: null, max: 'max' })
})

test('unverified cloned efforts become no reasoning control, never an empty list', () => {
  const local = {
    id: 'jev-1.14',
    reasoning: true,
    contextWindow: 262144,
    maxTokens: 131072,
    thinkingLevelMap: { low: 'low', high: 'high', max: 'max' },
  }
  const result = reconcileExistingModel(local, undefined, { suppressUnverified: true })
  assert.equal(result.unverified, true)
  assert.equal(result.effortStatus, 'NO_REMOTE_ENTRY')
  assert.equal(result.entry.reasoning, false)
  assert.equal(Object.hasOwn(result.entry, 'thinkingLevelMap'), false)
  assert.equal(result.entry.contextWindow, 262144)
  assert.equal(result.entry.maxTokens, 131072)
})

test('legacy entries without effort metadata remain untouched except valid limits', () => {
  const local = { id: 'legacy', thinkingLevelMap: { high: 'high' }, maxTokens: 1 }
  const remote = { limit: { output: 2 } }
  const result = reconcileExistingModel(local, remote)
  assert.equal(result.effortStatus, 'NO_EFFORT_METADATA')
  assert.deepEqual(result.entry.thinkingLevelMap, { high: 'high' })
  assert.equal(result.entry.maxTokens, 2)
})

test('new models inherit transport only, not template capabilities', () => {
  const template = {
    api: 'openai-completions',
    provider: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    reasoning: false,
    input: ['text'],
    contextWindow: 1,
    maxTokens: 1,
    compat: { supportsDeveloperRole: false },
    inputLimits: { images: { maxBytes: 100 } },
  }
  const entry = buildModelFromRemote({ template, id: 'kimi-k3.1-pro', name: 'fallback', remote: kimiRemote })
  assert.equal(entry.api, template.api)
  assert.equal(entry.baseUrl, template.baseUrl)
  assert.deepEqual(entry.compat, template.compat)
  assert.equal(entry.reasoning, true)
  assert.deepEqual(entry.input, ['text', 'image'])
  assert.deepEqual(entry.cost, { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 })
  assert.equal(entry.contextWindow, 1048576)
  assert.equal(entry.maxTokens, 1048576)
  assert.deepEqual(entry.thinkingLevelMap, thinkingLevelMapFromRemote(kimiRemote))
})

test('new unverified models advertise no reasoning control', () => {
  const template = {
    api: 'openai-completions',
    provider: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    reasoning: true,
    compat: {},
  }
  const remote = {
    id: 'mystery',
    name: 'Mystery',
    reasoning: true,
    limit: { context: 1000, output: 200 },
  }
  const entry = buildModelFromRemote({ template, id: 'mystery', name: 'Mystery', remote })
  assert.equal(entry.reasoning, false)
  assert.equal(Object.hasOwn(entry, 'thinkingLevelMap'), false)
})
