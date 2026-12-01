// SPDX-License-Identifier: AGPL-3.0-only
// Author 匿名埋点（telemetry:sink 与 telemetry:sink-impl@1）双端共用契约测试（doc-v1.142.0）。
// 覆盖：默认关闭＋审阅留痕、零 PII 白名单脱敏、7 天 TTL 自动过期、持久存储重启回读、
// telemetry:sink-impl@1 显式选择／selectPolicy: never／异常隔离／卸载空缺与重载恢复、KernelGuard 权限与工作台 UI。

import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import {
  TELEMETRY_RETENTION_DAYS,
  TELEMETRY_RETENTION_MS,
  bucketDurationMs,
  createIndexedDbTelemetryStorage,
  createMemoryTelemetryStorage,
  sanitizeTelemetryInput,
  type TelemetryEvent,
  type TelemetrySinkImpl,
} from '../../src/core/author/telemetry'
import type { AuthorControl } from '../../src/core/author/index'
import type { ImplSlot } from '../../src/shared/slots'

const hosts: Harness[] = []
const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
  while (hosts.length) await hosts.pop()!.dispose()
})

async function deleteIdb(name: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
    req.onblocked = () => resolve()
  })
}

async function setupAuthor(options: Parameters<typeof startKernel>[0] = {}) {
  let control!: AuthorControl
  const h = await startKernel({
    ...options,
    author: true,
    onAuthorControl: (c) => { control = c },
  })
  hosts.push(h)
  return { harness: h, control }
}

describe('telemetry:sink 与 telemetry:sink-impl@1（共用契约）', () => {
  it('默认关闭不落盘不转发；开关、导出与清空写审阅日志，并在持久存储重启后保持状态', async () => {
    const sharedStorage = createMemoryTelemetryStorage()
    let clock = 1_796_000_000_000
    const { control: session1 } = await setupAuthor({
      authorConfig: { telemetryStorage: sharedStorage, telemetryNow: () => clock },
    })

    const initial = await session1.telemetry.status()
    expect(initial).toMatchObject({
      enabled: false,
      retentionDays: TELEMETRY_RETENTION_DAYS,
      eventCount: 0,
      auditCount: 0,
      selectedSinkUnloaded: false,
    })
    expect(initial.selectedSink).toBeUndefined()
    expect(initial.activeSink).toBeUndefined()

    // 默认关闭时直接忽略事件且不产生审阅或存储写入
    expect(await session1.telemetry.record({ category: 'editor', action: 'open_workbench', ok: true })).toEqual({
      accepted: false,
      reason: 'disabled',
    })
    expect((await session1.telemetry.listEvents())).toEqual([])
    expect((await session1.telemetry.auditLog())).toEqual([])

    clock += 1000
    await session1.telemetry.setEnabled(true)
    clock += 1000
    const recRes = await session1.telemetry.record({
      category: 'export',
      action: 'export_datapack',
      ok: true,
      durationBucket: bucketDurationMs(220),
      metrics: { nodeCount: 3, hasMedia: true },
    })
    expect(recRes).toMatchObject({
      accepted: true,
      event: {
        category: 'export',
        action: 'export_datapack',
        ok: true,
        durationBucket: '100ms-500ms',
        metrics: { nodeCount: 3, hasMedia: true },
      },
    })

    clock += 1000
    const bundle = await session1.telemetry.exportSanitized()
    expect(bundle.format).toBe(1)
    expect(bundle.schema).toBe('weftale-author-telemetry')
    expect(bundle.events).toHaveLength(1)
    expect(bundle.audit.map((a) => a.action)).toEqual(['enable', 'export'])

    // 关闭会话后以同一持久化重开
    await hosts.pop()!.dispose()
    const { control: session2 } = await setupAuthor({
      authorConfig: { telemetryStorage: sharedStorage, telemetryNow: () => clock + 1000 },
    })
    expect(await session2.telemetry.status()).toMatchObject({
      enabled: true,
      eventCount: 1,
      auditCount: 2,
    })

    await session2.telemetry.clear()
    expect(await session2.telemetry.status()).toMatchObject({
      enabled: true,
      eventCount: 0,
      auditCount: 3,
    })
    expect((await session2.telemetry.auditLog()).at(-1)?.action).toBe('clear')
  })

  it('严格零 PII 白名单脱敏：剥离剧本正文、文件路径、节点 ID、图 ID、用户名、自由文本与凭据', async () => {
    const clean = sanitizeTelemetryInput({
      category: 'playtest',
      action: 'finish_run',
      ok: false,
      code: 'HOTFIX_FORBIDDEN_TARGET',
      durationBucket: '500ms-2s',
      metrics: {
        validMetric: 12,
        retryFlag: true,
        // 下列含敏感键或字符串值的字段必须全部剔除
        ...({
          textMetric: '剧本文本禁止进入',
          userName: 'Alice',
          filePath: 42,
          nodeId: 99,
          graphId: 7,
          accessToken: 1,
          secretScore: 100,
        } as unknown as Record<string, number | boolean>),
      },
      // 下列顶层非白名单字段必须全部剔除
      ...({
        text: '隐藏台词原文',
        speaker: '说话人',
        path: 'assets/demo/secret.png',
        nodeId: 'secret_node',
        graphId: 'demo:secret_graph',
        username: 'bob',
        token: 'tok-sensitive',
        saveSlot: 'slot-1',
      } as object),
    }, 1_796_000_005_000)

    const text = JSON.stringify(clean)
    expect(clean.metrics).toEqual({ validMetric: 12, retryFlag: true })
    expect(Object.isFrozen(clean)).toBe(true)
    expect(Object.isFrozen(clean.metrics)).toBe(true)
    for (const leaked of ['Alice', 'bob', '隐藏台词原文', '说话人', 'assets/demo/secret.png', 'secret_node', 'demo:secret_graph', 'tok-sensitive', '剧本文本禁止进入', 'accessToken', 'secretScore']) {
      expect(text).not.toContain(leaked)
    }

    // 自由文本状态码被丢弃，非法分类与动作被拒绝
    expect(sanitizeTelemetryInput({ category: 'editor', action: 'edit_ok', code: 'free text with spaces' }, 1000).code).toBeUndefined()
    expect(() => sanitizeTelemetryInput({ category: 'unknown' as never, action: 'edit_ok' }, 1000)).toThrow()
    expect(() => sanitizeTelemetryInput({ category: 'editor', action: 'Bad Action!' }, 1000)).toThrow()
  })

  it('7 天 TTL 自动过期清理：超期事件在读取与导出前自动删除且回写存储', async () => {
    const storage = createMemoryTelemetryStorage()
    const day = 86_400_000
    let clock = 1_796_000_000_000
    const { control } = await setupAuthor({
      authorConfig: { telemetryStorage: storage, telemetryNow: () => clock },
    })

    await control.telemetry.setEnabled(true)
    await control.telemetry.record({ category: 'editor', action: 'day0_event', ok: true })
    clock += 6 * day
    await control.telemetry.record({ category: 'editor', action: 'day6_event', ok: true })
    expect(await control.telemetry.listEvents()).toHaveLength(2)

    // 推进到第 7 天过 1 秒：day0_event 过期移除，day6_event 保留
    clock = 1_796_000_000_000 + TELEMETRY_RETENTION_MS + 1000
    const afterStatus = await control.telemetry.status()
    expect(afterStatus.eventCount).toBe(1)
    const exported = await control.telemetry.exportSanitized()
    expect(exported.events.map((e) => e.action)).toEqual(['day6_event'])

    const persisted = await storage.read() as { events: TelemetryEvent[] }
    expect(persisted.events.map((e) => e.action)).toEqual(['day6_event'])
  })

  it('telemetry:sink-impl@1 遵循注册不自切、selectPolicy: never、异常隔离、卸载空缺与重载自动恢复', async () => {
    const storage = createMemoryTelemetryStorage()
    let clock = 1_796_000_000_000
    const { harness, control } = await setupAuthor({
      authorConfig: { telemetryStorage: storage, telemetryNow: () => clock },
    })
    await control.telemetry.setEnabled(true)

    const delivered: TelemetryEvent[] = []
    ;(globalThis as Record<string, unknown>).__testTelemetryEmitA = (ev: TelemetryEvent) => {
      delivered.push(ev)
    }
    cleanup.push(() => { delete (globalThis as Record<string, unknown>).__testTelemetryEmitA })

    const keys = await newKeyPair()
    const sinkPluginA = await makeUnit({
      ...baseManifest,
      id: 'demo.telemetry.sink.a',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1'],
      budget: {},
      registers: [{ slot: 'telemetry:sink-impl@1', name: 'sink.a' }],
    }, {
      'code/index.js': `
        export const inject = ['telemetry:sink-impl@1']
        export function apply(ctx) {
          ctx['telemetry:sink-impl@1'].register('sink.a', {
            label: '示例埋点接收器 A',
            emit(ev) { globalThis.__testTelemetryEmitA?.(ev) },
          })
        }
      `,
    }, keys)

    const sinkSelfSelect = await makeUnit({
      ...baseManifest,
      id: 'demo.telemetry.selfselect',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1'],
      budget: {},
    }, {
      'code/index.js': `
        export const inject = ['telemetry:sink-impl@1']
        export function apply(ctx) {
          globalThis.__testSelfSelectAttempt = () => ctx['telemetry:sink-impl@1'].select('sink.a')
        }
      `,
    }, keys)
    cleanup.push(() => { delete (globalThis as Record<string, unknown>).__testSelfSelectAttempt })

    expect(await harness.control.load({ form: 'builtin', source: { files: sinkPluginA } })).toMatchObject([{ status: 'loaded' }])
    expect(await harness.control.load({ form: 'builtin', source: { files: sinkSelfSelect } })).toMatchObject([{ status: 'loaded' }])

    // 注册不会自动启用
    const registeredStatus = await control.telemetry.status()
    expect(registeredStatus).toMatchObject({
      availableSinks: ['sink.a'],
    })
    expect(registeredStatus.activeSink).toBeUndefined()
    expect(registeredStatus.selectedSink).toBeUndefined()
    expect(() => ((globalThis as Record<string, unknown>).__testSelfSelectAttempt as () => void)()).toThrow()

    await control.telemetry.record({ category: 'editor', action: 'before_select' })
    expect(delivered).toHaveLength(0)

    // 显式选择后才投递脱敏冻结事件
    await control.telemetry.selectSink('sink.a')
    await control.telemetry.record({ category: 'editor', action: 'after_select', metrics: { n: 2 } })
    expect(delivered).toHaveLength(1)
    expect(Object.isFrozen(delivered[0])).toBe(true)
    expect(delivered[0]!.action).toBe('after_select')

    // 卸载后进入 vacant 状态但保留选择；重装同实现自动恢复
    await harness.control.unload('demo.telemetry.sink.a')
    const unloadedStatus = await control.telemetry.status()
    expect(unloadedStatus).toMatchObject({
      selectedSink: 'sink.a',
      selectedSinkUnloaded: true,
    })
    expect(unloadedStatus.activeSink).toBeUndefined()

    expect(await harness.control.load({ form: 'builtin', source: { files: sinkPluginA } })).toMatchObject([{ status: 'loaded' }])
    await vi.waitFor(async () => {
      const st = await control.telemetry.status()
      expect(st.activeSink).toBe('sink.a')
      expect(st.selectedSinkUnloaded).toBe(false)
    })
    await control.telemetry.record({ category: 'editor', action: 'after_reload' })
    expect(delivered.map((e) => e.action)).toEqual(['after_select', 'after_reload'])

    // 故障接收实现（同步＋异步抛错）严格隔离，绝不中断主流程
    const slot = harness.root.get('telemetry:sink-impl@1') as ImplSlot<TelemetrySinkImpl>
    const badKey = 'sink.bad'
    const badUnit = await makeUnit({
      ...baseManifest,
      id: 'demo.telemetry.sink.bad',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1'],
      budget: {},
      registers: [{ slot: 'telemetry:sink-impl@1', name: badKey }],
    }, {
      'code/index.js': `
        export const inject = ['telemetry:sink-impl@1']
        export function apply(ctx) {
          ctx['telemetry:sink-impl@1'].register('${badKey}', {
            emit() { return Promise.reject(new Error('async boom')) },
          })
        }
      `,
    }, keys)
    expect(await harness.control.load({ form: 'builtin', source: { files: badUnit } })).toMatchObject([{ status: 'loaded' }])
    expect(slot.has(badKey)).toBe(true)
    await control.telemetry.selectSink(badKey)
    const badRes = await control.telemetry.record({ category: 'preview', action: 'with_faulty_sink' })
    expect(badRes).toMatchObject({ accepted: true, forwardedTo: badKey })
    await new Promise((r) => setTimeout(r, 15))
  })

  it('KernelGuard 权限边界：扩展只读 status/auditLog，禁调管理方法；record 须经 trusted 授权', async () => {
    const { harness, control } = await setupAuthor({
      authorConfig: { telemetryStorage: createMemoryTelemetryStorage() },
    })
    await control.telemetry.setEnabled(true)

    const keys = await newKeyPair()
    const observer = await makeUnit({
      ...baseManifest,
      id: 'demo.telemetry.observer',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1', 'sample@2'],
      budget: {},
      registers: [{ slot: 'sample:renderer@1', name: 'obs' }],
    }, {
      'code/index.js': `
        export const inject = ['telemetry:sink', 'sample:renderer@1']
        export function apply(ctx) {
          const t = ctx['telemetry:sink']
          ctx['sample:renderer@1'].register('obs', (method, ...args) => t[method](...args))
        }
      `,
    }, keys)
    expect(await harness.control.load({ form: 'builtin', source: { files: observer } })).toMatchObject([{ status: 'loaded' }])
    const callObs = (harness.root.get('sample:renderer@1') as ImplSlot<(m: string, ...a: unknown[]) => Promise<unknown>>).get('obs')!

    expect(await callObs('status')).toMatchObject({ enabled: true })
    expect(await callObs('auditLog')).toHaveLength(1)
    for (const closedMethod of ['setEnabled', 'clear', 'exportSanitized', 'selectSink']) {
      await expect(Promise.resolve().then(() => callObs(closedMethod, true))).rejects.toThrow(`无权调用 telemetry:sink#${closedMethod}`)
    }
    await expect(Promise.resolve().then(() => callObs('record', { category: 'plugin', action: 'unauthorized' }))).rejects.toThrow(
      '无权调用 telemetry:sink#record',
    )

    const reporter = await makeUnit({
      ...baseManifest,
      id: 'demo.telemetry.reporter',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1', 'sample@2'],
      budget: {},
      writes: { invokes: ['telemetry:sink#record'] },
      registers: [{ slot: 'sample:renderer@1', name: 'rep' }],
    }, {
      'code/index.js': `
        export const inject = ['telemetry:sink', 'sample:renderer@1']
        export function apply(ctx) {
          const t = ctx['telemetry:sink']
          ctx['sample:renderer@1'].register('rep', (method, ...args) => t[method](...args))
        }
      `,
    }, keys)
    expect(await harness.control.load({ form: 'builtin', source: { files: reporter } })).toMatchObject([{ status: 'loaded' }])
    const callRep = (harness.root.get('sample:renderer@1') as ImplSlot<(m: string, ...a: unknown[]) => Promise<unknown>>).get('rep')!
    await expect(callRep('record', { category: 'plugin', action: 'approved_emit', ok: true })).resolves.toMatchObject({ accepted: true })
    await expect(Promise.resolve().then(() => callRep('setEnabled', false))).rejects.toThrow('无权调用 telemetry:sink#setEnabled')
  })

  it.skipIf(typeof document === 'undefined')('工作台埋点面板：默认未勾选、真实 IndexedDB 开关持久化、审阅留痕、导出脱敏 JSON 与清空', async () => {
    const dbName = 'adv.author.telemetry.test.' + crypto.randomUUID()
    cleanup.push(() => deleteIdb(dbName))
    const storage = createIndexedDbTelemetryStorage(dbName)
    const { control } = await setupAuthor({
      authorConfig: { telemetryStorage: storage, telemetryNow: () => 1_796_000_000_000 },
    })

    const panel = createEditorDraftPanel(control)
    panel.setActive(true)
    cleanup.push(() => { panel.setActive(false) })

    const section = panel.querySelector<HTMLDetailsElement>('.editor-telemetry')!
    const checkbox = section.querySelector<HTMLInputElement>('[aria-label="启用编辑器匿名埋点"]')!
    const output = section.querySelector<HTMLOutputElement>('output')!
    const auditUl = section.querySelector<HTMLUListElement>('.editor-telemetry-audit')!
    const exportBtn = [...section.querySelectorAll('button')].find((b) => b.textContent?.includes('导出脱敏'))!
    const clearBtn = [...section.querySelectorAll('button')].find((b) => b.textContent?.includes('清空埋点数据'))!

    await vi.waitFor(() => expect(output.textContent).toContain('状态：已关闭（默认）'))
    expect(checkbox.checked).toBe(false)

    // 关闭状态切换编辑模式不记录事件
    panel.querySelector<HTMLButtonElement>('.editor-modes button[data-mode="code"]')!.click()
    await new Promise((r) => setTimeout(r, 30))
    expect((await control.telemetry.status()).eventCount).toBe(0)

    // 开启开关
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change'))
    await vi.waitFor(() => {
      expect(output.textContent).toContain('状态：已启用')
      expect(auditUl.textContent).toContain('开启埋点')
    })

    // 开启后切换视图会产生 1 条匿名记录
    panel.querySelector<HTMLButtonElement>('.editor-modes button[data-mode="split"]')!.click()
    await vi.waitFor(async () => {
      expect((await control.telemetry.status()).eventCount).toBe(1)
    })

    // 导出脱敏 JSON
    exportBtn.click()
    await vi.waitFor(() => {
      const link = section.querySelector<HTMLAnchorElement>('a[download="weftale-editor-telemetry.json"]')
      expect(link && !link.hidden).toBe(true)
      expect(auditUl.textContent).toContain('导出脱敏记录')
    })

    // 验证真实 IndexedDB 重新读取仍然保留开关开启状态
    const persisted = await storage.read() as { enabled: boolean; events: TelemetryEvent[] }
    expect(persisted.enabled).toBe(true)
    expect(persisted.events.map((e) => e.action)).toEqual(['switch_mode'])

    // 清空
    clearBtn.click()
    await vi.waitFor(() => {
      expect(output.textContent).toContain('已存事件 0 条')
      expect(auditUl.textContent).toContain('清空数据')
    })
  })
})
