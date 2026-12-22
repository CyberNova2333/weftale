// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Batch P3 性能与 DoS 回归测试：覆盖 C-6、H-15①、H-16、H-17、H-18（H-15② Rust 侧单测见 src-tauri/src/registry_store.rs，
// H-16 规格与 Schema 防护见 test/unit/spec-conformance.test.ts，H-17/H-18 UI 侧见 test/ui/settings-screen.test.ts 与 collection-screen.test.ts）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import { writeZip } from '../../src/shared/zip'
import { sha256 } from '../../src/shared/hash'
import { canonicalize, MAX_JCS_DEPTH } from '../../src/shared/jcs'
import { validateIr } from '../../src/shared/ir'
import type { Registry } from '../../src/shared/registry'
import { createDamageResolver, readDamageOutput, type DamagePipeline } from '../../src/core/battle/damage'
import type { FormulaInput } from '../../src/core/battle/mechanisms'
import { createHotfixManager } from '../../src/core/online/hotfix'
import type { OnlineWireRequest, OnlineWireResponse } from '../../src/shared/online-types'
import { builtinTracker, createCollectionLogic } from '../../src/core/collection/logic'
import { createFlags } from '../../src/core/scriptplay/flags'
import { createGrowthLogic, defaultCap, defaultCost, tableFormula } from '../../src/core/growth/logic'
import type { GrowthTable } from '../../src/core/growth/data'
import { StageDirector, type DirectorDeps } from '../../src/core/stage/director'
import { BUILTIN_TRANSITIONS } from '../../src/core/stage/transitions'
import type {
  CameraState,
  StageBackgroundRenderer,
  StageCastRenderer,
  StageCompositor,
  StageHandle,
  StageScene,
} from '../../src/core/stage/types'

const harnesses: Harness[] = []
afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose()
})

const val = (value: unknown) => JSON.stringify({ value })

describe('C-6: 战斗推演热路径快路径与隔离语义一致性', () => {
  const sampleInput: FormulaInput = {
    frame: {
      data: { hero: { hp: 100 }, foe: { hp: 100 }, ruleset: { version: 1, table: { fire: 1.5 } } },
      random: { algorithm: 'mulberry32', state: 12345 },
    },
    actor: 'hero',
    targets: ['foe'],
    action: { kind: 'immediate', action: { type: 'attack', element: 'fire', power: 100 } },
  }

  it('createDamageResolver 在无钩子内置推演走快路径且结果一致；挂钩子／真实提交／第三方实现必走完整隔离路径', () => {
    let hooked = false
    let formulaWrapperCalls = 0
    let fastPathCalls = 0
    let implResolveCalls = 0
    let currentName = 'builtin'

    const impl: DamagePipeline = {
      resolve(input) {
        implResolveCalls++
        return { events: [{ type: 'damage', target: input.targets[0]!, amount: 42, tags: ['crit'] }] }
      },
    }

    const resolver = createDamageResolver(
      () => ({ name: currentName, impl }),
      (input, fallback) => {
        formulaWrapperCalls++
        return fallback(input)
      },
      () => hooked,
      (input) => {
        fastPathCalls++
        return { events: [{ type: 'damage', target: input.targets[0]!, amount: 42, tags: ['crit'] }] }
      },
    )

    // 1. 无钩子 + builtin + expected=true：走快路径，不触发外部 formula 包装
    const fast = resolver.dispatch(() => resolver.resolve(sampleInput, true))
    expect(fast.source).toEqual({ kind: 'implementation', name: 'builtin' })
    expect(fast.output.events).toEqual([{ type: 'damage', target: 'foe', amount: 42, tags: ['crit'] }])
    expect(fastPathCalls).toBe(1)
    expect(formulaWrapperCalls).toBe(0)

    // 2. 挂载钩子后即使 expected=true 也必须走完整 formula 隔离链
    hooked = true
    const withHook = resolver.dispatch(() => resolver.resolve(sampleInput, true))
    expect(withHook.output.events).toEqual(fast.output.events)
    expect(formulaWrapperCalls).toBe(1)
    expect(implResolveCalls).toBe(1)

    // 3. 真实提交（expected=false）必走完整隔离链
    hooked = false
    const commit = resolver.dispatch(() => resolver.resolve(sampleInput, false))
    expect(commit.output.events).toEqual(fast.output.events)
    expect(formulaWrapperCalls).toBe(2)

    // 4. 第三方非 builtin 实现即使无钩子 + expected=true 也必走完整隔离链
    currentName = 'custom-mod'
    const custom = resolver.dispatch(() => resolver.resolve(sampleInput, true))
    expect(custom.source).toEqual({ kind: 'implementation', name: 'custom-mod' })
    expect(formulaWrapperCalls).toBe(3)
  })

  it('readDamageOutput 对 getter、空洞数组、不可克隆对象与推演期 random 字段保持严格拒绝', () => {
    const ok = readDamageOutput(sampleInput, { events: [{ type: 'damage', target: 'foe', amount: 12, tags: ['ok'] }] }, true)
    expect(ok.events).toEqual([{ type: 'damage', target: 'foe', amount: 12, tags: ['ok'] }])
    expect(Object.isFrozen(ok.events)).toBe(true)

    // 推演期携带 random 字段仍拒绝
    expect(() => readDamageOutput(sampleInput, {
      events: [{ type: 'damage', target: 'foe', amount: 1 }],
      random: { algorithm: 'xorshift32', state: 1 },
    }, true)).toThrow(/随机状态/)

    // 空洞数组仍拒绝
    const sparse = new Array(2)
    sparse[1] = { type: 'damage', target: 'foe', amount: 1 }
    expect(() => readDamageOutput(sampleInput, { events: sparse }, true)).toThrow(/空洞/)

    // 不可结构化克隆函数字段仍拒绝
    expect(() => readDamageOutput(sampleInput, {
      events: [{ type: 'damage', target: 'foe', amount: 1 }],
      extra: () => {},
    }, true)).toThrow(/可结构化克隆/)
  })
})

describe('H-15①: Kernel 装载器批量登记条目为线性复杂度', () => {
  it('单个数据包包含 1500 条 sample:entries 时线性装载并全部可读', async () => {
    const h = await startKernel()
    harnesses.push(h)
    const count = 1500
    const files: Record<string, string> = {}
    for (let i = 0; i < count; i++) {
      files[`data/sample/entries/bulk/item-${i}.json`] = val({ index: i })
    }
    const unit = await makeUnit(
      { ...baseManifest, id: 'demo.bulk-registry', version: '1.0.0', kind: 'datapack', ir: '^1' },
      files,
    )
    const outcomes = await h.control.load({ form: 'builtin', source: { files: unit } })
    expect(outcomes).toMatchObject([{ status: 'loaded', id: 'demo.bulk-registry' }])
    const reg = h.root.get('sample:entries') as Registry<unknown>
    expect(reg.ids().length).toBeGreaterThanOrEqual(count)
    expect(reg.get('bulk:item-0')).toEqual({ index: 0 })
    expect(reg.get(`bulk:item-${count - 1}`)).toEqual({ index: count - 1 })
  })
})

describe('H-16: JCS 与 Script IR 深度嵌套防栈溢出', () => {
  it('canonicalize 拒绝超深嵌套对象并抛出 RangeError，合法深度正常规范化', () => {
    let deep: Record<string, unknown> = { leaf: 1 }
    for (let i = 0; i < MAX_JCS_DEPTH + 10; i++) deep = { nested: deep }
    expect(() => canonicalize(deep)).toThrow(RangeError)

    let ok: Record<string, unknown> = { b: 2, a: 1 }
    for (let i = 0; i < 40; i++) ok = { next: ok }
    expect(canonicalize(ok)).toContain('"a":1,"b":2')
  })

  it('validateIr 拒绝指令参数中超深嵌套的非条件对象而不发生栈溢出', () => {
    let deepParams: Record<string, unknown> = { leaf: true }
    for (let i = 0; i < 90; i++) deepParams = { next: deepParams }
    const res = validateIr({
      version: 1,
      entry: 'start',
      nodes: {
        start: {
          instructions: [{ op: 'demo:custom', args: { payload: deepParams } }],
        },
      },
      edges: [],
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('GUARD_BUDGET_EXCEEDED')
  })
})

describe('H-17: Hotfix 下载分片进度不触发全局 emitUiChange 风暴', () => {
  it('下载期间多次分片回调仅发 emitProgress，不调用 emitUiChange；阶段切换才调用 emitUiChange', async () => {
    const unitFiles = await makeUnit(
      { ...baseManifest, id: 'hotfix.p3', version: '1.0.0', kind: 'datapack', ir: '^1' },
      { 'data/sample/entries/hf/p3.json': val({ ok: true }) },
    )
    const zipBytes = writeZip(unitFiles)
    const zipHash = await sha256(zipBytes)

    let progressEvents = 0
    let uiChangeEvents = 0
    let uiChangesDuringChunks = 0
    let chunkPhase = false
    let tickMs = 1_700_000_000_000

    const mgr = createHotfixManager({
      allowLoopbackHttp: false,
      now: () => { tickMs += 200; return tickMs },
      sleep: async () => {},
      hasActiveRoute: () => true,
      activeBaseUrl: () => 'https://cdn.example.test',
      resolveEndpoint: (_id, explicitBase, explicitPath) => ({
        url: explicitBase ? `${explicitBase}${explicitPath ?? ''}` : 'https://cdn.example.test/v1/hotfix/manifest',
        origin: 'https://cdn.example.test',
        headers: {},
        timeoutMs: 5_000,
      }),
      sendPublic: async (_req: OnlineWireRequest): Promise<OnlineWireResponse> => ({
        status: 200,
        headers: { 'x-api-version': '1' },
        body: {
          format: 1,
          releaseId: 'rel-p3',
          publishedAt: 1_700_000_000_000,
          packages: [{
            id: 'hotfix.p3',
            version: '1.0.0',
            kind: 'datapack',
            url: 'https://cdn.example.test/packs/hotfix-p3.zip',
            sha256: zipHash,
            size: zipBytes.byteLength,
          }],
        },
      }),
      downloadArtifact: async (_req, onProgress) => {
        chunkPhase = true
        for (let i = 1; i <= 20; i++) {
          onProgress?.({ receivedBytes: Math.floor((zipBytes.byteLength * i) / 20), totalBytes: zipBytes.byteLength })
        }
        chunkPhase = false
        return {
          kind: 'bytes' as const,
          bytes: zipBytes,
          sha256: zipHash,
          size: zipBytes.byteLength,
          url: 'https://cdn.example.test/packs/hotfix-p3.zip',
        }
      },
      installHotfixPack: async (_pkg, _source, unitIds) => unitIds.map((id) => ({ status: 'loaded' as const, id })),
      emitProgress: () => { progressEvents++ },
      emitUiChange: () => {
        uiChangeEvents++
        if (chunkPhase) uiChangesDuringChunks++
      },
    })

    await mgr.service.check({ skipSigningList: true })
    const beforeApplyUi = uiChangeEvents
    const beforeApplyProgress = progressEvents
    const applyRes = await mgr.service.apply()
    expect(applyRes.applied).toEqual(['hotfix.p3'])
    expect(applyRes.failed).toEqual([])
    expect(uiChangesDuringChunks).toBe(0)
    // 20 次分片进度全推给 emitProgress，而 emitUiChange 只在少量阶段切换时触发
    expect(progressEvents - beforeApplyProgress).toBeGreaterThanOrEqual(20)
    expect(uiChangeEvents - beforeApplyUi).toBeLessThanOrEqual(6)
    expect(uiChangeEvents - beforeApplyUi).toBeGreaterThanOrEqual(3)
    mgr.dispose()
  })
})

describe('H-18: Collection、Growth 与 Stage 热路径冗余开销消除', () => {
  it('Collection quests.read(id) 在默认 builtinTracker 下仅评估目标任务一次（O(1)）', () => {
    const flags = createFlags()
    flags.apply({ flag: 'demo:allow', op: 'set', value: true })
    const questIds = Array.from({ length: 50 }, (_, i) => `demo:q${i}`)
    let completionCalls = 0

    const logic = createCollectionLogic({
      entries: { ids: () => [], get: () => undefined },
      quests: {
        ids: () => questIds,
        get: (id) => questIds.includes(id)
          ? { title: id, when: { flag: 'demo:allow', op: 'eq', value: true }, state: `${id}.state` }
          : undefined,
      },
      products: { ids: () => [], get: () => undefined },
      flags: () => flags,
      owners: () => new Set(['demo']),
      resolveCompletion: () => {
        completionCalls++
        return { eligible: true }
      },
      resolvePrice: (input) => ({ price: input.price }),
      completed: () => {},
      purchased: () => {},
      tracker: () => builtinTracker,
    })

    const single = logic.quests.read('demo:q25')
    expect(single.id).toBe('demo:q25')
    expect(single.eligible).toBe(true)
    expect(completionCalls).toBe(1)
  })

  it('Growth stats.enhance 向公式／上限／消耗传递只读冻结属性表快照且不污染源表', () => {
    const flags = createFlags()
    flags.apply({ flag: 'demo:hero.lv', op: 'set', value: 1 })
    flags.apply({ flag: 'demo:stone', op: 'set', value: 10 })
    const sourceTable: GrowthTable = {
      levels: {
        '1': { stats: { atk: 10 } },
        '2': { stats: { atk: 20 }, cost: [{ item: 'demo:stone', count: 3 }] },
      },
    }
    const seenTables: GrowthTable[] = []

    const logic = createGrowthLogic({
      profiles: {
        ids: () => ['demo:hero'],
        get: (id) => id === 'demo:hero' ? { level: 'demo:hero.lv', table: 'demo:table' } : undefined,
      },
      tables: {
        get: (id) => id === 'demo:table' ? sourceTable : undefined,
      },
      items: {
        ids: () => ['demo:stone'],
        get: (id) => id === 'demo:stone' ? { name: '强化石', count: 'demo:stone' } : undefined,
      },
      awakenings: { ids: () => [], get: () => undefined },
      units: () => [],
      skillUps: { ids: () => [], get: () => undefined },
      equipments: { ids: () => [], get: () => undefined },
      flags: () => flags,
      owners: () => new Set(['demo']),
      formula: () => ({
        name: 'table',
        impl: {
          calculate(input) {
            seenTables.push(input.table)
            expect(Object.isFrozen(input.table)).toBe(true)
            expect(Object.isFrozen(input.table.levels)).toBe(true)
            return tableFormula.calculate(input)
          },
        },
      }),
      resolveCap: (input) => {
        seenTables.push(input.table)
        expect(Object.isFrozen(input.table)).toBe(true)
        return defaultCap(input)
      },
      resolveCost: (input) => {
        seenTables.push(input.table)
        expect(Object.isFrozen(input.table)).toBe(true)
        return defaultCost(input)
      },
      enhanced: () => {},
      awakened: () => {},
    })

    const next = logic.stats.enhance('demo:hero')
    expect(next.level).toBe(2)
    expect(next.stats).toEqual({ atk: 20 })
    expect(flags.get('demo:stone')).toBe(7)
    // 同一次 enhance 内复用冻结快照，且源表对象未被冻结污染
    expect(seenTables.length).toBeGreaterThanOrEqual(4)
    expect(seenTables.every((t) => t === seenTables[0])).toBe(true)
    expect(Object.isFrozen(sourceTable)).toBe(false)
  })

  it('StageDirector 调整立绘 layer 时优先调用 reparent 复用句柄（零 unmount），缺省时回退 unmount+mount', async () => {
    interface TrackHandle extends StageHandle { layer: string; asset: string; alive: boolean }

    const runWith = async (withReparent: boolean) => {
      let mountCount = 0
      let unmountCount = 0
      let reparentCount = 0
      const handles: TrackHandle[] = []
      const scene: StageScene = {
        layer: (kind, order) => `${kind}:${order}`,
        camera: async (_state: CameraState) => {},
        screen: () => {},
        dispose: () => {},
      }
      const compositor: StageCompositor = { backend: 'canvas', mount: async () => scene }
      const castRenderer: StageCastRenderer = {
        backend: 'canvas',
        kinds: ['image'],
        mount(layer, view) {
          mountCount++
          const h: TrackHandle = { opacity: 1, layer: layer as string, asset: view.asset, alive: true }
          handles.push(h)
          return h
        },
        update(h, view) { (h as TrackHandle).asset = view.asset },
        ...(withReparent ? {
          reparent(h: StageHandle, layer: unknown) {
            reparentCount++
            ;(h as TrackHandle).layer = layer as string
          },
        } : {}),
        unmount(h) {
          unmountCount++
          ;(h as TrackHandle).alive = false
        },
      }
      const bgRenderer: StageBackgroundRenderer = {
        backend: 'canvas',
        kinds: ['image'],
        mount: () => ({ opacity: 1 }),
        update: () => {},
        unmount: () => {},
      }
      const deps: DirectorDeps = {
        reduceShake: () => false,
        root: () => 'root',
        compositor: () => compositor,
        bgRenderers: () => [bgRenderer],
        castRenderers: () => [castRenderer],
        transition: (name) => (BUILTIN_TRANSITIONS as unknown as Record<string, never>)[name],
        acquire: async (vpath) => ({ value: { vpath }, release: () => {} }),
        resolveEffect: { run: (q, impl) => impl(q) },
        resolveComposition: { run: (items, impl) => impl(items) },
        onTransition: () => {},
        onCastChange: () => {},
        warn: () => {},
      }
      const director = new StageDirector(deps)
      await director.applyCast({ id: 'hero', action: 'show', asset: 'assets/demo/image/hero.png', layer: 1 })
      await director.applyCast({ id: 'rival', action: 'show', asset: 'assets/demo/image/rival.png', layer: 2 })
      await director.applyCast({ id: 'hero', action: 'move', layer: 5 })
      return { mountCount, unmountCount, reparentCount, handles }
    }

    const fast = await runWith(true)
    expect(fast.mountCount).toBe(2)
    expect(fast.unmountCount).toBe(0)
    expect(fast.reparentCount).toBe(2)
    expect(fast.handles[0]!.layer).toBe('cast:1')
    expect(fast.handles[1]!.layer).toBe('cast:0')
    expect(fast.handles[0]!.alive).toBe(true)
    expect(fast.handles[1]!.alive).toBe(true)

    const fallback = await runWith(false)
    expect(fallback.mountCount).toBe(4)
    expect(fallback.unmountCount).toBe(2)
    expect(fallback.reparentCount).toBe(0)
    expect(fallback.handles.filter((h) => h.alive).map((h) => `${h.asset}@${h.layer}`).sort()).toEqual([
      'assets/demo/image/hero.png@cast:1',
      'assets/demo/image/rival.png@cast:0',
    ])
  })
})
