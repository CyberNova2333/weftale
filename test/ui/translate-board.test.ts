// 离线翻译作业看板（agy 设计稿 phase1/04、05 ST-32～ST-36；附录 D Q53）：只在浏览器里跑，夹具全部自造（Q33）。
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { toBytes } from '../../src/shared/bytes'
import { crc32 } from '../../src/shared/zip'

let h: Harness | undefined
let root: HTMLElement | undefined
afterEach(async () => {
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

async function mount(opts: { paths?: string[]; failWrites?: number; sources?: Array<() => DirectorySource> } = {}) {
  h = await startKernel({ translate: true, scriptplay: true, host: host(opts.failWrites) })
  await h.control.load(builtin(await rules(opts.paths ?? ['story.json', 'media.bin'])))
  await h.control.load(builtin(await codec()))
  root = document.createElement('div')
  document.body.append(root)
  const imports: Array<{ label: string; ref: PackSourceRef }> = []
  const board = mountTranslateBoard({
    context: h.root, control: h.control, tier: 'web',
    picker: {
      pick: async (form) => {
        if (form !== 'zip') return { label: '夹具输入', ref: { form, source: (opts.sources?.shift() ?? input)() } }
        const zip = storedZip({ 'story.json': toBytes('{"line":"原创"}'), 'media.bin': new Uint8Array([1, 2, 3]) })
        return { label: '夹具归档', ref: { form, source: { size: zip.length, read: async (o: number, l: number) => zip.slice(o, o + l) } } }
      },
    },
    openModal: (_title, body) => { root!.append(body); return () => body.remove() },
    addLog: () => undefined,
    startImport: (label, ref) => void imports.push({ label, ref }),
  })
  board.open()
  return { imports }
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
