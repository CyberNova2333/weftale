// SPDX-License-Identifier: AGPL-3.0-only
// 裸静态托管的不可变版本作用域。release 由构建器生成，所有受保护字节经校验后才可返回。
const scope = self.registration.scope
if (self.location.origin !== release.origin || scope !== new URL(release.scope, release.origin).href) throw Error('版本作用域不符')
const entries = new Map(Object.entries(release.files).map(([name, value]) => [new URL(name, scope).href, value]))
const cacheName = 'weftale-pages:' + scope
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('')
const verified = async (bytes, meta) => bytes.byteLength === meta.size && await sha256(bytes) === meta.hash
async function ready() {
  if (!await caches.has(cacheName)) return false
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  return keys.length === entries.size && keys.every(key => entries.has(key.url))
}
async function prepare() {
  const cache = await caches.open(cacheName)
  try {
    for (const [url, meta] of entries) {
      const src = meta.raw ? url : new URL('payload/' + meta.hash + '.txt', scope).href
      const response = await fetch(src, { cache: 'reload', redirect: 'error', credentials: 'same-origin' })
      if (!response.ok || response.url !== src) throw Error('载荷不可用')
      let bytes
      if (meta.raw) bytes = await response.arrayBuffer()
      else {
        const decoded = atob(await response.text())
        const result = new Uint8Array(decoded.length)
        for (let i = 0; i < decoded.length; i++) result[i] = decoded.charCodeAt(i)
        bytes = result.buffer
      }
      if (!await verified(bytes, meta)) throw Error('载荷摘要不符')
      await cache.put(url, new Response(bytes))
    }
    if (!await ready()) throw Error('版本缓存不完整')
  } catch (error) {
    await caches.delete(cacheName)
    throw error
  }
}
self.addEventListener('install', event => event.waitUntil(prepare()))
self.addEventListener('message', event => {
  if (event.data !== 'offline-ready' || !event.ports[0]) return
  event.waitUntil(ready().then(ok => event.ports[0].postMessage(ok), () => event.ports[0].postMessage(false)))
})
const denied = () => new Response('Unavailable', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  // 版本之外的请求（含既有文档移交通道）不由本 Worker 接管。
  if (url.origin !== release.origin || !url.href.startsWith(scope)) return
  const meta = entries.get(url.href)
  if (request.method !== 'GET' || !meta || url.search || url.hash) { event.respondWith(denied()); return }
  if (meta.document && (request.mode !== 'navigate' || (meta.document !== 'bootstrap' && request.destination !== meta.document))) { event.respondWith(denied()); return }
  event.respondWith((async () => {
    try {
      const hit = await caches.match(url.href, { cacheName, ignoreVary: true })
      if (!hit) return denied()
      const bytes = await hit.arrayBuffer()
      if (!await verified(bytes, meta)) return denied()
      const headers = { 'Content-Type': meta.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
      if (meta.policy) headers['Content-Security-Policy'] = meta.policy
      return new Response(bytes, { headers })
    } catch { return denied() }
  })())
})
