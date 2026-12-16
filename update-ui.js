import fs from 'node:fs'
import { createHash } from 'node:crypto'

function shortHash(input) {
  return createHash('sha1').update(input).digest('hex').slice(0, 12)
}

function injectGraphRow(html, row) {
  const marker = 'window.__DSH_BOOT__ = '
  const start = html.indexOf(marker)
  if (start === -1) return html
  const bodyStart = start + marker.length
  const end = html.indexOf('</script>', bodyStart)
  if (end === -1) return html
  let graph
  try { graph = JSON.parse(html.slice(bodyStart, end).trim()) } catch { return html }
  if (!Array.isArray(graph) || graph.some((entry) => entry?.id === row.id)) return html
  graph.push(row)
  return html.slice(0, bodyStart) + JSON.stringify(graph).replaceAll('<', '\\u003c') + html.slice(end)
}

function json(res, value, status = 200) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

/** Mount the same-origin status/apply API and the self-hosted browser card. */
export function mountUpdateUi(ctx, manager, check) {
  let webServer
  try { webServer = ctx.get('webServer') } catch (error) {
    ctx.logger?.warn?.(`[autosync] webServer is unavailable; update UI routes were not mounted: ${String(error)}`)
    return false
  }
  if (webServer?.register === undefined) {
    ctx.logger?.warn?.('[autosync] webServer.register is unavailable; update UI routes were not mounted')
    return false
  }

  ctx.effect(() => webServer.register({
    kind: 'exact', path: '/model-catalog-autosync/status',
    handler: async (_req, res) => json(res, manager.status()),
  }), 'model-catalog-autosync: status route')
  ctx.effect(() => webServer.register({
    kind: 'exact', path: '/model-catalog-autosync/check',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, { ok: false, error: 'method not allowed' }, 405)
      try { await check(); return json(res, manager.status()) } catch (error) {
        return json(res, { ...manager.status(), ok: false, error: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  }), 'model-catalog-autosync: check route')
  ctx.effect(() => webServer.register({
    kind: 'exact', path: '/model-catalog-autosync/apply',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, { ok: false, error: 'method not allowed' }, 405)
      try { return json(res, await manager.apply()) } catch (error) {
        return json(res, { ...manager.status(), ok: false, error: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  }), 'model-catalog-autosync: apply route')
  ctx.effect(() => webServer.register({
    kind: 'exact', path: '/model-catalog-autosync/dismiss',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, { ok: false, error: 'method not allowed' }, 405)
      return json(res, manager.dismiss())
    },
  }), 'model-catalog-autosync: dismiss route')

  let bytes
  try { bytes = fs.readFileSync(new URL('./client.js', import.meta.url)) } catch { return true }
  const rev = shortHash(bytes)
  ctx.effect(() => webServer.register({
    kind: 'exact', path: '/model-catalog-autosync/client.js',
    handler: async (_req, res) => {
      res.setHeader('content-type', 'text/javascript; charset=utf-8')
      res.setHeader('cache-control', 'no-cache')
      res.end(bytes)
    },
  }), 'model-catalog-autosync: client route')
  if (typeof webServer.tapIndex === 'function') {
    ctx.effect(() => webServer.tapIndex((html) => injectGraphRow(html, {
      id: '@local/dsh-model-catalog-autosync',
      url: `/model-catalog-autosync/client.js?rev=${rev}`,
      rev,
      inject: ['@deepseek-ai/dsh-client-runtime'],
      immediately: true,
    })), 'model-catalog-autosync: client boot graph')
  }
  return true
}
