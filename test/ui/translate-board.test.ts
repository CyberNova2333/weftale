// 离线翻译作业看板（agy 设计稿 phase1/04、05 ST-32～ST-36；附录 D Q53）：只在浏览器里跑，夹具全部自造（Q33）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import { HOST_CAPABILITIES } from '../../src/host/shared/capabilities'
import { managedPackWriter } from '../../src/host/shared/pack-writer'
import '../../src/shell/shell.css'
import '../../src/shell/translate.css'
import { mountTranslateBoard } from '../../src/shell/translate'
import { skinCoverage } from '../helpers/skin-coverage'
import type { HostBackend } from '../../src/shared/host-types'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { PackSourceRef } from '../../src/core/kernel/loader'
import type { KernelControl, KernelOnlineSession } from '../../src/core/kernel/index'
import type { JobResult, PreparedOnlineTranslation, TranslateControl } from '../../src/core/translate/index'
import { h as dom } from '../../src/shared/dom'
import { toBytes } from '../../src/shared/bytes'
import { crc32 } from '../../src/shared/zip'

let h: Harness | undefined
let root: HTMLElement | undefined
const boards: Array<ReturnType<typeof mountTranslateBoard>> = []
afterEach(async () => {
  for (const board of boards.splice(0)) await board.dispose()
  root?.remove()
  root = undefined
  await h?.dispose()
  h = undefined
})

const keys = newKeyPair()
const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const memorySource = (files: Record<string, Uint8Array>): DirectorySource => ({
  list: async () => Object.entries(files).map(([path, b]) => ({ path, size: b.byteLength })),
  read: async (path) => files[path]!.slice(),
})
const input = () => memorySource({ 'story.json': toBytes('{"line":"原创"}'), 'media.bin': new Uint8Array([1, 2, 3]) })

function host(failFirstWrites = 0): HostBackend {
  let failures = failFirstWrites
  return {
    ...testHost([...HOST_CAPABILITIES]),
    createPack: async () => {
      const files: Record<string, Uint8Array> = {}
      return managedPackWriter({
        async put(path, bytes) {
          if (failures > 0) { failures--; throw new Error('磁盘已满') }
          files[path] = bytes.slice()
        },
        async commit() { return memorySource(files) },
        async abort() {},
      })
    },
  }
}

const manifest = (id: string, kind: string) => JSON.stringify({ format: 1, id, version: '1.0.0', name: '原创产物', publisher: 'Tester', kind, ir: '^1' })
const codec = async () => makeUnit({
  ...baseManifest, id: 'demo.codec', kind: 'plugin', entry: 'code/index.js', budget: {},
  caps: [{ name: 'caps:raw-bytes' }, { name: 'caps:fs-read' }], registers: [{ slot: 'translate:codec@1', name: 'demo', formats: ['demo-json'] }],
}, { 'code/index.js': `export const formats = ['demo-json']
export async function decode(bytes) {
  return { packs: [
    { manifest: ${manifest('demo.out.story', 'datapack')}, files: [{ path: 'data/script/graphs/demo/ch1.json', bytes: new TextEncoder().encode(JSON.stringify({ value: { ir: '1.0', id: 'demo:ch1', entry: 'start', nodes: { start: { body: [] } }, edges: [] } })) }] },
    { manifest: ${manifest('demo.out.media', 'resourcepack')}, files: [{ path: 'assets/demo/image/bg.bin', copyFrom: 'media.bin' }] },
  ] }
}` }, await keys)
const rules = (paths: string[]) => makeUnit({ ...baseManifest, id: 'demo.rules', name: '原创规则', kind: 'datapack', ir: '^1' },
  { 'data/translate/rules/demo/basic.json': JSON.stringify({ value: { format: 'demo-json', entry: 'story.json', detect: { paths }, rule: {} } }) })

/** 只含存储条目的最小 ZIP（夹具自造）。 */
function storedZip(files: Record<string, Uint8Array>): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const [path, data] of Object.entries(files)) {
    const name = enc.encode(path)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x800, true)
    local.setUint32(14, crc32(data), true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, name.length, true)
    const cd = new DataView(new ArrayBuffer(46))
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x800, true)
    cd.setUint32(16, crc32(data), true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true)
    parts.push(new Uint8Array(local.buffer), name, data)
    central.push(new Uint8Array(cd.buffer), name)
    offset += 30 + name.length + data.length
  }
  const size = central.reduce((n, c) => n + c.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  const count = Object.keys(files).length
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, count, true); end.setUint16(10, count, true); end.setUint32(12, size, true); end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0))
  let p = 0
  for (const c of all) { out.set(c, p); p += c.length }
  return out
}

async function mount(opts: { paths?: string[]; failWrites?: number; sources?: Array<() => DirectorySource>; modal?: boolean; beforeDecision?: () => Promise<void> } = {}) {
  let translation: TranslateControl | undefined
  const outcomes: JobResult[] = []
  const backend = host(opts.failWrites)
  const write = vi.spyOn(backend, 'createPack')
  h = await startKernel({ translate: true, scriptplay: true, host: backend, beforeDecision: opts.beforeDecision,
    translateConfig: { onControl(control) {
      translation = { async prepareOnline(job) {
        const prepared = await control.prepareOnline(job)
        return { ...prepared, async run(signal) { const result = await prepared.run(signal); outcomes.push(result); return result } }
      } }
    } },
  })
  await h.control.load(builtin(await rules(opts.paths ?? ['story.json', 'media.bin'])))
  await h.control.load(builtin(await codec()))
  root = document.createElement('div')
  document.body.append(root)
  const imports: Array<{ label: string; ref: PackSourceRef }> = []
  const board = mountTranslateBoard({
    context: h.root, control: h.control, translation, tier: 'web',
    picker: {
      pick: async (form) => {
        if (form !== 'zip') return { label: '夹具输入', ref: { form, source: (opts.sources?.shift() ?? input)() } }
        const zip = storedZip({ 'story.json': toBytes('{"line":"原创"}'), 'media.bin': new Uint8Array([1, 2, 3]) })
        return { label: '夹具归档', ref: { form, source: { size: zip.length, read: async (o: number, l: number) => zip.slice(o, o + l) } } }
      },
    },
    openModal: (title, body, _actions, options) => {
      const visible = opts.modal ? dom('div', { class: 'modal-mask', 'data-skin': 'modal.mask' },
        dom('div', { class: `modal ${options.className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, 'data-skin': 'modal.frame' },
          dom('div', { class: 'modal-head', 'data-skin': 'modal.head' }, dom('h2', { class: 'modal-title', 'data-skin': 'modal.title' }, title)),
          dom('div', { class: 'modal-body', 'data-skin': 'modal.body' }, body))) : body
      root!.append(visible)
      return () => { options.onClose?.(); visible.remove() }
    },
    addLog: () => undefined,
    startImport: (label, ref) => void imports.push({ label, ref }),
  })
  boards.push(board)
  board.open()
  return { imports, board, write, outcomes }
}

// 皮肤名覆盖（Q85）：各阶段画出的控件都须有登记过的皮肤名
const covered = () => expect(skinCoverage(root!)).toEqual({ missing: [], unknown: [] })
const button = (text: string) => [...root!.querySelectorAll('button')].find((b) => b.textContent === text)!
const until = (check: () => boolean) => vi.waitFor(() => { if (!check()) throw new Error('尚未满足') }, { timeout: 15_000, interval: 50 })

describe('离线翻译作业看板', () => {
  it('选目录 → 识别 → 发起 → 四个工序完成 → 产物逐个装载；元数据如实显示来源与位置', async () => {
    const { imports } = await mount()
    expect(root!.textContent).toContain('把游戏资源目录或 ZIP 文件拖到这里')
    covered()
    button('选择目录…').click()
    await until(() => root!.textContent!.includes('置信度 100%'))
    covered()
    expect(root!.textContent).toContain('原创规则 @ 1.0.0')
    expect(root!.textContent).toContain('本站点私有存储（OPFS）')
    button('发起离线翻译转换').click()
    await until(() => root!.textContent!.includes('已写出 2 个产物包'))
    expect(root!.querySelectorAll('.slot-complete')).toHaveLength(4)
    covered()
    const loads = [...root!.querySelectorAll('.pack-list button')] as HTMLButtonElement[]
    loads[0]!.click()
    expect(imports.map((i) => i.label)).toEqual(['demo.out.story'])
    expect(loads[0]!.disabled).toBe(true)
  })
  it('置信度低于 100% 时先警示，须再点「仍然发起」', async () => {
    await mount({ paths: ['story.json', 'missing.bin'] })
    button('选择目录…').click()
    await until(() => root!.textContent!.includes('置信度 50%'))
    expect(root!.querySelector('.translate-warning')).not.toBeNull()
    covered()
    button('发起离线翻译转换').click()
    expect(root!.querySelectorAll('.slot')).toHaveLength(0)
    button('仍然发起').click()
    await until(() => root!.textContent!.includes('已写出 2 个产物包'))
  })
  it('ZIP 输入：识别结束、作业结束都关掉解压会话，不长期持有隔离环境（复核审计报告 P2-01）', async () => {
    await mount()
    const isolated = () => document.querySelectorAll('[data-adv-isolation]').length
    button('选择 ZIP 文件…').click()
    await until(() => root!.textContent!.includes('置信度 100%'))
    await until(() => isolated() === 0)
    button('发起离线翻译转换').click()
    await until(() => root!.textContent!.includes('已写出 2 个产物包'))
    await until(() => isolated() === 0)
  })
  it('写出失败：写出槽位可只重试写出，已写出的包不重写', async () => {
    await mount({ failWrites: 1 })
    button('选择目录…').click()
    await until(() => root!.textContent!.includes('置信度 100%'))
    button('发起离线翻译转换').click()
    await until(() => !!root!.querySelector('[data-slot="emit"].slot-error-retry'))
    expect(root!.textContent).toContain('磁盘已满')
    button('只重试写出').click()
    await until(() => root!.textContent!.includes('已写出 2 个产物包'))
  })
})

describe('在线翻译会话看板', () => {
  const chooseOnline = async () => {
    button('仅本次会话').click()
    button('选择目录…').click()
    await until(() => !!button('发起本次会话翻译'))
    button('发起本次会话翻译').click()
    await until(() => root!.textContent!.includes('已写出 2 个产物包'))
  }
  const product = (id: string) => [...root!.querySelectorAll<HTMLLIElement>('.pack-list li')].find(item => item.textContent!.includes(id))!
  const productsFollowStages = () => {
    const stages = root!.querySelectorAll('.slot')
    const last = stages[stages.length - 1]!.getBoundingClientRect()
    const products = root!.querySelector('.translate-products')!.getBoundingClientRect()
    expect(products.top).toBeGreaterThanOrEqual(last.bottom)
  }

  it('默认离线；在线不写宿主存储，逐包装卸，隐藏重开后仍能结束会话', async () => {
    const { imports, board, write, outcomes } = await mount()
    expect(button('离线目录（默认）').getAttribute('aria-pressed')).toBe('true')
    await chooseOnline()
    expect(write).not.toHaveBeenCalled()
    expect(imports).toEqual([])
    expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false)
    covered()
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    product('demo.out.media').querySelector('button')!.click()
    await until(() => product('demo.out.media').textContent!.includes('已装载，仅在本次会话'))
    expect(h!.control.units().filter(unit => unit.id.startsWith('demo.out.'))).toHaveLength(2)
    const source = outcomes[0]!.packs[0]!.source
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已卸载'))
    expect(await source.read('pack.json')).toBeInstanceOf(Uint8Array)
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    button('关闭看板').click()
    expect(root!.childElementCount).toBe(0)
    expect(h!.control.units().filter(unit => unit.id.startsWith('demo.out.'))).toHaveLength(2)
    board.open()
    expect(root!.textContent).toContain('已写出 2 个产物包')
    button('结束会话').click()
    await until(() => root!.textContent!.includes('本次会话已结束；已撤销'))
    expect(h!.control.units().filter(unit => unit.id.startsWith('demo.out.'))).toHaveLength(0)
    await expect(source.read('pack.json')).rejects.toThrow()
    expect(write).not.toHaveBeenCalled()
  })

  it('整次重试和换输入先撤销旧会话，不让旧产物占用相同 id', async () => {
    const { outcomes } = await mount()
    await chooseOnline()
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    const first = outcomes[0]!.packs[0]!.source
    button('重试整次作业').click()
    await until(() => outcomes.length === 2 && root!.textContent!.includes('已写出 2 个产物包'))
    await expect(first.read('pack.json')).rejects.toThrow()
    expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false)
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    const second = outcomes[1]!.packs[0]!.source
    button('换一个输入').click()
    await until(() => !!button('选择目录…'))
    await expect(second.read('pack.json')).rejects.toThrow()
    expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false)
  })

  it('隐藏期间卸载所有者，重开时显示会话结束且产物来源已撤销', async () => {
    const { board, outcomes } = await mount()
    await chooseOnline()
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    button('关闭看板').click()
    await h!.control.unload('demo.codec')
    board.open()
    await until(() => root!.textContent!.includes('翻译器已卸载或会话已关闭'))
    expect(root!.querySelector('.pack-list')).toBeNull()
    expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false)
    await expect(outcomes[0]!.packs[0]!.source.read('pack.json')).rejects.toThrow()
  })

  it('结束会话不等待尚未答复的产物信任确认，迟到答复不回填看板', async () => {
    let wait = false
    let answer!: () => void
    const decision = new Promise<void>(resolve => { answer = resolve })
    await mount({ beforeDecision: async () => { if (wait) await decision } })
    await chooseOnline()
    wait = true
    const count = h!.decisions.length
    product('demo.out.story').querySelector('button')!.click()
    await until(() => h!.decisions.length > count)
    button('结束会话').click()
    await until(() => root!.textContent!.includes('本次会话已结束；已撤销'))
    expect(h!.control.pending()).not.toContain('demo.out.story')
    answer()
    await vi.waitFor(() => expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false))
    expect(root!.textContent).not.toContain('已装载，仅在本次会话')
  })

  it('销毁看板时结束活动会话并释放来源', async () => {
    const { board, outcomes } = await mount()
    await chooseOnline()
    product('demo.out.story').querySelector('button')!.click()
    await until(() => product('demo.out.story').textContent!.includes('已装载，仅在本次会话'))
    await board.dispose()
    expect(h!.control.units().some(unit => unit.id === 'demo.out.story')).toBe(false)
    await expect(outcomes[0]!.packs[0]!.source.read('pack.json')).rejects.toThrow()
    board.open()
    expect(root!.childElementCount).toBe(0)
  })

  it('桌面布局复用既有皮肤，产物区域可滚动且结束动作保持可见', async () => {
    const width = window.innerWidth, height = window.innerHeight
    try {
      await page.viewport(1280, 800)
      await mount({ modal: true })
      covered()
      await chooseOnline()
      covered()
      productsFollowStages()
      expect(getComputedStyle(root!.querySelector('.translate-meta')!).display).not.toBe('none')
      const main = root!.querySelector<HTMLElement>('.translate-main')!
      main.scrollTop = main.scrollHeight
      const end = button('结束会话').getBoundingClientRect()
      expect(end.right).toBeLessThanOrEqual(window.innerWidth)
      expect(end.bottom).toBeLessThanOrEqual(window.innerHeight)
    } finally {
      await page.viewport(width, height)
    }
  })

  it('手机竖屏下键盘可切换保存方式、发起、隐藏和结束；控件保持在视口内', async () => {
    const width = window.innerWidth, height = window.innerHeight
    try {
      await page.viewport(390, 844)
      const { board } = await mount({ modal: true })
      button('仅本次会话').focus()
      await userEvent.keyboard('{Enter}')
      expect(button('仅本次会话').getAttribute('aria-pressed')).toBe('true')
      expect(document.activeElement).toBe(button('仅本次会话'))
      button('选择目录…').focus()
      await userEvent.keyboard('{Enter}')
      await until(() => !!button('发起本次会话翻译'))
      button('发起本次会话翻译').focus()
      await userEvent.keyboard('{Enter}')
      await until(() => root!.textContent!.includes('已写出 2 个产物包'))
      const info = button('作业信息')
      expect(getComputedStyle(info).display).not.toBe('none')
      await userEvent.click(info)
      expect(info.getAttribute('aria-expanded')).toBe('true')
      for (const text of ['结束会话', '关闭看板']) {
        const rect = button(text).getBoundingClientRect()
        expect(rect.left).toBeGreaterThanOrEqual(0)
        expect(rect.right).toBeLessThanOrEqual(window.innerWidth)
        expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight)
      }
      covered()
      await userEvent.click(info)
      root!.querySelector('.translate-products')!.scrollIntoView({ block: 'end' })
      productsFollowStages()
      button('关闭看板').focus()
      await userEvent.keyboard('{Enter}')
      expect(root!.childElementCount).toBe(0)
      board.open()
      button('结束会话').focus()
      await userEvent.keyboard('{Enter}')
      await until(() => root!.textContent!.includes('本次会话已结束；已撤销'))
    } finally {
      await page.viewport(width, height)
    }
  })

  it.each(['prepare', 'open'] as const)('销毁后迟到的 %s 只做清理，不启动翻译或恢复看板', async boundary => {
    const { Context } = await import('cordis')
    const context = new Context()
    context.provide('translate:detect', async () => [{ rule: 'demo:r', format: 'demo-json', confidence: 1, matched: [], missing: [] }])
    const order: string[] = []
    let proceed!: () => void
    const gate = new Promise<void>(resolve => { proceed = resolve })
    let ended!: () => void
    const signal = new AbortController()
    const session: KernelOnlineSession = {
      signal: signal.signal, owner: { id: 'demo.codec', version: '1.0.0' },
      closed: new Promise<void>(resolve => { ended = resolve }),
      async close() { order.push('close'); signal.abort(); ended() },
      async load() { return [] }, async unload() {},
    }
    const prepared: PreparedOnlineTranslation = {
      jobId: 'demo-job', codecName: 'demo', codec: {} as PreparedOnlineTranslation['codec'],
      budget: { milliseconds: 1800000, inputBytes: 1073741824, outputBytes: 1073741824 },
      async run() { order.push('run'); return { job: 'demo-job', packs: [] } },
      release() { order.push('release') },
    }
    root = document.createElement('div')
    document.body.append(root)
    const board = mountTranslateBoard({
      context, tier: 'web',
      translation: { async prepareOnline() { order.push('prepare'); if (boundary === 'prepare') await gate; return prepared } },
      control: { registrySources: () => [], async openOnlineSession() { order.push('open'); if (boundary === 'open') await gate; return session } } as unknown as KernelControl,
      picker: { pick: async () => ({ label: '原创输入', ref: { form: 'directory', source: input() } }) },
      openModal: (_title, body, _actions, options) => { root!.append(body); return () => { options.onClose?.(); body.remove() } },
      addLog() {}, startImport() {},
    })
    boards.push(board)
    board.open()
    button('仅本次会话').click()
    button('选择目录…').click()
    await until(() => !!button('发起本次会话翻译'))
    button('发起本次会话翻译').click()
    await until(() => order.includes(boundary))
    await board.dispose()
    proceed()
    await until(() => order.includes('release'))
    expect(order).not.toContain('run')
    if (boundary === 'open') expect(order.indexOf('close')).toBeLessThan(order.indexOf('release'))
    else expect(order).not.toContain('open')
    expect(root!.childElementCount).toBe(0)
  })
})

describe('快速换输入（漏洞审计报告 P2-11）', () => {
  it('前一个输入识别得慢：结果作废，不会写到后一个输入上', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const slow = (): DirectorySource => {
      const inner = input()
      return { ...inner, list: async () => { await gate; return inner.list() } }
    }
    // 后一个输入没有规则能识别
    const other = () => memorySource({ 'unrelated.txt': toBytes('x') })
    await mount({ sources: [slow, other] })
    button('选择目录…').click()
    button('选择目录…').click()
    await vi.waitFor(() => expect(root!.textContent).toContain('没有翻译规则能识别这个输入'))
    release()
    await new Promise((r) => setTimeout(r, 100))
    expect(root!.textContent).toContain('没有翻译规则能识别这个输入')
    expect(button('发起离线翻译转换')).toBeUndefined()
  })

  it('只重试写出期间关闭看板或切换输入：不写回已关闭 DOM 且新输入不被旧结果覆盖', async () => {
    const { Context } = await import('cordis')
    const logs: string[] = []
    let releaseRetry!: () => void
    const retryGate = new Promise<void>((r) => { releaseRetry = r })
    let discarded = false
    let runHandler = async () => {
      const retryEmit = async () => {
        await retryGate
        return { job: 'j1', packs: [{ id: 'demo.stale', kind: 'datapack', source: memorySource({}) }] }
      }
      throw Object.assign(new Error('磁盘满'), {
        reason: 'unavailable',
        stage: 'emit',
        retryEmit,
        discard: () => { discarded = true },
      })
    }

    const ctx = new Context()
    ctx.provide('translate:detect', async () => [{ rule: 'demo:r', format: 'demo-json', confidence: 1, matched: ['story.json'], missing: [], reason: 'ok' }])
    ctx.provide('translate:archive', async () => { throw new Error('unused') })
    ctx.provide('translate:run', () => runHandler())

    root = document.createElement('div')
    document.body.append(root)
    let closeModal!: () => void
    let pickCount = 0
    let pickHandler = async () => ({ label: `输入-${++pickCount}`, ref: { form: 'directory' as const, source: input() } })
    const board = mountTranslateBoard({
      context: ctx,
      control: { units: () => [], registrySources: () => [] },
      tier: 'web',
      picker: {
        pick: () => pickHandler(),
      },
      openModal: (_t, body, _a, opts) => {
        root!.append(body)
        closeModal = () => { opts?.onClose?.(); body.remove() }
        return closeModal
      },
      addLog: (t) => void logs.push(t),
      startImport() {},
    })

    // 1. 只重试写出中途关闭看板：迟到完成后立即 discard 且不再写入关闭后的看板或完成日志
    board.open()
    button('选择目录…').click()
    await until(() => root!.textContent!.includes('置信度 100%'))
    button('发起离线翻译转换').click()
    await until(() => !!button('只重试写出'))
    button('只重试写出').click()
    const detachedBoard = root!.querySelector('.translate-layout')!
    closeModal()
    releaseRetry()
    await new Promise((r) => setTimeout(r, 30))
    expect(discarded).toBe(true)
    expect(logs.some((l) => l.includes('离线翻译完成'))).toBe(false)
    expect(detachedBoard.textContent).not.toContain('demo.stale')

    // 2. 只重试写出中途换新输入：待决选择器延迟完成切换到新输入后，前次 retryEmit 结果作废并丢弃，不覆盖新输入
    let releaseRetry2!: () => void
    const retryGate2 = new Promise<void>((r) => { releaseRetry2 = r })
    let releaseSlowPick!: () => void
    const slowPickGate = new Promise<void>((r) => { releaseSlowPick = r })
    let swappedDiscarded = false
    let runCalls = 0
    pickHandler = async () => {
      const idx = ++pickCount
      if (idx === 3) await slowPickGate
      return { label: `输入-${idx}`, ref: { form: 'directory', source: input() } }
    }
    runHandler = async () => {
      if (++runCalls === 1) {
        throw Object.assign(new Error('暂时满'), {
          reason: 'unavailable',
          stage: 'emit',
          retryEmit: async () => {
            await retryGate2
            return { job: 'j1b', packs: [{ id: 'demo.stale2', kind: 'datapack', source: memorySource({}) }] }
          },
          discard: () => { swappedDiscarded = true },
        })
      }
      return { job: 'j2b', packs: [] }
    }
    board.open()
    button('选择目录…').click()
    button('选择目录…').click()
    await until(() => root!.textContent!.includes('输入-2') && root!.textContent!.includes('置信度 100%'))
    button('发起离线翻译转换').click()
    await until(() => !!button('只重试写出'))
    button('只重试写出').click()
    releaseSlowPick()
    await until(() => root!.textContent!.includes('输入-3'))
    releaseRetry2()
    await until(() => root!.textContent!.includes('输入-3') && root!.textContent!.includes('置信度 100%'))
    expect(swappedDiscarded).toBe(true)
    expect(root!.textContent).toContain('输入-3')
    expect(root!.textContent).not.toContain('demo.stale2')
  })

  it('ZIP 打开与翻译把 AbortSignal 传给 translate:archive，关闭看板即同步中止', async () => {
    const { Context } = await import('cordis')
    const signals: AbortSignal[] = []
    let releaseArchive!: () => void
    const archiveGate = new Promise<void>((r) => { releaseArchive = r })
    const ctx = new Context()
    ctx.provide('translate:detect', async () => [])
    ctx.provide('translate:run', async () => ({ job: 'j', packs: [] }))
    ctx.provide('translate:archive', async (_input: unknown, options?: { signal?: AbortSignal }) => {
      if (options?.signal) signals.push(options.signal)
      await archiveGate
      return { source: input(), close() {}, ended: Promise.resolve() }
    })
    root = document.createElement('div')
    document.body.append(root)
    let closeModal!: () => void
    const board = mountTranslateBoard({
      context: ctx,
      control: { units: () => [], registrySources: () => [] },
      tier: 'web',
      picker: {
        pick: async () => ({ label: '归档.zip', ref: { form: 'zip', source: { size: 0, read: async () => new Uint8Array() } } }),
      },
      openModal: (_t, body, _a, opts) => {
        root!.append(body)
        closeModal = () => { opts?.onClose?.(); body.remove() }
        return closeModal
      },
      addLog() {},
      startImport() {},
    })
    board.open()
    button('选择 ZIP 文件…').click()
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]!.aborted).toBe(false)
    closeModal()
    expect(signals[0]!.aborted).toBe(true)
    releaseArchive()
    await new Promise((r) => setTimeout(r, 20))
  })
})
