import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CatalogUpdateManager, createOpenCodeGoPlan } from '../update-manager.js'

const kimiLocal = {
  'openai-completions': {
    'chat:kimi-for-coding': {
      id: 'kimi-for-coding', name: 'Kimi For Coding', api: 'openai-completions', provider: 'kimi-coding',
      baseUrl: 'https://api.kimi.com/coding/v1', reasoning: true, input: ['text'], cost: {},
      contextWindow: 1048576, maxTokens: 32768, thinkingLevelMap: { off: null, low: 'low', high: 'high', max: 'max' },
      compat: { supportsDeveloperRole: false }, type: 'chat',
    },
    'chat:k3': {
      id: 'k3', name: 'K3', api: 'openai-completions', provider: 'kimi-coding',
      baseUrl: 'https://api.kimi.com/coding/v1', reasoning: true, input: ['text'], cost: {},
      contextWindow: 1048576, maxTokens: 131072, thinkingLevelMap: { off: null, low: 'low', high: 'high', max: 'max' },
      compat: {}, type: 'chat',
    },
  },
}
const kimiRemote = {
  'kimi-for-coding': {
    id: 'kimi-for-coding', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }],
    modalities: { input: ['text'] }, limit: { context: 1048576, output: 32768 }, cost: {},
  },
  k3: {
    id: 'k3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }],
    modalities: { input: ['text'] }, limit: { context: 1048576, output: 1048576 }, cost: {},
  },
  'k3.1-pro': {
    id: 'k3.1-pro', name: 'K3.1 Pro', reasoning: true, reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
    modalities: { input: ['text', 'image'] }, limit: { context: 1048576, output: 1048576 }, cost: {},
  },
  'k3.1-pro-highspeed': {
    id: 'k3.1-pro-highspeed', name: 'K3.1 Pro Highspeed', reasoning: true,
    reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
    modalities: { input: ['text', 'image'] }, limit: { context: 1048576, output: 1048576 }, cost: {},
  },
}
const openaiLocal = {
  'openai-decisions': {
    'classifier:gpt-6-luna': { id: 'gpt-6-luna', api: 'openai-decisions', type: 'classifier' },
  },
  'openai-responses': {
    'chat:gpt-6-luna': {
      id: 'gpt-6-luna', name: 'GPT-6 Luna', api: 'openai-responses', provider: 'openai',
      baseUrl: 'https://api.openai.com/v1', reasoning: true, input: ['text'], cost: {},
      contextWindow: 272000, maxTokens: 128000, thinkingLevelMap: { off: 'none', high: 'high', max: 'max' },
      compat: {}, type: 'chat',
    },
  },
}
const openaiRemote = {
  'gpt-6-luna': {
    id: 'gpt-6-luna', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'high', 'max'] }],
    modalities: { input: ['text'] }, limit: { context: 272000, output: 128000 }, cost: {},
  },
  'gpt-6.1-terra': {
    id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', reasoning: true,
    reasoning_options: [{ type: 'effort', values: ['low', 'high'] }], modalities: { input: ['text'] },
    limit: { context: 400000, output: 64000 }, cost: {},
  },
  'gpt-image-1.5': { id: 'gpt-image-1.5', modalities: { input: ['text'] }, limit: {}, cost: {} },
  'chatgpt-image-latest': { id: 'chatgpt-image-latest', modalities: { input: ['text'] }, limit: {}, cost: {} },
}

test('Kimi Coding plan adds K3.1 Pro variants and keeps native transport', () => {
  const plan = createOpenCodeGoPlan({ provider: 'kimi-coding', catalog: kimiLocal, remoteModels: kimiRemote, liveIds: Object.keys(kimiRemote) })
  assert.deepEqual(plan.report.additions.map((item) => item.id).sort(), ['k3.1-pro', 'k3.1-pro-highspeed'])
  const models = plan.catalog['openai-completions']
  assert.equal(models['chat:k3.1-pro'].baseUrl, 'https://api.kimi.com/coding/v1')
  assert.equal(models['chat:k3.1-pro'].thinkingLevelMap.low, 'low')
  assert.equal(models['chat:k3.1-pro'].thinkingLevelMap.max, 'max')
  assert.equal(models['chat:k3'].maxTokens, 1048576)
  assert.equal(models['chat:k3'].thinkingLevelMap.off, 'none')
  assert.equal(models['chat:kimi-for-coding'].compat.supportsDeveloperRole, false)
})

test('OpenAI plan adds responses chat models and ignores classifiers and images', () => {
  const plan = createOpenCodeGoPlan({ provider: 'openai', catalog: openaiLocal, remoteModels: openaiRemote, liveIds: Object.keys(openaiRemote) })
  assert.deepEqual(plan.report.additions.map((item) => item.id), ['gpt-6.1-terra'])
  assert.equal(plan.catalog['openai-responses']['chat:gpt-6.1-terra'].api, 'openai-responses')
  assert.equal(plan.catalog['openai-responses']['chat:gpt-6.1-terra'].baseUrl, 'https://api.openai.com/v1')
  assert.equal(plan.catalog['openai-responses']['chat:gpt-6.1-terra'].maxTokens, 64000)
  assert.equal(plan.catalog['openai-decisions']['classifier:gpt-6-luna'].type, 'classifier')
  assert.equal(plan.catalog['openai-responses']['chat:gpt-image-1.5'], undefined)
  assert.equal(plan.catalog['openai-responses']['chat:chatgpt-image-latest'], undefined)
})

test('aggregate manager previews and applies each provider only after confirmation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mca-multi-test-'))
  const files = {
    'kimi-coding': path.join(dir, 'kimi-coding.json'),
    openai: path.join(dir, 'openai.json'),
  }
  fs.writeFileSync(files['kimi-coding'], JSON.stringify(kimiLocal))
  fs.writeFileSync(files.openai, JSON.stringify(openaiLocal))
  const keys = [
    'DSH_HOME', 'DSH_CATALOG_PATH_KIMI_CODING', 'DSH_CATALOG_PATH_OPENAI',
    'DSH_METADATA_REPORT_PATH_KIMI_CODING', 'DSH_METADATA_REPORT_PATH_OPENAI',
  ]
  const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  process.env.DSH_HOME = path.join(dir, 'home')
  process.env.DSH_CATALOG_PATH_KIMI_CODING = files['kimi-coding']
  process.env.DSH_CATALOG_PATH_OPENAI = files.openai
  process.env.DSH_METADATA_REPORT_PATH_KIMI_CODING = path.join(dir, 'kimi-report.json')
  process.env.DSH_METADATA_REPORT_PATH_OPENAI = path.join(dir, 'openai-report.json')
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    'kimi-code-plan-cn': { models: kimiRemote },
    openai: { models: openaiRemote },
  }), { status: 200 })
  try {
    const manager = new CatalogUpdateManager({})
    await manager.preview('kimi-coding', Object.keys(kimiRemote))
    await manager.preview('openai', Object.keys(openaiRemote))
    const preview = manager.status()
    assert.equal(preview.pending.additions.length, 3)
    assert.deepEqual(new Set(preview.pending.additions.map((item) => item.provider)), new Set(['kimi-coding', 'openai']))
    assert.equal(fs.readFileSync(files['kimi-coding'], 'utf8'), JSON.stringify(kimiLocal))
    assert.equal(fs.readFileSync(files.openai, 'utf8'), JSON.stringify(openaiLocal))
    const applied = await manager.apply()
    assert.equal(applied.applied, true)
    assert.equal(applied.restartRequired, true)
    assert.deepEqual(applied.appliedProviders.sort(), ['kimi-coding', 'openai'])
    assert.equal(applied.pending, undefined)
    for (const provider of ['kimi-coding', 'openai']) {
      const report = applied.lastApplied.find((item) => item.provider === provider)
      assert.ok(report)
      assert.ok(fs.existsSync(report.backup))
      assert.ok(fs.existsSync(report.reportFile))
    }
    assert.ok(JSON.parse(fs.readFileSync(files['kimi-coding'], 'utf8'))['openai-completions']['chat:k3.1-pro'])
    assert.ok(JSON.parse(fs.readFileSync(files.openai, 'utf8'))['openai-responses']['chat:gpt-6.1-terra'])
  } finally {
    globalThis.fetch = oldFetch
    for (const key of keys) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
