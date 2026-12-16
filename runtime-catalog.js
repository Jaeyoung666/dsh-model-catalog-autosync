import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

function text(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** Read the launcher's installation facts without depending on shell-only env. */
export function profileContextOf(ctx) {
  try {
    const profile = ctx?.get?.('profileContext')
    return typeof profile === 'object' && profile !== null ? profile : undefined
  } catch {
    return undefined
  }
}

/** Resolve the actual @deepseek-ai/dsh package directory for this process. */
export function installDirOf(ctx, env = process.env) {
  const anchor = text(profileContextOf(ctx)?.installAnchor)
  if (anchor !== undefined) return path.dirname(anchor)
  const fromShell = text(env.DSH_INSTALL_DIR)
  if (fromShell !== undefined) return path.resolve(fromShell)
  throw new Error(
    'CATALOG_LOCATION_UNAVAILABLE: DSH did not expose profileContext.installAnchor; '
    + 'start the plugin in a profile-launched Harness or set DSH_INSTALL_DIR for standalone tools',
  )
}

/** Resolve the writable per-user state root, preferring the launcher over env. */
export function homeDirOf(ctx, env = process.env) {
  return text(profileContextOf(ctx)?.home)
    ?? text(env.DSH_HOME)
    ?? path.join(os.homedir(), '.dsh')
}

function explicitCatalogPath(provider, env) {
  const specific = text(env[`DSH_CATALOG_PATH_${provider.replaceAll('-', '_').toUpperCase()}`])
  if (specific !== undefined) return specific
  return provider === 'opencode-go' ? text(env.DSH_CATALOG_PATH) : undefined
}

/** Resolve pi-ai through the running DSH package, including pnpm/source layouts. */
export function piAiDistOf(ctx, env = process.env) {
  const install = installDirOf(ctx, env)
  const require = createRequire(path.join(install, 'package.json'))
  try {
    const providerModule = require.resolve('@earendil-works/pi-ai/providers/all')
    return path.dirname(path.dirname(providerModule))
  } catch {
    // Compatibility with an installed layout whose package exports differ;
    // subsequent reads still verify that the catalog actually exists here.
    return path.resolve(install, '..', '..', '@earendil-works', 'pi-ai', 'dist')
  }
}

/** The installed, read-only baseline JSON. Explicit paths remain test overrides. */
export function installedCatalogPath(ctx, provider, env = process.env) {
  const explicit = explicitCatalogPath(provider, env)
  if (explicit !== undefined) return path.resolve(explicit)
  return path.join(piAiDistOf(ctx, env), 'providers', 'data', `${provider}.json`)
}

export function hasExplicitCatalogPath(provider, env = process.env) {
  return explicitCatalogPath(provider, env) !== undefined
}

/** Full-file updates used only by an explicit standalone/test path. */
export function writableCatalogPath(ctx, provider, home, env = process.env) {
  const explicit = explicitCatalogPath(provider, env)
  return explicit === undefined
    ? path.join(home ?? homeDirOf(ctx, env), 'model-catalog-autosync', 'catalogs', `${provider}.json`)
    : path.resolve(explicit)
}

const activationErrors = new Map()

export function catalogActivationError(provider) {
  return activationErrors.get(provider)
}

export function recordCatalogActivationError(provider, error) {
  activationErrors.set(provider, error instanceof Error ? error.message : String(error))
}

/** Load the user overlay before dsh-llm-pi-ai resolves its initial profiles. */
export async function activateCatalog(ctx, provider, catalog) {
  try {
    const dist = piAiDistOf(ctx)
    const [generated, flatten] = await Promise.all([
      import(pathToFileURL(path.join(dist, 'models.generated.js')).href),
      import(pathToFileURL(path.join(dist, 'model-catalog.js')).href),
    ])
    if (generated.MODELS?.[provider] === undefined || typeof flatten.flattenChatModelCatalog !== 'function') {
      throw new Error(`CATALOG_RUNTIME_UNSUPPORTED: pi-ai does not expose the expected registry for ${provider}`)
    }
    // Preserve each model's own api/baseUrl, including mixed-protocol routes.
    generated.MODELS[provider] = flatten.flattenChatModelCatalog(provider, catalog)
    activationErrors.delete(provider)
  } catch (error) {
    recordCatalogActivationError(provider, error)
    throw error
  }
}

/**
 * Recreate the existing adapter entry after its runtime catalog changes. Its
 * row id, name, user config and settings namespace stay untouched, so existing
 * profile patches continue to assert the original package name.
 */
export async function reloadCatalogConsumers(ctx, providers) {
  const llm = ctx?.get?.('llm')
  const loader = ctx?.get?.('loader')
  if (llm?.listConfigurableProviders === undefined || loader?.entries === undefined) {
    throw new Error('CATALOG_RELOAD_UNAVAILABLE: the llm and loader services are required')
  }
  const directories = llm.listConfigurableProviders()
  const namespaces = new Set(providers.map((provider) => (
    directories.find((entry) => entry.provider === provider)?.settingsNs ?? 'llm-pi-ai'
  )))
  const entries = [...loader.entries()].filter((entry) => (
    namespaces.has(entry.options.id) && entry.options.name === '@deepseek-ai/dsh-llm-pi-ai'
  ))
  if (entries.length === 0) {
    throw new Error(`CATALOG_RELOAD_UNAVAILABLE: no adapter entry for ${[...namespaces].join(', ')}`)
  }
  const reload = async () => {
    for (const entry of entries) {
      if (typeof entry.fiber?.restart !== 'function') {
        throw new Error(`CATALOG_RELOAD_UNAVAILABLE: adapter ${entry.options.id} has no active fiber`)
      }
      await entry.fiber.restart()
    }
  }
  const hmr = ctx?.get?.('hmr')
  if (typeof hmr?.runExclusive === 'function') return hmr.runExclusive(reload)
  return reload()
}
