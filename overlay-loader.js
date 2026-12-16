import { CatalogStore } from './catalog-store.js'
import { activateCatalog, recordCatalogActivationError, reloadCatalogConsumers } from './runtime-catalog.js'

const OVERLAY_PROVIDERS = ['opencode-go', 'kimi-coding', 'openai']

/** Hydrate saved overlays, then remount the original adapter once if any changed. */
export async function activateCatalogOverlays(ctx) {
  const activated = []
  for (const provider of OVERLAY_PROVIDERS) {
    try {
      const store = new CatalogStore(ctx, provider)
      if (store.readOverlay() === undefined) continue
      await activateCatalog(ctx, provider, store.read().catalog)
      activated.push(provider)
    } catch (error) {
      // Keep the original adapter available if one optional overlay is invalid
      // or a future pi-ai layout no longer exposes the expected registry.
      ctx.logger?.warn?.(`[autosync] could not activate ${provider} user catalog: ${String(error)}`)
    }
  }
  if (activated.length > 0) {
    try {
      await reloadCatalogConsumers(ctx, activated)
    } catch (error) {
      for (const provider of activated) recordCatalogActivationError(provider, error)
      throw error
    }
  }
  return activated
}
