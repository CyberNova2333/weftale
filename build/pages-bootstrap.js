// SPDX-License-Identifier: AGPL-3.0-only
// 此公开引导页只准备当前版本；不访问应用或信任存储。
const root = document.documentElement
const scope = new URL('./', location.href).href
const script = new URL('worker.js', scope).href
const IDLE_MS = 120_000
const TOTAL_MS = 30 * 60_000
const BATCH_MS = 115_000
const statusRows = new Map()
const lastErrors = new Map()
const phaseLabels = { download: '下载并校验分块', assemble: '校验并组装完整文件', verify: '复核完整文件', store: '写入版本缓存', cleanup: '回收重复分块', ready: '准备完成' }
const errorLabels = { network: '下载暂时失败', integrity: '资源完整性校验未通过', storage: '浏览器存储操作失败', quota: '浏览器报告存储空间不足' }
const lifetime = new AbortController()
const withinTime = deadline => !lifetime.signal.aborted && Date.now() < deadline
// 仅停止本流程的等待；浏览器原生注册没有可撤回接口，迟到结果不再驱动后续操作。
function beforeDeadline(operation, deadline) {
  return new Promise((resolve, reject) => {
    let settled = false, timer
    const finish = (ok, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      lifetime.signal.removeEventListener('abort', cancelled)
      if (ok) resolve(value); else reject(value)
    }
    const cancelled = () => finish(false, Error('准备已结束'))
    if (!withinTime(deadline)) return cancelled()
    timer = setTimeout(cancelled, Math.max(0, deadline - Date.now()))
    lifetime.signal.addEventListener('abort', cancelled, { once: true })
    try {
      Promise.resolve(operation()).then(value => {
        if (withinTime(deadline)) finish(true, value)
        else cancelled()
      }, error => finish(false, error))
    } catch (error) { finish(false, error) }
  })
}
const sleep = ms => new Promise((resolve, reject) => {
  const finish = error => {
    clearTimeout(timer)
    lifetime.signal.removeEventListener('abort', cancelled)
    if (error) reject(error); else resolve()
  }
  const cancelled = () => finish(Error('准备已结束'))
  const timer = setTimeout(() => finish(), ms)
  lifetime.signal.addEventListener('abort', cancelled, { once: true })
  if (lifetime.signal.aborted) cancelled()
})
const mib = n => (n / (1024 * 1024)).toFixed(2) + ' MiB'
function showProgress(side, progress) {
  let row = statusRows.get(side)
  if (!row) {
    const label = document.createElement('p')
    const bar = document.createElement('progress')
    const detail = document.createElement('p')
    detail.hidden = true
    detail.setAttribute('role', 'status')
    detail.setAttribute('data-preparation-detail', '')
    bar.max = 1; bar.value = 0
    bar.setAttribute('aria-label', side === 'trust' ? '信任源准备进度' : '应用准备进度')
    document.body.append(label, bar, detail)
    row = { label, bar, detail }; statusRows.set(side, row)
  }
  const phase = progress.error?.stage ?? progress.phase ?? (progress.ready ? 'ready' : progress.verified === progress.total ? 'assemble' : 'download')
  row.label.textContent = (side === 'trust' ? '信任源' : '应用') + '：已校验 ' + mib(progress.verified) + ' / ' + mib(progress.total) + '，文件 ' + progress.files + ' / ' + progress.totalFiles + '，' + phaseLabels[phase] + (progress.failed && progress.error?.kind !== 'quota' ? '，正在重试' : '')
  row.detail.hidden = !progress.error
  if (progress.error) {
    const error = progress.error
    lastErrors.set(side, error)
    row.detail.textContent = errorLabels[error.kind] + '；阶段：' + phaseLabels[error.stage] + (error.resource ? '；资源：' + error.resource : '') + '。'
  } else lastErrors.delete(side)
  row.bar.max = Math.max(1, progress.total)
  row.bar.value = progress.verified
}
function validProgress(p) {
  if (!p || (p.failed !== undefined && typeof p.failed !== 'boolean') || (p.ready && p.failed)) return false
  if (p.phase !== undefined && (typeof p.phase !== 'string' || !Object.hasOwn(phaseLabels, p.phase) || (p.phase === 'ready' && !p.ready))) return false
  if (p.error !== undefined) {
    const error = p.error
    if (!p.failed || !error || typeof error.stage !== 'string' || error.stage === 'ready' || !Object.hasOwn(phaseLabels, error.stage) || typeof error.kind !== 'string' || !Object.hasOwn(errorLabels, error.kind) || typeof error.resource !== 'string' || error.resource.length > 240 || /[\\\u0000-\u001f\u007f:?#]/u.test(error.resource) || error.resource.startsWith('/') || error.resource.split('/').some(part => part === '.' || part === '..')) return false
  }
  return Number.isSafeInteger(p.verified) && Number.isSafeInteger(p.total) && p.total > 0 && p.total <= 900 * 1024 * 1024 && p.verified >= 0 && p.verified <= p.total && Number.isSafeInteger(p.files) && Number.isSafeInteger(p.totalFiles) && p.files >= 0 && p.files <= p.totalFiles && p.totalFiles > 0 && p.totalFiles <= 20000 && typeof p.ready === 'boolean' && (!p.ready || (p.verified === p.total && p.files === p.totalFiles))
}
function relay(type, extra = {}) {
  if (release.role === 'trust' && window.parent !== window) window.parent.postMessage({ type, version: release.version, ...extra }, release.shellOrigin)
}
function fail() {
  lifetime.abort()
  root.dataset.pagesState = 'unavailable'
  const notice = document.createElement('p')
  notice.textContent = [...lastErrors.values()].some(error => error.kind === 'quota')
    ? '浏览器无法为当前版本分配足够的存储空间。请释放设备空间或检查此站点的存储权限，然后重新准备。已校验且可恢复的资源会保留。'
    : '当前版本尚未准备好。已校验的资源会尽量保留，请按上方提示检查网络或可用存储空间后重试。'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = '重新准备'
  retry.addEventListener('click', () => location.reload())
  document.body.append(notice, retry)
  relay('weftale-pages-unavailable')
}
async function batch(worker, timeout) {
  return new Promise(resolve => {
    const ch = new MessageChannel()
    const finish = value => {
      clearTimeout(timer); ch.port1.close()
      lifetime.signal.removeEventListener('abort', cancelled)
      resolve(value)
    }
    const cancelled = () => finish(null)
    const timer = setTimeout(cancelled, timeout)
    ch.port1.onmessage = event => finish(event.data)
    lifetime.signal.addEventListener('abort', cancelled, { once: true })
    if (lifetime.signal.aborted) return cancelled()
    try { worker.postMessage('offline-prepare', [ch.port2]) } catch { finish(null) }
  })
}
async function prepare() {
  if (!isSecureContext || location.origin !== release.origin || new URL(release.scope, release.origin).href !== scope || !navigator.serviceWorker) throw Error('不支持版本作用域')
  const sw = navigator.serviceWorker
  const started = Date.now(), deadline = started + TOTAL_MS
  let lastProgress = started, bestBytes = -1, bestFiles = -1, total, totalFiles
  const currentDeadline = () => Math.min(deadline, lastProgress + IDLE_MS)
  let registration = await beforeDeadline(() => sw.getRegistration(scope), currentDeadline())
  if (!registration || registration.scope !== scope) registration = await beforeDeadline(() => sw.register(script, { scope, updateViaCache: 'none' }), currentDeadline())
  if (registration.scope !== scope) throw Error('作用域不符')
  while (withinTime(currentDeadline())) {
    const worker = registration.active
    if (worker?.state === 'activated' && worker.scriptURL === script) {
      const progress = await batch(worker, Math.max(1, Math.min(BATCH_MS, deadline - Date.now(), lastProgress + IDLE_MS - Date.now())))
      if (!withinTime(currentDeadline())) throw Error('准备已结束')
      if (validProgress(progress)) {
        if (total !== undefined && (total !== progress.total || totalFiles !== progress.totalFiles)) throw Error('版本进度不符')
        total = progress.total; totalFiles = progress.totalFiles
        if (progress.verified > bestBytes || progress.files > bestFiles) {
          bestBytes = Math.max(bestBytes, progress.verified)
          bestFiles = Math.max(bestFiles, progress.files)
          lastProgress = Date.now()
        }
        showProgress(release.role === 'trust' ? 'trust' : 'app', progress)
        relay('weftale-pages-progress', { progress })
        if (progress.ready && registration.active?.scriptURL === script && registration.active.state === 'activated') return
        if (progress.error?.kind === 'quota') throw Error('版本存储空间不足')
        if (progress.failed) await sleep(Math.max(0, Math.min(800, currentDeadline() - Date.now())))
      } else await sleep(Math.max(0, Math.min(500, currentDeadline() - Date.now())))
    } else await sleep(Math.max(0, Math.min(150, currentDeadline() - Date.now())))
  }
  throw Error('版本未就绪')
}
// 首页只保留已准备版本的导航链接；不改变版本 SW 或信任源。
async function rememberLauncher() {
  if (release.role === 'trust') return
  const sw = navigator.serviceWorker
  const script = new URL('/launcher-worker.js', location.origin).href
  const scope = new URL('/', location.origin).href
  const deadline = Date.now() + 8000
  try {
    let reg = await beforeDeadline(() => sw.getRegistration(scope), deadline)
    if (!reg || reg.scope !== scope) reg = await beforeDeadline(() => sw.register(script, { scope, updateViaCache: 'none' }), deadline)
    if (reg.scope !== scope || !withinTime(deadline)) return
    // 请求检查入口呈现的新版本；遵循正常生命周期，不强制接管或清除任何版本数据。
    if (reg.active?.scriptURL === script) void reg.update().catch(() => {})
    while (withinTime(deadline)) {
      const active = reg.active
      if (active?.state === 'activated' && active.scriptURL === script) {
        const ok = await new Promise(resolve => {
          const ch = new MessageChannel()
          const finish = value => {
            clearTimeout(timer); ch.port1.close()
            lifetime.signal.removeEventListener('abort', cancelled)
            resolve(value)
          }
          const cancelled = () => finish(false)
          const timer = setTimeout(cancelled, Math.max(0, Math.min(1500, deadline - Date.now())))
          ch.port1.onmessage = e => finish(withinTime(deadline) && e.data === true)
          lifetime.signal.addEventListener('abort', cancelled, { once: true })
          if (!withinTime(deadline)) return cancelled()
          try { active.postMessage({ type: 'weftale-launcher-prepared', role: release.role, path: new URL(release.entry, release.origin + release.scope).pathname }, [ch.port2]) } catch { finish(false) }
        })
        if (ok) return
      }
      if (!withinTime(deadline)) return
      await sleep(Math.max(0, Math.min(100, deadline - Date.now())))
    }
  } catch { /* 版本本身已准备；首页不可用不改变版本的准入。 */ }
}
async function prepareTrust() {
  const frame = document.createElement('iframe')
  frame.hidden = true
  try {
    await new Promise((resolve, reject) => {
      let lastProgress = Date.now(), bestBytes = -1, bestFiles = -1, total, totalFiles
      const deadline = lastProgress + TOTAL_MS
      const cleanup = () => { clearInterval(timer); window.removeEventListener('message', receive); lifetime.signal.removeEventListener('abort', cancelled) }
      const stop = error => { cleanup(); reject(error) }
      const cancelled = () => stop(Error('准备已结束'))
      const receive = event => {
        if (event.origin !== release.trustOrigin || event.source !== frame.contentWindow || event.data?.version !== release.trustVersion) return
        if (!withinTime(Math.min(deadline, lastProgress + IDLE_MS))) return stop(Error('信任版本未就绪'))
        if (event.data.type === 'weftale-pages-progress' && validProgress(event.data.progress)) {
          const p = event.data.progress
          if (total !== undefined && (total !== p.total || totalFiles !== p.totalFiles)) return stop(Error('信任版本进度不符'))
          total = p.total; totalFiles = p.totalFiles
          if (p.verified > bestBytes || p.files > bestFiles) {
            bestBytes = Math.max(bestBytes, p.verified); bestFiles = Math.max(bestFiles, p.files); lastProgress = Date.now()
          }
          showProgress('trust', p)
        } else if (event.data.type === 'weftale-pages-ready') { cleanup(); resolve() }
        else if (event.data.type === 'weftale-pages-unavailable') stop(Error('信任版本未就绪'))
      }
      const timer = setInterval(() => {
        if (Date.now() >= deadline || Date.now() - lastProgress >= IDLE_MS) stop(Error('信任版本未就绪'))
      }, 1000)
      window.addEventListener('message', receive)
      lifetime.signal.addEventListener('abort', cancelled, { once: true })
      if (lifetime.signal.aborted) return cancelled()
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
      relay('weftale-pages-ready')
      return
    }
    await Promise.all([prepare(), prepareTrust()])
    await rememberLauncher()
    if (lifetime.signal.aborted) throw Error('准备已结束')
    root.dataset.pagesState = 'ready'
    location.replace(new URL(release.entry, scope).href)
  } catch { fail() }
})()
