// 信任页裁决对话框与撤销入口（设计文稿 §16.4–§16.12、TF5；agy 设计稿 03）：只在浏览器里跑。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decisionDialog, type VisibilityGuard } from '../../src/trust/ui/dialog'
import { manageDialog } from '../../src/trust/ui/manage'
import { startTrustUi } from '../../src/trust/ui/app'
import type { PendingDecision, TrustManager } from '../../src/trust/page'
import type { DecisionRequest } from '../../src/shared/trust-types'
import type { TaggedHash } from '../../src/shared/hash'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const FP_NEW = `sha256:${'ab12'.repeat(16)}` as TaggedHash
const FP_OLD = `sha256:${'cd34'.repeat(16)}` as TaggedHash

const okGuard = (ok = true): VisibilityGuard => ({ ok: () => ok, reason: () => '自检未通过', subscribe: () => () => {} })

function pending(over: Partial<DecisionRequest> = {}, previous?: PendingDecision['previousApproval']) {
  const request: DecisionRequest = {
    codes: ['GUARD_PUBLISHER_UNLISTED'],
    unit: { id: 'demo.unit', version: '1.0.0', name: '演示单元', kind: 'plugin', signed: true },
    request: { publisher: { name: 'Demo', normalized: 'Demo', ascii: true, fingerprint: FP_NEW, listed: false } },
    capabilities: [],
    archiveHash: `sha256:${'e'.repeat(64)}` as TaggedHash,
    fileTable: {},
    publisherSkeleton: 'Dernp',
    ...over,
  }
  const p = { request, approve: vi.fn(async () => {}), decline: vi.fn(), ...(previous ? { previousApproval: previous } : {}) }
  return p as typeof p & PendingDecision
}

function mount(p: PendingDecision, guard = okGuard()) {
  const done = vi.fn()
  const handle = decisionDialog(p, guard, done)
  document.body.append(handle.element)
  handle.focus()
  const buttons = () => [...handle.element.querySelectorAll<HTMLButtonElement>('.sui-foot button')]
  return { handle, done, reject: () => buttons()[0]!, approve: () => buttons()[1]! }
}

describe('首次信任（TOFU）', () => {
  it('同意按钮锁定 1.5 秒；默认焦点在「拒绝」；Esc 等于拒绝', () => {
    vi.useFakeTimers()
    const p = pending()
    const d = mount(p)
    expect(document.activeElement).toBe(d.reject())
    expect(d.approve().disabled).toBe(true)
    vi.advanceTimersByTime(1600)
    expect(d.approve().disabled).toBe(false)
    d.handle.element.querySelector('.sui-frame')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(p.decline).toHaveBeenCalledTimes(1)
    expect(p.approve).not.toHaveBeenCalled()
  })
  it('解锁后点击才会写入；完整 64 位指纹与首尾锚点', async () => {
    vi.useFakeTimers()
    const p = pending()
    const d = mount(p)
    d.approve().click()
    expect(p.approve).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1600)
    d.approve().click()
    expect(p.approve).toHaveBeenCalledTimes(1)
    const grid = d.handle.element.querySelector('.fp-grid')!
    expect([...grid.querySelectorAll('.fp-q')].map((q) => q.textContent).join('')).toBe('AB12'.repeat(16))
    expect(grid.querySelectorAll('.fp-anchor').length).toBe(2)
  })
  it('可见性自检不通过时同意按钮一直锁定，并说明原因', () => {
    vi.useFakeTimers()
    const p = pending()
    const d = mount(p, okGuard(false))
    vi.advanceTimersByTime(5000)
    expect(d.approve().disabled).toBe(true)
    expect(d.handle.element.textContent).toContain('自检未通过')
  })
  it('倒计时结束后连续刷新不替换按钮文字节点，点击只批准一次且守卫仍生效', () => {
    vi.useFakeTimers()
    let visible = true
    const listeners = new Set<() => void>()
    const guard: VisibilityGuard = {
      ok: () => visible,
      reason: () => '窗口暂时不可见',
      subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    }
    const setVisible = (next: boolean) => { visible = next; for (const l of listeners) l() }

    const p = pending({ codes: ['GUARD_UNSIGNED_UNAPPROVED'] })
    const d = mount(p, guard)
    const approve = d.approve()

    // 倒计时未结束时按钮锁定、点击无效
    vi.advanceTimersByTime(1000)
    expect(approve.disabled).toBe(true)
    approve.click()
    expect(p.approve).not.toHaveBeenCalled()

    // 倒计时结束后连续多个 100ms 刷新周期仍保留同一文字节点（避免按下到抬起跨过刷新周期时丢失 click）
    vi.advanceTimersByTime(1200)
    expect(approve.disabled).toBe(false)
    const textNode = approve.firstChild
    expect(textNode).not.toBeNull()
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(100)
      expect(approve.firstChild).toBe(textNode)
    }

    // 不可见守卫触发后立即重锁且拒绝批准；恢复可见后再次保持文字节点稳定
    setVisible(false)
    expect(approve.disabled).toBe(true)
    expect(d.handle.element.textContent).toContain('窗口暂时不可见')
    approve.click()
    expect(p.approve).not.toHaveBeenCalled()
    setVisible(true)
    expect(approve.disabled).toBe(false)
    const resumedTextNode = approve.firstChild
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(100)
      expect(approve.firstChild).toBe(resumedTextNode)
    }

    // 实际点击只批准一次，重复点击不再触发
    approve.click()
    approve.click()
    expect(p.approve).toHaveBeenCalledTimes(1)
    expect(approve.disabled).toBe(true)
  })
  it('能力分级：T2 置顶并标出需要同意，宿主不提供的可选能力标为降级', () => {
    const p = pending({
      codes: ['GUARD_PUBLISHER_UNLISTED', 'GUARD_CONSENT_REQUIRED'],
      capabilities: [
        { name: 'caps:base', optional: false, sensitivity: 'T1', available: true },
        { name: 'caps:optional-x', optional: true, available: false },
        { name: 'caps:fs-read', optional: false, sensitivity: 'T2', available: true },
      ],
      request: { publisher: { name: 'Demo', normalized: 'Demo', ascii: true, fingerprint: FP_NEW, listed: false }, consent: { caps: ['caps:fs-read'], trustedTargets: ['sample:resolve-value'] } },
    })
    const d = mount(p)
    const items = [...d.handle.element.querySelectorAll('.cap-list li')].map((li) => li.textContent)
    expect(items[0]).toContain('caps:fs-read')
    expect(items[0]).toContain('需要你同意')
    expect(items[2]).toContain('当前平台不提供，已降级')
    expect(d.handle.element.querySelector('.target-list')!.textContent).toContain('sample:resolve-value')
  })
  it('非 ASCII 发布者名同时显示码位', () => {
    const d = mount(pending({ request: { publisher: { name: '魔法工坊', normalized: '魔法工坊', ascii: false, fingerprint: FP_NEW, listed: false } } }))
    expect(d.handle.element.textContent).toContain('\\u9B54\\u6CD5\\u5DE5\\u574A')
  })
})

describe('同名异钥', () => {
  it('并列显示新旧指纹；覆盖须再确认一次', () => {
    vi.useFakeTimers()
    const p = pending({
      codes: ['GUARD_PUBLISHER_KEY_CONFLICT'],
      request: { publisher: { name: 'Demo', normalized: 'Demo', ascii: true, fingerprint: FP_NEW, listed: true }, conflict: { fingerprint: FP_OLD, recordedAt: 1, listed: false } },
    })
    const d = mount(p)
    const grids = d.handle.element.querySelectorAll('.cmp-col .fp-grid')
    expect(grids.length).toBe(2)
    expect(d.handle.element.textContent).toContain('旧记录可能是此前的仿冒抢占')
    vi.advanceTimersByTime(1600)
    d.approve().click()
    expect(p.approve).not.toHaveBeenCalled()
    expect(d.reject().textContent).toBe('返回')
    vi.advanceTimersByTime(1600)
    d.approve().click()
    expect(p.approve).toHaveBeenCalledTimes(1)
  })
})

describe('未签名单元重新批准', () => {
  it('锁定 2 秒；列出新旧归档哈希与逐文件变化，可执行文件置顶；写入方查不到写「未知」', () => {
    vi.useFakeTimers()
    const h = (c: string) => `sha256:${c.repeat(64)}` as TaggedHash
    const p = pending({
      codes: ['GUARD_UNSIGNED_UNAPPROVED'],
      unit: { id: 'demo.text', version: '1.0.1', name: '文本包', kind: 'datapack', signed: false },
      request: { publisher: { name: 'Demo', normalized: 'Demo', ascii: true, listed: false }, approval: { previousArchiveHash: h('1'), archiveHash: h('2') } },
      archiveHash: h('2'),
      fileTable: { 'data/a.json': { sha256: h('3'), size: 2000 }, 'code/hook.js': { sha256: h('4'), size: 100 } },
    }, { archiveHash: h('1'), approvedAt: 0, files: { 'data/a.json': { sha256: h('5'), size: 800 } } })
    const d = mount(p)
    vi.advanceTimersByTime(1600)
    expect(d.approve().disabled).toBe(true)
    vi.advanceTimersByTime(500)
    expect(d.approve().disabled).toBe(false)
    const rows = [...d.handle.element.querySelectorAll('.diff-list li')]
    expect(rows[0]!.classList.contains('exec')).toBe(true)
    expect(rows[0]!.textContent).toContain('code/hook.js')
    expect(rows[1]!.textContent).toContain('+1 KB')
    expect(d.handle.element.textContent).toContain('检出可执行文件变更（1 个）')
    expect(d.handle.element.textContent).toContain('写入方：未知')
    expect(d.handle.element.textContent).toContain('1'.repeat(64))
    expect(d.handle.element.textContent).toContain('未签名，名称未经核验')
  })
})

describe('撤销入口（TF5）', () => {
  it('清除记录须二次确认且绑定可见守卫 1 秒倒计时，确认文案写明已装载单元继续运行（M-6）', async () => {
    vi.useFakeTimers()
    let guardOk = true
    const guardListeners = new Set<() => void>()
    const guard: VisibilityGuard = {
      ok: () => guardOk,
      reason: () => '信任页被遮挡',
      subscribe: (l) => { guardListeners.add(l); return () => void guardListeners.delete(l) },
    }
    const revoke = vi.fn(async () => {})
    const manager: TrustManager = {
      publishers: async () => [{ name: 'Demo', skeleton: 'Dernp', fingerprint: FP_NEW, recordedAt: 0 }],
      revoke,
    }
    const done = vi.fn()
    const handle = manageDialog(manager, guard, done)
    document.body.append(handle.element)
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.element.querySelector('.pub-list')).not.toBeNull()
    const buttonByPrefix = (prefix: string) => [...handle.element.querySelectorAll('button')].find((b) => b.textContent?.startsWith(prefix))!
    buttonByPrefix('清除信任记录').click()
    expect(handle.element.textContent).toContain('已装载的单元继续运行')
    const confirmBtn = buttonByPrefix('确认清除记录')
    expect(confirmBtn.disabled).toBe(true)
    confirmBtn.click()
    expect(revoke).not.toHaveBeenCalled()

    // 倒计时过半时守卫失效：立即重锁并重置倒计时
    vi.advanceTimersByTime(600)
    guardOk = false
    for (const l of guardListeners) l()
    expect(confirmBtn.disabled).toBe(true)
    expect(handle.element.textContent).toContain('信任页被遮挡')

    // 恢复可见后须重新满 1 秒才解锁
    guardOk = true
    for (const l of guardListeners) l()
    vi.advanceTimersByTime(600)
    expect(confirmBtn.disabled).toBe(true)
    vi.advanceTimersByTime(500)
    expect(confirmBtn.disabled).toBe(false)
    confirmBtn.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(revoke).toHaveBeenCalledWith('Demo')
    handle.dispose()
  })
})

describe('跨源 SUI 透明度／遮挡检测（M-6）与排队刷新快照（M-7）', () => {
  it('透明度异常或 IntersectionObserver v2 报告遮挡时锁定批准按钮并提示原因', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.spyOn(document.fonts, 'load').mockResolvedValue([])
    vi.spyOn(document.fonts, 'check').mockReturnValue(true)

    let ioCallback: ((entries: Array<{ isVisible: boolean }>) => void) | undefined
    class FakeIO {
      constructor(cb: (entries: Array<{ isVisible: boolean }>) => void) { ioCallback = cb }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeIO)

    try {
      const ui = startTrustUi(document.body)
      const p = pending()
      ui.decision(p)
      await vi.advanceTimersByTimeAsync(1600)
      const approve = document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!
      expect(approve.disabled).toBe(false)

      // 1. 触发 IOv2 遮挡 -> 立即锁定
      ioCallback!([{ isVisible: false }])
      expect(approve.disabled).toBe(true)
      expect(document.body.textContent).toContain('遮挡')

      // 2. 解除遮挡但把根节点透明度降至 0.5 -> 仍锁定
      ioCallback!([{ isVisible: true }])
      expect(approve.disabled).toBe(false)
      document.documentElement.style.opacity = '0.5'
      window.dispatchEvent(new Event('resize'))
      expect(approve.disabled).toBe(true)
      expect(document.body.textContent).toContain('透明度异常')

      document.documentElement.style.opacity = ''
      window.dispatchEvent(new Event('resize'))
      expect(approve.disabled).toBe(false)
      ui.back()
    } finally {
      document.documentElement.style.opacity = ''
      vi.unstubAllGlobals()
    }
  })

  it('startTrustUi 弹出排队裁决前调用 refreshSnapshot 更新待展示数据', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.spyOn(document.fonts, 'load').mockResolvedValue([])
    vi.spyOn(document.fonts, 'check').mockReturnValue(true)

    const ui = startTrustUi(document.body)
    const first = pending()
    const second = pending({ codes: ['GUARD_UNSIGNED_UNAPPROVED'] })
    const refreshSpy = vi.fn(async () => {
      second.previousApproval = { archiveHash: FP_OLD, approvedAt: 1, files: {} }
    })
    second.refreshSnapshot = refreshSpy

    ui.decision(first)
    ui.decision(second)
    expect(refreshSpy).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1600)
    document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!.click()
    await vi.advanceTimersByTimeAsync(0)

    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('未签名单元内容已变化，需要重新批准')
    ui.back()
  })
})

describe('外壳转来的返回键（Android 物理返回键，附录 D Q95）', () => {
  it('裁决页等于拒绝、永不批准；拒绝之后再转来不再动作', () => {
    vi.useFakeTimers()
    const p = pending()
    const d = mount(p)
    vi.advanceTimersByTime(1600)
    expect(d.approve().disabled).toBe(false)
    d.handle.back()
    d.handle.back()
    expect(p.decline).toHaveBeenCalledTimes(1)
    expect(p.approve).not.toHaveBeenCalled()
  })
  it('撤销入口等于关闭', () => {
    const done = vi.fn()
    const handle = manageDialog({ publishers: async () => [], revoke: vi.fn(async () => {}) }, okGuard(), done)
    handle.back()
    expect(done).toHaveBeenCalledTimes(1)
  })
  it('交给当前显示的那一页；没有显示中的页时不接手', () => {
    const ui = startTrustUi(document.body)
    expect(ui.back()).toBe(false)
    const p = pending()
    ui.decision(p)
    expect(ui.back()).toBe(true)
    expect(p.decline).toHaveBeenCalledTimes(1)
    expect(ui.back()).toBe(false)
  })
})

describe('运行期按需提权展示（Hybrid Option 2）', () => {
  it('展示动作节点详情（服务#方法与写模式）及运行期确认文案', () => {
    const p = pending({
      codes: ['GUARD_CONSENT_REQUIRED'],
      request: {
        publisher: { name: 'Demo', normalized: 'Demo', ascii: true, fingerprint: FP_NEW, listed: false },
        consent: {
          caps: [],
          trustedTargets: ['save:slots'],
          runtime: true,
          actions: [{ node: 'service.invoke.write:save:slots#save', kind: 'service.invoke.write', target: 'save:slots', method: 'save', mode: 'write' }],
        },
      },
    })
    const d = mount(p)
    expect(d.handle.element.textContent).toContain('运行期提权确认')
    expect(d.handle.element.textContent).toContain('save:slots#save')
    expect(d.handle.element.textContent).toContain('write')
    expect(d.approve().textContent).toContain('允许并记住该操作')
    expect(d.reject().textContent).toContain('拒绝本次调用')
  })
})

describe('写入失败时释放对话框与调度队列', () => {
  function loadedUi() {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.spyOn(document.fonts, 'load').mockResolvedValue([])
    vi.spyOn(document.fonts, 'check').mockReturnValue(true)
    return startTrustUi(document.body)
  }

  it('approve 写入拒绝后立即关闭当前对话框，不卡死后续裁决与撤销入口', async () => {
    vi.useFakeTimers()
    const ui = loadedUi()
    const first = pending()
    first.approve.mockRejectedValueOnce(new Error('模拟写盘失败'))
    const second = pending()

    ui.decision(first)
    await vi.advanceTimersByTimeAsync(1600)
    document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!.click()
    await vi.advanceTimersByTimeAsync(0)

    expect(first.approve).toHaveBeenCalledTimes(1)
    expect(ui.back()).toBe(false)
    expect(document.querySelector('.sui-mask')).toBeNull()

    ui.decision(second)
    await vi.advanceTimersByTimeAsync(1600)
    document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.approve).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.sui-mask')).toBeNull()
  })

  it('队列中已有后续请求时，前一条写入失败会自动推进到下一条', async () => {
    vi.useFakeTimers()
    const ui = loadedUi()
    const first = pending()
    first.approve.mockRejectedValueOnce(new Error('模拟超时'))
    const second = pending()

    ui.decision(first)
    ui.decision(second)
    expect(document.documentElement.dataset.advTrustPending).toBe('2')

    await vi.advanceTimersByTimeAsync(1600)
    document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!.click()
    await vi.advanceTimersByTimeAsync(0)

    expect(document.documentElement.dataset.advTrustPending).toBe('1')
    await vi.advanceTimersByTimeAsync(1600)
    document.querySelector<HTMLButtonElement>('.sui-foot button.primary')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.approve).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.advTrustPending).toBe('0')
  })

  it('单挂 decisionDialog 在写入失败后调用 done，且 decline 后 back 仍为 no-op', async () => {
    vi.useFakeTimers()
    const p1 = pending()
    p1.approve.mockRejectedValueOnce(new Error('写入冲突'))
    const d1 = mount(p1)
    await vi.advanceTimersByTimeAsync(1600)
    d1.approve().click()
    await vi.advanceTimersByTimeAsync(0)
    expect(d1.done).toHaveBeenCalledTimes(1)
    d1.handle.back()
    expect(d1.done).toHaveBeenCalledTimes(1)
    expect(p1.decline).not.toHaveBeenCalled()

    const p2 = pending()
    const d2 = mount(p2)
    await vi.advanceTimersByTimeAsync(1600)
    d2.handle.back()
    d2.handle.back()
    expect(p2.decline).toHaveBeenCalledTimes(1)
    expect(d2.done).toHaveBeenCalledTimes(1)
  })
})
