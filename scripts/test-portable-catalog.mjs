import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { OpenCodeGoUpdateManager } from '../update-manager.js'
import { applyCatalogOverlay, createCatalogOverlay } from '../catalog-store.js'
import { installedCatalogPath, installDirOf } from '../runtime-catalog.js'

const local = {
  'openai-completions': {
    'chat:cat-jam-free': {
      id: 'cat-jam-free', name: 'Base Model', api: 'openai-completions', provider: 'opencode-go',
      baseUrl: 'https://opencode.ai/inference/go/v1', reasoning: false, input: ['text'], cost: {},
      contextWindow: 100000, maxTokens: 1000, compat: {}, type: 'chat',
    },
  },
}
const remote = {
  'cat-jam-free': {
    id: 'cat-jam-free', name: 'Base Model', reasoning: false,
    modalities: { input: ['text'] }, limit: { context: 100000, output: 1000 }, cost: {},
  },
  'new-model': {
    id: 'new-model', name: 'New Model', reasoning: false,
    modalities: { input: ['text'] }, limit: { context: 200000, output: 2000 }, cost: {},
  },
}

function fixture(root, home) {
  const install = path.join(root, 'node_modules', '@deepseek-ai', 'dsh')
  const data = path.join(root, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'data')
  const dist = path.resolve(data, '..', '..')
  fs.mkdirSync(install, { recursive: true })
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }))
  fs.writeFileSync(path.join(path.dirname(dist), 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-ai', type: 'module', exports: { './providers/*': './dist/providers/*.js' },
  }))
  fs.writeFileSync(path.join(data, 'opencode-go.json'), JSON.stringify(local))
  fs.writeFileSync(path.join(dist, 'providers', 'all.js'), 'export {}\n')
  fs.writeFileSync(path.join(dist, 'models.generated.js'), "export const MODELS = { 'opencode-go': {} }\n")
  fs.writeFileSync(path.join(dist, 'model-catalog.js'), `
    export function flattenChatModelCatalog(_provider, groups) {
      return Object.fromEntries(Object.values(groups).flatMap((models) => Object.values(models))
        .filter((model) => model.type === 'chat').map((model) => [model.id, model]))
    }
  `)
  const profile = { installAnchor: path.join(install, 'package.json'), home }
  const lifecycle = { reloads: 0 }
  const adapterEntry = {
    options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
    fiber: { restart: async () => { lifecycle.reloads += 1 } },
  }
  return {
    install,
    source: path.join(data, 'opencode-go.json'),
    dist,
    lifecycle,
    ctx: {
      get(key) {
        if (key === 'profileContext') return profile
        if (key === 'loader') return { entries: () => [adapterEntry] }
        if (key === 'llm') return { listConfigurableProviders: () => [{ provider: 'opencode-go', settingsNs: 'llm-pi-ai' }] }
        if (key === 'hmr') return { runExclusive: (operation) => operation() }
        return undefined
      },
    },
  }
}

test('missing runtime anchor and shell env produces an actionable location error', () => {
  assert.throws(() => installDirOf(undefined, {}), /CATALOG_LOCATION_UNAVAILABLE/)
})

test('resolves two installation roots and persists user overlays without DSH_INSTALL_DIR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mca-portable-'))
  const oldInstall = process.env.DSH_INSTALL_DIR
  const oldFetch = globalThis.fetch
  delete process.env.DSH_INSTALL_DIR
  globalThis.fetch = async () => new Response(JSON.stringify({ 'opencode-go': { models: remote } }), { status: 200 })
  try {
    const attempted = []
    for (const name of ['installation-a', 'installation-b']) {
      const root = path.join(dir, name)
      const home = path.join(dir, `${name}-user-home`)
      const current = fixture(root, home)
      attempted.push(current.source)
      assert.equal(installedCatalogPath(current.ctx, 'opencode-go', {}), current.source)
      const original = fs.readFileSync(current.source, 'utf8')
      const manager = new OpenCodeGoUpdateManager(current.ctx, 'opencode-go', { env: {} })
      const preview = await manager.preview(['cat-jam-free', 'new-model'])
      assert.equal(preview.error, undefined)
      assert.equal(preview.pending.additions.length, 1)
      const applied = await manager.apply()
      assert.equal(applied.applied, true)
      assert.equal(applied.restartRequired, false, applied.activationError)
      assert.equal(fs.readFileSync(current.source, 'utf8'), original, 'installed baseline must remain unchanged')
      const overlayFile = path.join(home, 'model-catalog-autosync', 'catalogs', 'opencode-go.json')
      assert.equal(applied.lastApplied.targetFile, overlayFile)
      assert.equal(applied.lastApplied.overlay, true)
      const overlay = JSON.parse(fs.readFileSync(overlayFile, 'utf8'))
      assert.equal(overlay.version, 1)
      assert.ok(overlay.models['openai-completions']['chat:new-model'])
      assert.ok(fs.existsSync(applied.lastApplied.backup))
      const registry = await import(pathToFileURL(path.join(current.dist, 'models.generated.js')).href)
      assert.ok(registry.MODELS['opencode-go']['new-model'], 'apply activates the runtime catalog')
      assert.equal(current.lifecycle.reloads, 1, 'adapter fiber is restarted once')
      const reopened = new OpenCodeGoUpdateManager(current.ctx, 'opencode-go', { env: {} })
      assert.equal(reopened.status().error, undefined)
    }
    assert.notEqual(attempted[0], attempted[1])
    assert.ok(attempted.every((file) => !file.includes('deepseekharness')))
  } finally {
    globalThis.fetch = oldFetch
    if (oldInstall === undefined) delete process.env.DSH_INSTALL_DIR
    else process.env.DSH_INSTALL_DIR = oldInstall
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('full overlay preserves legacy changes and merges models added by a DSH upgrade', () => {
  const next = structuredClone(local)
  next['openai-completions']['chat:new-model'] = {
    ...local['openai-completions']['chat:cat-jam-free'], id: 'new-model', name: 'New Model',
  }
  const overlay = createCatalogOverlay(next, 'opencode-go')
  assert.equal(overlay.snapshot, 'full')
  assert.ok(overlay.models['openai-completions']['chat:cat-jam-free'])
  const upgraded = structuredClone(local)
  upgraded['openai-completions']['chat:cat-jam-free'].contextWindow = 300000
  upgraded['openai-completions']['chat:from-dsh-upgrade'] = {
    ...local['openai-completions']['chat:cat-jam-free'], id: 'from-dsh-upgrade',
  }
  const rebased = applyCatalogOverlay(upgraded, overlay)
  assert.equal(rebased['openai-completions']['chat:cat-jam-free'].contextWindow, 100000)
  assert.ok(rebased['openai-completions']['chat:from-dsh-upgrade'])
  assert.ok(rebased['openai-completions']['chat:new-model'])
})
