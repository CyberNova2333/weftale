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
  let html = offlinePage.html
  for (const [role, label] of [['runtime', '运行时'], ['editor', '编辑器']]) {
    const hit = await cache.match(key(role))
    const path = hit ? await hit.text() : undefined
    const prepared = valid(path, role)
    const slot = role.toUpperCase()
    // 只有严格限定的内容版本路径可以进入模板；缺少记录时不生成可打开的链接。
    const action = prepared
      ? '<a class="entry-button entry-button--primary" href="' + path + '">打开已准备的' + label + ' →</a>'
      : '<span class="entry-unavailable">请联网完成首次准备</span>'
    html = html.replace('{{' + slot + '_ACTION}}', action)
      .replace('{{' + slot + '_STATUS}}', prepared ? '此浏览器已准备' : '尚无已准备记录')
  }
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': offlinePage.policy, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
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
