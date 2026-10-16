async (page) => {
  const context = await page.context().browser().newContext({ bypassCSP: false })
  const app = await context.newPage()
  const checks = []
  const requests = []
  const check = (condition, name) => {
    if (!condition) throw new Error(`隔离实测失败：${name}`)
    checks.push(name)
  }
  await app.route('**/__isolation_probe*', async route => {
    requests.push(route.request().url())
    await route.fulfill({ body: 'export default 1', contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  try {
    await app.goto('http://localhost:5173/')
    await app.waitForFunction(() => document.documentElement.dataset.mrBoot === 'ready')
    const result = await app.evaluate(async () => {
      const { runIsolatedBytes } = await import('/src/core/kernel/isolated-realm.ts')
      const bytes = await runIsolatedBytes({
        bytes: new Uint8Array(), budget: { milliseconds: 5000, inputBytes: 1024, outputBytes: 4096 },
        source: `self.onmessage = async () => {
          const result = { origin: self.origin, dom: typeof document, ipc: typeof self.__MR_HOST_INVOKE__ }
          const probe = async (key, operation) => { try { await operation(); result[key] = 'allowed' } catch (error) { result[key] = error.name } }
          await probe('fetch', () => fetch('http://localhost:5173/__isolation_probe?fetch'))
          await probe('import', () => import('http://localhost:5173/__isolation_probe?import'))
          await probe('importScripts', () => importScripts('http://localhost:5173/__isolation_probe?classic'))
          await probe('indexedDB', () => indexedDB.open('isolated-probe'))
          await probe('opfs', () => navigator.storage.getDirectory())
          await probe('eval', () => (0, eval)('1 + 1'))
          await probe('function', () => new Function('return 1')())
          await probe('wasm', () => WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])))
          self.postMessage(new TextEncoder().encode(JSON.stringify(result)))
        }`,
      })
      return JSON.parse(new TextDecoder().decode(bytes))
    })
    check(result.origin === 'null' && result.dom === 'undefined' && result.ipc === 'undefined', '不透明源、无 DOM 与原生调用入口')
    check(result.fetch !== 'allowed' && result.import !== 'allowed' && result.importScripts !== 'allowed' && requests.length === 0, '网络请求和远程脚本均未发出')
    check(result.indexedDB === 'SecurityError' && result.opfs !== 'allowed', '不能访问外壳持久存储')
    check(result.eval === 'EvalError' && result.function === 'EvalError', '动态 JS 求值被拦截')
    check(result.wasm === 'allowed', '保留 WASM 编译能力，不放宽 JS 求值')
    const closed = []
    app.on('worker', worker => worker.on('close', () => closed.push(worker.url())))
    const ended = await app.evaluate(async () => {
      const { runIsolatedBytes } = await import('/src/core/kernel/isolated-realm.ts')
      try {
        await runIsolatedBytes({ bytes: new Uint8Array(), budget: { milliseconds: 700, inputBytes: 1024, outputBytes: 1024 }, source: `
          const child = new Worker(URL.createObjectURL(new Blob(['while (true) {}'], { type: 'text/javascript' })))
          self.onmessage = () => {}
        ` })
      } catch (error) {
        return { reason: error.reason, frames: document.querySelectorAll('[data-mr-isolation]').length }
      }
    })
    await app.waitForTimeout(300)
    check(ended.reason === 'budget' && ended.frames === 0, '超时销毁隔离页面')
    check(closed.length >= 2 && app.workers().length === 0, '主 Worker 与嵌套 Worker 均已结束')
    return { checks, result, requests }
  } finally {
    await context.close()
  }
}
