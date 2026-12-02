// SPDX-License-Identifier: AGPL-3.0-only
// 裸静态托管的不可变版本作用域：轻量激活、有界准备批次与逐字节完整性校验。
const scope = self.registration.scope
if (self.location.origin !== release.origin || scope !== new URL(release.scope, release.origin).href) throw Error('版本作用域不符')
const entries = new Map(Object.entries(release.files).map(([name, value]) => [new URL(name, scope).href, value]))
const cacheName = 'weftale-pages:' + scope
const partsName = cacheName + ':parts'
const marker = new URL('__weftale-prepared__', scope).href
const bootstrapUrl = new URL('bootstrap.html', scope).href
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('')
const verified = async (bytes, meta) => bytes.byteLength === meta.size && await sha256(bytes) === meta.hash
const partUrl = meta => new URL('payload/' + meta.hash + '.txt', scope).href
const totalBytes = [...entries.values()].reduce((n, meta) => n + meta.size, 0)
let preparing
async function ready() {
  if (!await caches.has(cacheName)) return false
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  if (keys.length !== entries.size + 1 || !keys.some(k => k.url === marker) || !keys.every(k => k.url === marker || entries.has(k.url))) return false
  return (await (await cache.match(marker))?.text()) === release.version
}
// 下载边界以实际响应体进展为准，不以单个大文件的总时长假装网络停滞。
async function download(url, meta, raw = false) {
  const controller = new AbortController()
  let idle
  const resetIdle = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(), 30_000) }
  const deadline = setTimeout(() => controller.abort(), 100_000)
  resetIdle()
  try {
    const response = await fetch(url, { cache: 'reload', redirect: 'error', credentials: 'same-origin', signal: controller.signal })
    if (response.status !== 200 || response.url !== url || !response.body) throw Error('载荷不可用')
    const length = raw ? meta.size : Math.ceil(meta.size / 3) * 4
    const encoded = new Uint8Array(length)
    const reader = response.body.getReader()
    let offset = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value.byteLength) continue
        if (offset + value.byteLength > length) throw Error('载荷超出登记长度')
        encoded.set(value, offset)
        offset += value.byteLength
        resetIdle()
      }
    } finally { reader.releaseLock() }
    if (offset !== length) throw Error('载荷长度不符')
    let bytes = encoded
    if (!raw) {
      const decoded = atob(new TextDecoder('utf-8', { fatal: true }).decode(encoded))
      bytes = new Uint8Array(decoded.length)
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
    }
    if (!await verified(bytes, meta)) throw Error('载荷摘要不符')
    return bytes
  } finally {
    clearTimeout(idle)
    clearTimeout(deadline)
    controller.abort()
  }
}
async function readVerified(cache, url, meta) {
  const hit = await cache.match(url)
  if (!hit) return null
  const bytes = await hit.arrayBuffer()
  if (!await verified(bytes, meta)) {
    await cache.delete(url)
    return null
  }
  return new Uint8Array(bytes)
}
async function assemble(cache, parts, url, meta) {
  const bytes = new Uint8Array(meta.size)
  let offset = 0
  for (const part of meta.chunks) {
    const data = await readVerified(parts, partUrl(part), part)
    if (!data || offset + data.byteLength > bytes.length) throw Error('分块未就绪')
    bytes.set(data, offset)
    offset += data.byteLength
  }
  if (offset !== bytes.length || !await verified(bytes, meta)) throw Error('完整文件摘要不符')
  await cache.put(url, new Response(bytes))
}
async function state(cache, parts) {
  const full = new Set((await cache.keys()).map(k => k.url))
  const partial = new Set((await parts.keys()).map(k => k.url))
  let bytes = 0, files = 0
  for (const [url, meta] of entries) {
    if (full.has(url)) { bytes += meta.size; files++; continue }
    for (const part of meta.chunks ?? []) if (partial.has(partUrl(part))) bytes += part.size
  }
  return { verified: bytes, total: totalBytes, files, totalFiles: entries.size, ready: await ready() }
}
// 同一版本仅执行一个批次。不同页面可复用该批次，失败保留已校验文件与分块。
async function prepareBatch() {
  const cache = await caches.open(cacheName)
  const parts = await caches.open(partsName)
  if (await ready()) {
    let valid = true
    for (const [url, meta] of entries) if (!await readVerified(cache, url, meta)) valid = false
    if (valid) return state(cache, parts)
  }
  await cache.delete(marker)
  const full = new Set((await cache.keys()).map(k => k.url))
  const partial = new Set((await parts.keys()).map(k => k.url))
  const jobs = [], scheduled = new Set()
  const add = (key, fn) => {
    if (!scheduled.has(key) && jobs.length < 4) { scheduled.add(key); jobs.push(fn) }
  }
  for (const [url, meta] of entries) {
    if (full.has(url)) continue
    if (!meta.chunks) {
      add(url, async () => cache.put(url, new Response(await download(meta.raw ? url : partUrl(meta), meta, meta.raw))))
    } else {
      const missing = meta.chunks.filter(part => !partial.has(partUrl(part)))
      if (!missing.length) add(url, () => assemble(cache, parts, url, meta))
      else for (const part of missing) {
        const key = partUrl(part)
        add(key, async () => parts.put(key, new Response(await download(key, part))))
      }
    }
    if (jobs.length >= 4) break
  }
  const results = await Promise.allSettled(jobs.map(fn => fn()))
  const progress = await state(cache, parts)
  if (progress.files === entries.size) {
    // 完整批次提交前重验所有最终字节；部分缓存或陈旧条目不能成为就绪凭据。
    for (const [url, meta] of entries) if (!await readVerified(cache, url, meta)) return { ...await state(cache, parts), failed: true }
    for (const key of await cache.keys()) if (!entries.has(key.url)) await cache.delete(key)
    await cache.put(marker, new Response(release.version))
    if (await ready()) {
      await caches.delete(partsName)
      return { verified: totalBytes, total: totalBytes, files: entries.size, totalFiles: entries.size, ready: true }
    }
  }
  return { ...await state(cache, parts), failed: results.some(x => x.status === 'rejected') }
}
self.addEventListener('message', event => {
  const port = event.ports[0]
  if (!port) return
  if (event.data === 'offline-ready') {
    event.waitUntil(ready().then(ok => port.postMessage(ok), () => port.postMessage(false)))
    return
  }
  if (event.data !== 'offline-prepare' || event.source?.url !== bootstrapUrl) return
  preparing ??= prepareBatch().finally(() => { preparing = undefined })
  event.waitUntil(preparing.then(progress => port.postMessage(progress), () => port.postMessage({ failed: true })))
})
const denied = () => new Response('Unavailable', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } })
self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (url.origin !== release.origin || !url.href.startsWith(scope)) return
  const meta = entries.get(url.href)
  if (request.method !== 'GET' || !meta || url.search || url.hash) { event.respondWith(denied()); return }
  if (meta.document && (request.mode !== 'navigate' || (meta.document !== 'bootstrap' && request.destination !== meta.document))) { event.respondWith(denied()); return }
  event.respondWith((async () => {
    try {
      // 未准备时仅允许经摘要校验的惰性引导页重新进入；绝不返回部分受保护产物。
      if (!meta.raw && !await ready()) return denied()
      const cache = await caches.open(cacheName)
      let bytes = await readVerified(cache, url.href, meta)
      if (!bytes && meta.raw) {
        bytes = await download(url.href, meta, true)
        await cache.put(url.href, new Response(bytes))
      }
      if (!bytes) {
        await cache.delete(marker)
        return denied()
      }
      const headers = { 'Content-Type': meta.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' }
      if (meta.policy) headers['Content-Security-Policy'] = meta.policy
      return new Response(bytes, { headers })
    } catch { return denied() }
  })())
})
