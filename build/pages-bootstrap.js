// SPDX-License-Identifier: AGPL-3.0-only
// 此公开引导页只准备当前版本；不访问应用或信任存储。
const root = document.documentElement
const fail = () => { root.dataset.pagesState = 'unavailable'; document.body.textContent = '当前版本尚未准备好，请联网重试。' }
const scope = new URL('./', location.href).href
const script = new URL('worker.js', scope).href
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function check(worker) {
  return new Promise(resolve => {
    const ch = new MessageChannel()
    const finish = ok => { clearTimeout(timer); ch.port1.close(); resolve(ok) }
    const timer = setTimeout(() => finish(false), 1500)
    ch.port1.onmessage = event => finish(event.data === true)
    try { worker.postMessage('offline-ready', [ch.port2]) } catch { finish(false) }
  })
}
async function prepare() {
  if (!isSecureContext || location.origin !== release.origin || new URL(release.scope, release.origin).href !== scope || !navigator.serviceWorker) throw Error('不支持版本作用域')
  const sw = navigator.serviceWorker
  let registration = await sw.getRegistration(scope)
  if (!registration || registration.scope !== scope) registration = await sw.register(script, { scope, updateViaCache: 'none' })
  if (registration.scope !== scope) throw Error('作用域不符')
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const worker = registration.active
    if (worker?.state === 'activated' && worker.scriptURL === script && await check(worker)) return
    await sleep(150)
  }
  throw Error('版本未就绪')
}
// 首页只保留已准备版本的导航链接；不改变版本 SW 或信任源。
async function rememberLauncher() {
  if (release.role === 'trust') return
  const sw = navigator.serviceWorker
  const script = new URL('/launcher-worker.js', location.origin).href
  const scope = new URL('/', location.origin).href
  try {
    let reg = await sw.getRegistration(scope)
    if (!reg || reg.scope !== scope) reg = await sw.register(script, { scope, updateViaCache: 'none' })
    if (reg.scope !== scope) return
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const active = reg.active
      if (active?.state === 'activated' && active.scriptURL === script) {
        const ok = await new Promise(resolve => {
          const ch = new MessageChannel()
          const finish = value => { clearTimeout(timer); ch.port1.close(); resolve(value) }
          const timer = setTimeout(() => finish(false), 1500)
          ch.port1.onmessage = e => finish(e.data === true)
          try { active.postMessage({ type: 'weftale-launcher-prepared', role: release.role, path: new URL(release.entry, release.origin + release.scope).pathname }, [ch.port2]) } catch { finish(false) }
        })
        if (ok) return
      }
      await sleep(100)
    }
  } catch { /* 版本本身已准备；首页不可用不改变版本的准入。 */ }
}
async function prepareTrust() {
  const frame = document.createElement('iframe')
  frame.hidden = true
  try {
    await new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); window.removeEventListener('message', receive) }
      const receive = event => {
        if (event.origin !== release.trustOrigin || event.source !== frame.contentWindow || event.data?.type !== 'weftale-pages-ready' || event.data?.version !== release.trustVersion) return
        cleanup(); resolve()
      }
      const timer = setTimeout(() => { cleanup(); reject(Error('信任版本未就绪')) }, 120_000)
      window.addEventListener('message', receive)
      frame.src = new URL('/offline-trust/' + release.trustVersion + '/bootstrap.html', release.trustOrigin).href
      document.body.appendChild(frame)
    })
  } finally { frame.remove() }
}
(async () => {
  try {
    root.dataset.pagesState = 'preparing'
    if (release.role === 'trust') {
      if (window.parent === window) return fail()
      await prepare()
      root.dataset.pagesState = 'ready'
      window.parent.postMessage({ type: 'weftale-pages-ready', version: release.version }, release.shellOrigin)
      return
    }
    await Promise.all([prepare(), prepareTrust()])
    await rememberLauncher()
    root.dataset.pagesState = 'ready'
    location.replace(new URL(release.entry, scope).href)
  } catch { fail() }
})()
