import fs from 'node:fs'
import path from 'node:path'
import {
  hasExplicitCatalogPath,
  homeDirOf,
  installedCatalogPath,
  writableCatalogPath,
} from './runtime-catalog.js'

const OVERLAY_VERSION = 1

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
    if (error?.code === 'ENOENT' && fallback !== undefined) return fallback
    throw error
  }
}

function assertCatalog(catalog, source) {
  if (typeof catalog !== 'object' || catalog === null || Array.isArray(catalog)) {
    throw new Error(`INVALID_CATALOG: ${source} does not contain a grouped model catalog`)
  }
  return catalog
}

function validOverlay(value) {
  return value?.version === OVERLAY_VERSION
    && typeof value.models === 'object' && value.models !== null && !Array.isArray(value.models)
}

/** Merge the preserved chat snapshot onto the currently installed baseline. */
export function applyCatalogOverlay(baseline, overlay) {
  const catalog = structuredClone(baseline)
  if (overlay === undefined) return catalog
  if (!validOverlay(overlay)) throw new Error('INVALID_CATALOG_OVERLAY: expected version 1 with a models object')
  for (const [api, models] of Object.entries(overlay.models)) {
    if (typeof models !== 'object' || models === null || Array.isArray(models)) {
      throw new Error(`INVALID_CATALOG_OVERLAY: models.${api} is not an object`)
    }
    catalog[api] ??= {}
    for (const [key, model] of Object.entries(models)) {
      if (!key.startsWith('chat:')) throw new Error(`INVALID_CATALOG_OVERLAY: ${key} is not a chat entry`)
      catalog[api][key] = structuredClone(model)
    }
  }
  return catalog
}

/**
 * Preserve the full effective chat catalog, including changes written by old
 * plugin versions directly into the installation. New DSH baseline models are
 * still merged by applyCatalogOverlay when the application is upgraded.
 */
export function createCatalogOverlay(next, provider) {
  const models = {}
  for (const [api, group] of Object.entries(next)) {
    for (const [key, model] of Object.entries(group)) {
      if (!key.startsWith('chat:')) continue
      models[api] ??= {}
      models[api][key] = structuredClone(model)
    }
  }
  return { version: OVERLAY_VERSION, provider, snapshot: 'full', models }
}

export class CatalogStore {
  constructor(ctx, provider, options = {}) {
    this.ctx = ctx
    this.provider = provider
    this.env = options.env ?? process.env
    this.home = options.home ?? homeDirOf(ctx, this.env)
    this.explicit = hasExplicitCatalogPath(provider, this.env)
    this.sourceFile = installedCatalogPath(ctx, provider, this.env)
    this.targetFile = writableCatalogPath(ctx, provider, this.home, this.env)
  }

  readBaseline() {
    return assertCatalog(readJson(this.sourceFile), this.sourceFile)
  }

  readOverlay() {
    if (this.explicit) return undefined
    const overlay = readJson(this.targetFile, null)
    return overlay === null ? undefined : overlay
  }

  read() {
    const baseline = this.readBaseline()
    return { baseline, catalog: applyCatalogOverlay(baseline, this.readOverlay()) }
  }

  write(next, backup) {
    const value = this.explicit
      ? next
      : createCatalogOverlay(next, this.provider)
    fs.mkdirSync(path.dirname(this.targetFile), { recursive: true })
    fs.writeFileSync(backup, `${JSON.stringify(this.read().catalog)}\n`, 'utf8')
    const temporary = `${this.targetFile}.tmp-${process.pid}-${Date.now()}`
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      fs.renameSync(temporary, this.targetFile)
    } finally {
      try { fs.rmSync(temporary, { force: true }) } catch { /* already renamed */ }
    }
    const written = this.explicit
      ? assertCatalog(readJson(this.targetFile), this.targetFile)
      : applyCatalogOverlay(this.readBaseline(), this.readOverlay())
    if (JSON.stringify(written) !== JSON.stringify(next)) throw new Error('catalog read-back mismatch')
    return { targetFile: this.targetFile, overlay: !this.explicit }
  }
}

export function catalogReportPath(ctx, provider, env = process.env) {
  const specific = env[`DSH_METADATA_REPORT_PATH_${provider.replaceAll('-', '_').toUpperCase()}`]
  if (typeof specific === 'string' && specific.length > 0) return specific
  if (provider === 'opencode-go' && typeof env.DSH_METADATA_REPORT_PATH === 'string' && env.DSH_METADATA_REPORT_PATH.length > 0) {
    return env.DSH_METADATA_REPORT_PATH
  }
  return path.join(homeDirOf(ctx, env), 'model-catalog-autosync', 'reports', `${provider}-catalog-update-latest.json`)
}
