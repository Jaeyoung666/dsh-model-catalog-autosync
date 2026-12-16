import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createOpenCodeGoPlan, OpenCodeGoUpdateManager } from '../update-manager.js'

const remote = {
  'kimi-k3.1-pro': {
    id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', reasoning: true,
    reasoning_options: [{ type: 'effort', values: ['low', 'high', 'max'] }],
    modalities: { input: ['text'] }, limit: { context: 1048576, output: 1048576 }, cost: {},
  },
  'new-chat-model': {
    id: 'new-chat-model', name: 'New Chat Model', reasoning: true,
    reasoning_options: [{ type: 'effort', values: ['high'] }],
    modalities: { input: ['text'] }, limit: { context: 100000, output: 1000 }, cost: {},
  },
}
const local = {
  'openai-completions': {
    'chat:kimi-k3.1-pro': {
      id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', api: 'openai-completions', provider: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/v1', reasoning: true, input: ['text'], cost: {},
      contextWindow: 1048576, maxTokens: 131072,
      thinkingLevelMap: { off: null, low: null, high: null, max: 'max' },
      compat: { supportsDeveloperRole: false }, type: 'chat',
    },
    'chat:cat-jam-free': {
      id: 'cat-jam-free', name: 'Cat Jam Free', api: 'openai-completions', provider: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/v1', reasoning: true, input: ['text'], cost: {},
      contextWindow: 262144, maxTokens: 131072, compat: {}, type: 'chat',
    },
  },
}

test('preview includes exact model changes and new live ids without changing transport', () => {
  const plan = createOpenCodeGoPlan({ catalog: local, remoteModels: remote, liveIds: ['kimi-k3.1-pro', 'new-chat-model'] })
  assert.equal(plan.report.updates.length, 1)
  assert.equal(plan.report.additions.length, 1)
  assert.equal(plan.report.additions[0].id, 'new-chat-model')
  assert.equal(plan.catalog['openai-completions']['chat:kimi-k3.1-pro'].baseUrl, local['openai-completions']['chat:kimi-k3.1-pro'].baseUrl)
  assert.equal(plan.catalog['openai-completions']['chat:new-chat-model'].maxTokens, 1000)
  assert.equal(plan.catalog['openai-completions']['chat:new-chat-model'].thinkingLevelMap.high, 'high')
  assert.equal(plan.report.fingerprint, createOpenCodeGoPlan({ catalog: local, remoteModels: remote, liveIds: ['kimi-k3.1-pro', 'new-chat-model'] }).report.fingerprint)
})

test('manager requires confirmation, applies a backup and reports restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mca-update-test-'))
  const file = path.join(dir, 'opencode-go.json')
  const home = path.join(dir, 'home')
  const report = path.join(dir, 'report.json')
  fs.writeFileSync(file, JSON.stringify(local))
  const oldEnv = { catalog: process.env.DSH_CATALOG_PATH, home: process.env.DSH_HOME, report: process.env.DSH_METADATA_REPORT_PATH }
  process.env.DSH_CATALOG_PATH = file
  process.env.DSH_HOME = home
  process.env.DSH_METADATA_REPORT_PATH = report
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ 'opencode-go': { models: remote } }), { status: 200 })
  try {
    const manager = new OpenCodeGoUpdateManager({})
    const preview = await manager.preview(['kimi-k3.1-pro', 'new-chat-model'])
    assert.equal(preview.pending.additions.length, 1)
    assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(local))
    const applied = await manager.apply()
    assert.equal(applied.applied, true)
    assert.equal(applied.restartRequired, true)
    assert.equal(applied.pending, undefined)
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.ok(written['openai-completions']['chat:new-chat-model'])
    assert.equal(written['openai-completions']['chat:kimi-k3.1-pro'].thinkingLevelMap.low, 'low')
    assert.ok(fs.existsSync(applied.lastApplied.backup))
    assert.ok(fs.existsSync(report))
    const after = await manager.preview(['kimi-k3.1-pro', 'new-chat-model'])
    assert.equal(after.pending, undefined)
  } finally {
    globalThis.fetch = oldFetch
    for (const [key, value] of Object.entries({ DSH_CATALOG_PATH: oldEnv.catalog, DSH_HOME: oldEnv.home, DSH_METADATA_REPORT_PATH: oldEnv.report })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('dismiss hides only the current fingerprint', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mca-dismiss-test-'))
  const file = path.join(dir, 'opencode-go.json')
  fs.writeFileSync(file, JSON.stringify(local))
  const oldCatalog = process.env.DSH_CATALOG_PATH
  const oldHome = process.env.DSH_HOME
  process.env.DSH_CATALOG_PATH = file
  process.env.DSH_HOME = path.join(dir, 'home')
  const oldFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ 'opencode-go': { models: remote } }), { status: 200 })
  try {
    const manager = new OpenCodeGoUpdateManager({})
    await manager.preview(['kimi-k3.1-pro', 'new-chat-model'])
    const fingerprint = manager.pending.fingerprint
    const dismissed = manager.dismiss()
    assert.equal(dismissed.pending, undefined)
    assert.equal(dismissed.dismissedFingerprint, fingerprint)
    const again = await manager.preview(['kimi-k3.1-pro', 'new-chat-model'])
    assert.equal(again.pending, undefined)
  } finally {
    globalThis.fetch = oldFetch
    if (oldCatalog === undefined) delete process.env.DSH_CATALOG_PATH
    else process.env.DSH_CATALOG_PATH = oldCatalog
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
