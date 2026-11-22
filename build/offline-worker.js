// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// release 由构建按宿主写入，只接受清单内的同源静态文件。
const scope = self.registration.scope
if (self.location.origin !== release.origin) throw new Error('离线文件的部署来源不符')
const prefix = 'weftale-offline:' + scope + ':'
const cacheName = prefix + self.location.pathname
const entries = new Map(Object.entries(release.files).map(([path, hash]) => [new URL(path, scope).href, hash]))
const entry = release.entry && new URL(release.entry, scope).href

async function prepare() {
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  if (keys.length === entries.size && keys.every(key => entries.has(key.url))) return
  await cache.addAll([...entries].map(([url, integrity]) => new Request(url, {
    integrity, redirect: 'error', cache: 'reload', credentials: 'same-origin',
  })))
}

self.addEventListener('install', event => event.waitUntil(prepare()))
self.addEventListener('message', event => {
  if (event.data !== 'offline-ready' || !event.ports[0]) return
  const port = event.ports[0]
  event.waitUntil(prepare().then(() => port.postMessage(true), () => port.postMessage(false)))
})
self.addEventListener('activate', event => {
  // 浏览器会等旧版所有窗口关闭后再替换外壳。信任页按版本分作用域，旧外壳仍能打开对应页。
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith(prefix) && name !== cacheName)
    .map(name => caches.delete(name)))))
})
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  // 构建摘要固定了允许返回的字节，导航和预取请求的 Vary 请求头可能不同。
  const lookup = { cacheName, ignoreVary: true }
  if (entry && request.mode === 'navigate' && (url.origin + url.pathname === scope || url.origin + url.pathname === entry)) {
    event.respondWith((async () => {
      let response
      try {
        response = await fetch(request, { cache: 'no-store' })
        if (response.ok) return response
      } catch { /* 断网时使用完整的上一版入口。 */ }
      return await caches.match(entry, lookup) ?? response ?? Response.error()
    })())
  } else if (entries.has(request.url)) {
    event.respondWith(caches.match(request.url, lookup).then(hit => hit ?? fetch(request)))
  }
})
