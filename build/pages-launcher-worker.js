// SPDX-License-Identifier: AGPL-3.0-only
// 根首页离线导航只记录已准备的应用入口，不缓存应用、信任页或文档归档。
const origin = self.location.origin
if (self.registration.scope !== origin + '/') throw Error('首页作用域不符')
const cacheName = 'weftale-pages-launcher-v1'
const pathPattern = /^\/offline-app\/[a-f0-9]{64}\/(?:index|editor)\.html$/
const key = role => new URL('/__weftale-launcher-local__/' + role, origin).href
const valid = (path, role) => typeof path === 'string' && pathPattern.test(path) && path.endsWith(role === 'runtime' ? '/index.html' : '/editor.html')
async function remember(event) {
  const role = event.data?.role
  const path = event.data?.path
  if (!['runtime', 'editor'].includes(role) || !valid(path, role) || !event.source?.url) return false
  const client = new URL(event.source.url)
  if (client.origin !== origin || client.pathname !== path.replace(/[^/]+$/, 'bootstrap.html') || client.search) return false
  const cache = await caches.open(cacheName)
  await cache.put(key(role), new Response(path, { headers: { 'Content-Type': 'text/plain' } }))
  return true
}
self.addEventListener('message', event => {
  if (event.data?.type !== 'weftale-launcher-prepared' || !event.ports[0]) return
  const port = event.ports[0]
  event.waitUntil(remember(event).then(ok => port.postMessage(ok), () => port.postMessage(false)))
})
async function offlineHome() {
  const cache = await caches.open(cacheName)
  const links = []
  for (const [role, label] of [['runtime', '运行时'], ['editor', '编辑器']]) {
    const hit = await cache.match(key(role))
    if (!hit) continue
    const path = await hit.text()
    if (valid(path, role)) links.push('<li><a href="' + path + '">' + label + '</a></li>')
  }
  return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale · 织叙</title><h1>Weftale · 织叙</h1><p>离线入口：已准备的版本</p><ul>' + links.join('') + '</ul><p>未准备或已失效的版本需要联网。</p></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
}
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url)
  // 精确限制在首页导航，不代理任何其他请求。
  if (url.origin !== origin || url.search || request.method !== 'GET' || request.mode !== 'navigate' || request.destination !== 'document' || !['/', '/index.html'].includes(url.pathname)) return
  event.respondWith((async () => {
    try {
      const response = await fetch(request, { cache: 'no-store' })
      if (response.ok) return response
      return await offlineHome()
    } catch { return offlineHome() }
  })())
})
