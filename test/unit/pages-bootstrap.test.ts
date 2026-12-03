// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const origin = 'https://trust.example.test'
const progress = { verified: 100, total: 100, files: 1, totalFiles: 2, ready: false, phase: 'assemble' }
const complete = { ...progress, files: 2, ready: true, phase: 'ready' }
type Port = { postMessage(data: unknown): void }
type Worker = { state: string; scriptURL: string; postMessage(data: unknown, ports: Port[]): void }
type Registration = { scope: string; active: Worker; update(): Promise<void> }
type Element = { tag: string; textContent: string; hidden: boolean; max?: number; value?: number; contentWindow: object; setAttribute(): void; addEventListener(): void; remove(): void }
type Hooks = {
  role?: 'trust' | 'editor'
  getVersion?: () => Promise<Registration | undefined>
  registerVersion?: () => Promise<Registration>
  getLauncher?: () => Promise<Registration | undefined>
  registerLauncher?: () => Promise<Registration>
  workerReplies?: boolean
  trustReplies?: boolean
  launcherReplies?: boolean
  onLauncherUpdate?: () => void
}
const cleanup: Array<() => void> = []
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0) })
afterEach(async () => {
  for (const cancel of cleanup.splice(0)) cancel()
  await vi.advanceTimersByTimeAsync(0)
  vi.clearAllTimers()
  vi.useRealTimers()
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function harness(updates?: unknown[], hooks: Hooks = {}) {
  const role = hooks.role ?? 'trust'
  const currentOrigin = role === 'trust' ? origin : 'https://app.example.test'
  const scope = currentOrigin + (role === 'trust' ? '/offline-trust/' : '/offline-app/') + 'a'.repeat(64) + '/'
  const nodes: Element[] = [], frames: Element[] = [], messages: any[] = [], calls: string[] = [], navigations: string[] = [], launcherPorts: Port[] = [], versionPorts: Port[] = []
  const receivers = new Set<(event: { origin: string; source: object; data: unknown }) => void>()
  const emitTrust = (type: string, progress?: unknown) => {
    for (const receive of receivers) receive({ origin, source: frames.at(-1)!.contentWindow, data: { type, version: 'b'.repeat(64), ...(progress === undefined ? {} : { progress }) } })
  }
  const document = {
    documentElement: { dataset: {} as Record<string,string> },
    createElement: (tag: string): Element => ({ tag, textContent: '', hidden: false, contentWindow: {}, setAttribute() {}, addEventListener() {}, remove() {} }),
    body: {
      append: (...added: Element[]) => nodes.push(...added),
      appendChild: (frame: Element) => {
        nodes.push(frame); frames.push(frame)
        if (hooks.trustReplies !== false) queueMicrotask(() => emitTrust('weftale-pages-ready'))
      },
    },
  }
  let finish!: () => void, count = 0
  const done = new Promise<void>(resolve => { finish = resolve })
  const parent = { postMessage(data: any) {
    messages.push(data)
    if (data.type === 'weftale-pages-ready' || data.type === 'weftale-pages-unavailable') finish()
  } }
  const channels: Channel[] = []
  class Channel {
    constructor() { channels.push(this) }
    port1 = { onmessage: null as null | ((event: {data: unknown}) => void), close: () => { this.closed = true } }
    port2 = { postMessage: (data: unknown) => { if (!this.closed) this.port1.onmessage?.({data}) } }
    closed = false
  }
  const active: Worker = { state: 'activated', scriptURL: scope + 'worker.js', postMessage(_data, ports) {
    calls.push('message-version'); versionPorts.push(ports[0]!)
    const value = updates?.[count++]
    if (hooks.workerReplies !== false) ports[0]!.postMessage(value)
  } }
  const registration: Registration = { scope, active, update: async () => {} }
  const launcher: Registration = {
    scope: currentOrigin + '/',
    active: { state: 'activated', scriptURL: currentOrigin + '/launcher-worker.js', postMessage(_data, ports) {
      calls.push('message-launcher'); launcherPorts.push(ports[0]!)
      if (hooks.launcherReplies !== false) ports[0]!.postMessage(true)
    } },
    update: async () => { calls.push('update-launcher'); hooks.onLauncherUpdate?.() },
  }
  const window = {
    parent,
    addEventListener: (_name: string, receive: (event: any) => void) => receivers.add(receive),
    removeEventListener: (_name: string, receive: (event: any) => void) => receivers.delete(receive),
  }
  const context = {
    document, window,
    location: { origin: currentOrigin, href: scope + 'bootstrap.html', replace: (url: string) => { navigations.push(url); finish() }, reload() {} },
    release: { origin: currentOrigin, scope: scope.slice(currentOrigin.length), version: 'a'.repeat(64), role, shellOrigin: 'https://app.example.test', trustOrigin: origin, trustVersion: 'b'.repeat(64), entry: 'editor.html' },
    navigator: { serviceWorker: {
      getRegistration: (requested: string) => {
        if (requested === scope) {
          calls.push('get-version')
          return hooks.getVersion?.() ?? (updates ? Promise.resolve(registration) : new Promise<Registration | undefined>(() => {}))
        }
        calls.push('get-launcher')
        return hooks.getLauncher?.() ?? Promise.resolve(launcher)
      },
      register: (_script: string, options: {scope: string}) => {
        if (options.scope === scope) { calls.push('register-version'); return hooks.registerVersion?.() ?? Promise.resolve(registration) }
        calls.push('register-launcher'); return hooks.registerLauncher?.() ?? Promise.resolve(launcher)
      },
    } },
    isSecureContext: true, MessageChannel: Channel, AbortController, URL, Date, setTimeout, clearTimeout, setInterval, clearInterval,
  }
  const api = runInNewContext(readFileSync(new URL('../../build/pages-bootstrap.js',import.meta.url),'utf8') + '\n;({ validProgress, showProgress, cancel: () => lifetime.abort() })', context) as { validProgress(value: unknown): boolean; showProgress(side: string, value: unknown): void; cancel(): void }
  cleanup.push(api.cancel)
  return { ...api, nodes, messages, document, done, count: () => count, calls, navigations, registration, launcher, launcherPorts, channels, versionPorts, emitTrust }
}
describe('准备页进度与故障提示',()=>{
  it('字节齐全但文件未就绪时明确表示组装阶段，不显示准备完成',()=>{
    const h=harness()
    expect(h.validProgress(progress)).toBe(true)
    h.showProgress('trust',progress)
    expect(h.nodes.find((e:Element)=>e.tag==='progress')?.value).toBe(100)
    expect(h.nodes[0]!.textContent).toContain('文件 1 / 2')
    expect(h.nodes[0]!.textContent).toContain('校验并组装完整文件')
    expect(h.nodes[0]!.textContent).not.toContain('准备完成')
    expect(h.document.documentElement.dataset.pagesState).toBe('preparing')
  })
  it('存储配额失败显示阶段和相对资源，立即提供重试而不宣称就绪',async()=>{
    const h=harness([{...progress,failed:true,error:{stage:'store',kind:'quota',resource:'assets/font.otf'}}])
    await h.done
    expect(h.count()).toBe(1)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    const text=h.nodes.map((e:Element)=>e.textContent).join('\n')
    expect(text).toContain('浏览器报告存储空间不足')
    expect(text).toContain('写入版本缓存')
    expect(text).toContain('assets/font.otf')
    expect(text).toContain('检查此站点的存储权限')
    expect(text).toContain('重新准备')
    expect(h.messages.map(x=>x.type)).toEqual(['weftale-pages-progress','weftale-pages-unavailable'])
  })
  it('只有所有字节和文件都完成的进度才中继就绪',async()=>{
    const h=harness([{...progress,files:2,ready:true,phase:'ready'}])
    await h.done
    expect(h.document.documentElement.dataset.pagesState).toBe('ready')
    expect(h.messages.map(x=>x.type)).toEqual(['weftale-pages-progress','weftale-pages-ready'])
    expect(h.channels).toHaveLength(1)
    expect(h.channels.every(channel => channel.closed)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(h.validProgress({...progress,ready:true})).toBe(false)
    expect(h.validProgress({...progress,files:2,ready:true,failed:true})).toBe(false)
  })
  it('拒绝不受控阶段、错误类别、绝对地址和越界资源，保留旧版进度兼容',()=>{
    const h=harness(),error={stage:'store',kind:'quota',resource:'assets/font.otf'}
    expect(h.validProgress({...progress,failed:true,error})).toBe(true)
    expect(h.validProgress({...progress,phase:undefined})).toBe(true)
    for(const resource of ['https://private.example/a','../secret','/absolute','a\\\\b','a\nfile','a'.repeat(241)]){
      expect(h.validProgress({...progress,failed:true,error:{...error,resource}})).toBe(false)
    }
    expect(h.validProgress({...progress,failed:true,error:{...error,kind:'arbitrary'}})).toBe(false)
    expect(h.validProgress({...progress,failed:true,error:{...error,stage:'ready'}})).toBe(false)
    expect(h.validProgress({...progress,phase:'__proto__'})).toBe(false)
    expect(h.validProgress({...progress,failed:false,error})).toBe(false)
  })
})

describe('准备 API 与首页登记的共享期限', () => {
  it('版本查询悬挂时在既有120秒预算内结束，迟到结果不再注册', async () => {
    const lookup = deferred<Registration | undefined>()
    const h = harness([complete], { getVersion: () => lookup.promise })
    await vi.advanceTimersByTimeAsync(120_001)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    lookup.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual(['get-version'])
    expect(h.messages.some(message => message.type === 'weftale-pages-ready')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('版本查询与注册共用120秒，迟到注册不启动准备请求', async () => {
    const lookup = deferred<Registration | undefined>(), registration = deferred<Registration>()
    const h = harness([complete], { getVersion: () => lookup.promise, registerVersion: () => registration.promise })
    await vi.advanceTimersByTimeAsync(90_000)
    lookup.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual(['get-version', 'register-version'])
    await vi.advanceTimersByTimeAsync(30_001)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    registration.resolve(h.registration)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual(['get-version', 'register-version'])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('时钟已到截止点而timer尚未回调时，查询成功也不能再发注册请求', async () => {
    const lookup = deferred<Registration | undefined>()
    const h = harness([complete], { getVersion: () => lookup.promise })
    vi.setSystemTime(120_000)
    lookup.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    expect(h.calls).toEqual(['get-version'])
  })
  it.each(['query', 'register'] as const)('首页%s悬挂只耗用8秒，已准备应用继续导航且迟到结果无副作用', async kind => {
    const pending = deferred<Registration | undefined>()
    const h = harness([complete], {
      role: 'editor',
      getLauncher: () => kind === 'query' ? pending.promise : Promise.resolve(undefined),
      registerLauncher: () => pending.promise as Promise<Registration>,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('preparing')
    await vi.advanceTimersByTimeAsync(8_000)
    expect(h.document.documentElement.dataset.pagesState).toBe('ready')
    expect(h.navigations).toHaveLength(1)
    const calls = [...h.calls]
    pending.resolve(kind === 'query' ? undefined : h.launcher)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual(calls)
    expect(h.navigations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('首页查询、注册和应答共用8秒，消息等待只占剩余窗口', async () => {
    const lookup = deferred<Registration | undefined>(), registration = deferred<Registration>()
    const h = harness([complete], {
      role: 'editor', getLauncher: () => lookup.promise, registerLauncher: () => registration.promise, launcherReplies: false,
    })
    await vi.advanceTimersByTimeAsync(6_000)
    lookup.resolve(undefined)
    await vi.advanceTimersByTimeAsync(1_500)
    registration.resolve(h.launcher)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toContain('message-launcher')
    await vi.advanceTimersByTimeAsync(500)
    expect(h.navigations).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(h.channels).toHaveLength(2)
    expect(h.channels.every(channel => channel.closed)).toBe(true)
    h.launcherPorts[0]!.postMessage(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.navigations).toHaveLength(1)
  })
  it('首页查询在截止点迟到时不再更新或发消息', async () => {
    const lookup = deferred<Registration | undefined>()
    const h = harness([complete], { role: 'editor', getLauncher: () => lookup.promise })
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(8_000)
    lookup.resolve(h.launcher)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).not.toContain('update-launcher')
    expect(h.calls).not.toContain('message-launcher')
    expect(h.navigations).toHaveLength(1)
  })
  it('取消首页查询后清理等待，迟到结果不得导航或发新请求', async () => {
    const lookup = deferred<Registration | undefined>()
    const h = harness([complete], { role: 'editor', getLauncher: () => lookup.promise })
    await vi.advanceTimersByTimeAsync(0)
    h.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    const calls = [...h.calls]
    lookup.resolve(h.launcher)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toEqual(calls)
    expect(h.navigations).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('API恢复之后发生取消，也不能继续消息发送或导航', async () => {
    let h!: ReturnType<typeof harness>
    h = harness([complete], { role: 'editor', onLauncherUpdate: () => h.cancel() })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toContain('update-launcher')
    expect(h.calls).not.toContain('message-launcher')
    expect(h.navigations).toEqual([])
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
  })
  it('取消准备批次时同时关闭应答等待，不留下115秒计时器', async () => {
    const h = harness([complete], { workerReplies: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.calls).toContain('message-version')
    expect(h.channels).toHaveLength(1)
    expect(h.channels[0]!.closed).toBe(false)
    h.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    expect(h.channels[0]!.closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('准备批次与信任消息的迟到期限', () => {
  it.each([120_000, 30 * 60_000])('批次消息在%i毫秒截止点先于timer交付，也不能续期或就绪', async deadline => {
    const h = harness([complete], { workerReplies: false })
    await vi.advanceTimersByTimeAsync(0)
    if (deadline > 120_000) {
      // 每分钟确有进展；末次只碰总期限，未碰120秒无进展期限。
      for (let minute = 1; minute < 30; minute++) {
        vi.setSystemTime(minute * 60_000)
        h.versionPorts.at(-1)!.postMessage({ ...progress, verified: minute, files: 0, phase: 'download' })
        await vi.advanceTimersByTimeAsync(0)
      }
    }
    vi.setSystemTime(deadline)
    h.versionPorts.at(-1)!.postMessage(complete)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    expect(h.messages.some(message => message.type === 'weftale-pages-ready')).toBe(false)
    expect(h.channels.every(channel => channel.closed)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each([120_000, 30 * 60_000])('匹配来源和版本的信任消息在%i毫秒截止点交付，也不得触发主页导航', async deadline => {
    const h = harness([complete], { role: 'editor', trustReplies: false })
    await vi.advanceTimersByTimeAsync(0)
    if (deadline > 120_000) {
      for (let minute = 1; minute < 30; minute++) {
        vi.setSystemTime(minute * 60_000)
        h.emitTrust('weftale-pages-progress', { ...progress, verified: minute, files: 0, phase: 'download' })
        await vi.advanceTimersByTimeAsync(0)
      }
    }
    vi.setSystemTime(deadline)
    h.emitTrust('weftale-pages-ready')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    expect(h.navigations).toEqual([])
    expect(h.calls).not.toContain('get-launcher')
    expect(vi.getTimerCount()).toBe(0)
  })
})
