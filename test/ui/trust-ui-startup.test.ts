// 信任页字体自检与启动时序：字体未就绪不能写入，也不能阻塞独立通道的建立。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectTrustFrame } from '../../src/host/shared/trust-frame'
import { startTrustUi, type TrustUi } from '../../src/trust/ui/app'
import type { PendingDecision, TrustManager } from '../../src/trust/page'

const active: TrustUi[] = []
afterEach(() => {
  for (const ui of active.splice(0)) while (ui.back()) {}
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.replaceChildren()
})

function decision(): PendingDecision & { approve: ReturnType<typeof vi.fn>; decline: ReturnType<typeof vi.fn> } {
  return {
    request: {
      codes: ['GUARD_PUBLISHER_UNLISTED'],
      unit: { id: 'demo.fonts', version: '1.0.0', name: '字体自检示例', kind: 'plugin', signed: true },
      request: { publisher: { name: 'Example', normalized: 'Example', ascii: true, fingerprint: `sha256:${'a'.repeat(64)}`, listed: false } },
      capabilities: [], archiveHash: `sha256:${'b'.repeat(64)}`, fileTable: {}, publisherSkeleton: 'Example',
    },
    approve: vi.fn(async () => {}), decline: vi.fn(),
  }
}

function uiOnLoadedPage() {
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const ui = startTrustUi(document.body)
  active.push(ui)
  return ui
}

const approval = () => document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!

describe('信任页字体启动', () => {
  it('真实 iframe 到 load 后才请求字体；字体未返回仍可握手与处理非交互请求', async () => {
    const moduleUrl = (path: string) => JSON.stringify(new URL(path, location.origin).href)
    const html = `<body><script type="module">
      import { startTrustUi } from ${moduleUrl('/src/trust/ui/app.ts')};
      import { serveTrustPage } from ${moduleUrl('/src/trust/page.ts')};
      import { emptyStore } from ${moduleUrl('/src/trust/logic.ts')};
      const states = [];
      document.fonts.load = () => {
        states.push(document.readyState);
        document.body.dataset.fontStates = JSON.stringify(states);
        return new Promise(() => {});
      };
      document.body.dataset.entryState = document.readyState;
      const ui = startTrustUi(document.body);
      document.body.dataset.initialLoads = String(states.length);
      serveTrustPage({ shellOrigin: ${JSON.stringify(location.origin)},
        storage: { load: async () => emptyStore(), save: async () => true },
        onDecision: pending => ui.decision(pending), onTheme: theme => ui.theme(theme) });
    </script></body>`
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    let frame: Awaited<ReturnType<typeof connectTrustFrame>> | undefined
    try {
      frame = await connectTrustFrame(url, location.origin, 5000)
      const child = frame.element.contentDocument!
      expect(child.body.dataset.entryState).not.toBe('complete')
      expect(child.body.dataset.initialLoads).toBe('0')
      expect(JSON.parse(child.body.dataset.fontStates!)).toEqual(['complete', 'complete', 'complete', 'complete'])
      await frame.ui.setTheme('dark')
      expect(child.documentElement.classList.contains('theme-dark')).toBe(true)
    } finally {
      frame?.dispose()
      URL.revokeObjectURL(url)
    }
  })

  it('已经 complete 的文档立即请求字体，全部字体就绪且检查通过后才允许批准', async () => {
    vi.useFakeTimers()
    const finish: Array<() => void> = []
    const load = vi.spyOn(document.fonts, 'load').mockImplementation(() => new Promise<FontFace[]>(resolve => finish.push(() => resolve([]))))
    const check = vi.spyOn(document.fonts, 'check').mockReturnValue(true)
    const ui = uiOnLoadedPage()
    expect(load).toHaveBeenCalledTimes(4)
    const pending = decision()
    ui.decision(pending)
    await vi.advanceTimersByTimeAsync(2100)
    approval().click()
    expect(approval().disabled).toBe(true)
    expect(pending.approve).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('正在加载内置字体')
    for (const resolve of finish.slice(0, -1)) resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(approval().disabled).toBe(true)
    expect(check).not.toHaveBeenCalled()
    finish.at(-1)!()
    await vi.advanceTimersByTimeAsync(0)
    expect(check).toHaveBeenCalledTimes(4)
    expect(approval().disabled).toBe(false)
    approval().click()
    expect(pending.approve).toHaveBeenCalledTimes(1)
  })

  it.each(['load-failed', 'check-failed'] as const)('%s 时批准与撤销都保持锁定，拒绝和关闭仍可用', async failure => {
    vi.useFakeTimers()
    vi.spyOn(document.fonts, 'load').mockImplementation(() => failure === 'load-failed' ? Promise.reject(new Error('字体不可用')) : Promise.resolve([]))
    vi.spyOn(document.fonts, 'check').mockReturnValue(false)
    const ui = uiOnLoadedPage()
    const pending = decision()
    ui.decision(pending)
    await vi.advanceTimersByTimeAsync(2100)
    approval().click()
    expect(approval().disabled).toBe(true)
    expect(document.body.textContent).toContain('内置字体加载失败')
    expect(pending.approve).not.toHaveBeenCalled()
    expect(ui.back()).toBe(true)
    expect(pending.decline).toHaveBeenCalledTimes(1)

    const revoke = vi.fn(async () => {})
    const manager: TrustManager = { publishers: async () => [{ name: 'Example', skeleton: 'Example', fingerprint: `sha256:${'a'.repeat(64)}`, recordedAt: 0 }], revoke }
    const closed = ui.manage(manager)
    await vi.advanceTimersByTimeAsync(0)
    const clear = [...document.querySelectorAll('button')].find(button => button.textContent === '清除信任记录')!
    clear.click()
    expect(document.body.textContent).toContain('内置字体加载失败')
    expect([...document.querySelectorAll('button')].some(button => button.textContent === '确认清除记录')).toBe(false)
    expect(revoke).not.toHaveBeenCalled()
    expect(ui.back()).toBe(true)
    await closed
  })

  it('字体仍在等待时不能开始撤销，关闭管理页不必等待字体', async () => {
    vi.spyOn(document.fonts, 'load').mockImplementation(() => new Promise<FontFace[]>(() => {}))
    vi.spyOn(document.fonts, 'check').mockReturnValue(false)
    const ui = uiOnLoadedPage()
    const revoke = vi.fn(async () => {})
    const closed = ui.manage({ publishers: async () => [{ name: 'Example', skeleton: 'Example', fingerprint: `sha256:${'a'.repeat(64)}`, recordedAt: 0 }], revoke })
    await expect.poll(() => document.querySelector('.pub-list')).not.toBeNull()
    const clear = [...document.querySelectorAll('button')].find(button => button.textContent === '清除信任记录')!
    clear.click()
    expect(document.body.textContent).toContain('正在加载内置字体')
    expect([...document.querySelectorAll('button')].some(button => button.textContent === '确认清除记录')).toBe(false)
    expect(revoke).not.toHaveBeenCalled()
    expect(ui.back()).toBe(true)
    await closed
  })
})
