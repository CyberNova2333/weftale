// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

function namedWorker(registration: ServiceWorkerRegistration | undefined, script: URL) {
  return [registration?.installing, registration?.waiting, registration?.active]
    .find(worker => worker?.scriptURL === script.href && worker.state !== 'redundant')
}

async function checkWorker(script: URL, signal: AbortSignal): Promise<boolean> {
  const scope = new URL('./', script).href
  const existing = await navigator.serviceWorker.getRegistration(scope)
  const installed = existing?.scope === scope ? namedWorker(existing, script) : undefined
  if (signal.aborted) return false
  const worker = installed ?? namedWorker(await navigator.serviceWorker.register(script.href, { scope }), script)
  if (!worker || signal.aborted) return false
  return new Promise<boolean>(resolve => {
    const channel = new MessageChannel()
    const finish = (ready: boolean) => {
      channel.port1.close()
      worker.removeEventListener('statechange', changed)
      signal.removeEventListener('abort', cancel)
      resolve(ready)
    }
    const cancel = () => finish(false)
    const changed = () => {
      if (worker.state === 'installing') return
      if (worker.state === 'redundant') return cancel()
      worker.removeEventListener('statechange', changed)
      // 冷启动时也核对缓存是否仍在；浏览器可能单独回收站点缓存。
      try { worker.postMessage('offline-ready', [channel.port2]) } catch { cancel() }
    }
    channel.port1.onmessage = ev => finish(ev.data === true)
    worker.addEventListener('statechange', changed)
    signal.addEventListener('abort', cancel, { once: true })
    changed()
  })
}

/** 等待中的新版已完整安装，关闭全部旧窗口后即可用于冷启动。准备失败不阻断在线游戏。 */
export async function prepareOfflineWorker(script: URL): Promise<boolean> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (!navigator.serviceWorker) return false
    const timeout = new Promise<false>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(false) }, 120_000)
    })
    return await Promise.race([timeout, checkWorker(script, controller.signal)])
  } catch { return false }
  finally { clearTimeout(timer) }
}

/** 信任页只从自己的发布路径取得版本，不接受外壳指定的资源或地址。 */
export async function preparedTrustVersion(): Promise<string | undefined> {
  const version = /^\/offline-trust\/([a-f0-9]{64})\/trust\.html$/.exec(location.pathname)?.[1]
  if (version && await prepareOfflineWorker(new URL('worker.js', location.href))) return version
}
