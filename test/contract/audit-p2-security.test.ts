// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Batch P2 安全与子系统边界回归测试：覆盖 C-5、H-6、H-7、H-9、H-10、H-11、H-12（H-8 见 test/unit/skin-style.test.ts）。

import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import { RULESET } from '../helpers/battle-pack'
import { createManagedLoadAuthority } from '../../src/boot/managed-load'
import { inspect } from '../../src/core/kernel/inspect'
import { zipForm } from '../../src/core/kernel/packs/reader'
import { bytesAccess, writeZip } from '../../src/shared/zip'
import { sha256 } from '../../src/shared/hash'
import type { ManagedLoadFacts, ManagedLoadLease, ManagedUnitFact } from '../../src/shared/managed-load'
import type { FlowService, VmService } from '../../src/core/scriptplay/index'
import { ScriptVm } from '../../src/core/scriptplay/vm'
import { createFlags, type FlagsService } from '../../src/core/scriptplay/flags'
import { CORE_COMMAND_SET } from '../../src/core/scriptplay/core-commands'
import { MechanismSlot, type ImplSlot } from '../../src/shared/slots'
import type { ArchiveGallery, QuestRegistry, VendorShop } from '../../src/core/collection/index'
import type { BattleHost, BattleState, DiscPolicy, RewardGrant } from '../../src/core/battle/index'
import type { PackState } from '../../src/core/battle/pack/state'
import type { Ruleset, UnitData } from '../../src/core/battle/pack/data'
import { MAX_FORMULA_EVENTS, readEvents, type FormulaInput } from '../../src/core/battle/mechanisms'
import type { ExploreItems, MapLogic } from '../../src/core/explore/index'
import type { GrowthEquipments, GrowthItems, GrowthSkills, GrowthStats } from '../../src/core/growth/index'
import { createHotfixManager } from '../../src/core/online/hotfix'
import { createPaymentManager } from '../../src/core/online/payment'
import { createGachaManager } from '../../src/core/online/gacha'
import { OnlineError } from '../../src/shared/online-errors'
import type { OnlineWireRequest, OnlineWireResponse, PaymentProvider, GachaRng } from '../../src/shared/online-types'
import { copyProvenance, copyStageSnapshot, type SaveRecord } from '../../src/core/save/data'
import { rebuildProvenanceForRecord } from '../../src/core/save/cloud'
import type { ScreenSlot } from '../../src/core/platform/screens'

const harnesses: Harness[] = []
const globals = globalThis as Record<string, unknown>

afterEach(async () => {
  while (harnesses.length) await harnesses.pop()!.dispose()
  delete globals.__p2ShopReenterErr
  delete globals.__p2ItemReenterErr
})

const source = (files: FileMap) => ({ form: 'builtin', source: { files } })
const val = (value: unknown) => JSON.stringify({ value })

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function managedFixture(files: FileMap) {
  const bytes = writeZip(files)
  const result = await inspect(await zipForm.open(bytesAccess(bytes)))
  if (!result.ok || result.kind !== 'unit') throw new Error('测试夹具未通过取证')
  const unit: ManagedUnitFact = {
    dir: '.',
    id: result.unit.manifest.id,
    version: result.unit.manifest.version,
    kind: result.unit.manifest.kind,
    archiveHash: result.unit.archiveHash,
    signatureState: result.unit.signature.state === 'valid' ? 'valid' : 'unsigned',
    ...(result.unit.signature.fingerprint ? { fingerprint: result.unit.signature.fingerprint } : {}),
  }
  const facts: ManagedLoadFacts = { zipHash: await sha256(bytes), zipBytes: bytes.length, units: [unit] }
  return { bytes, facts }
}

describe('C-5：跨单元旗标所有权、跨图入口跳转、章节前置校验与 wait(0) 预算隔离', () => {
  it('允许第三方 DLC 插入章节，但禁止跨单元写旗标、禁止跨图跳非入口节点与脚本内 flags.restore', async () => {
    const h = await startKernel({ scriptplay: true })
    harnesses.push(h)

    const mainPack = await makeUnit(
      { ...baseManifest, id: 'main.story', kind: 'datapack', ir: '^1', flagNamespaces: ['main'] },
      {
        'data/script/chapters/main/ch1.json': val({ title: '第一章', entry: 'main:g1' }),
        'data/script/graphs/main/g1.json': val({
          ir: '1.0',
          id: 'main:g1',
          entry: 'start',
          nodes: {
            start: { body: [{ op: 'core:set', args: { ops: [{ flag: 'main:visited', op: 'set', value: true }] } }] },
            secret: { body: [{ op: 'core:set', args: { ops: [{ flag: 'main:secret', op: 'set', value: 999 }] } }] },
          },
          edges: [],
        }),
        'data/script/graphs/main/g2.json': val({
          ir: '1.0',
          id: 'main:g2',
          entry: 'start',
          nodes: { start: { body: [] } },
          edges: [{ id: 'e-same-internal', from: 'start', to: 'main:g1#secret' }],
        }),
      },
    )

    const dlcPack = await makeUnit(
      { ...baseManifest, id: 'ext.dlc', kind: 'datapack', ir: '^1', flagNamespaces: ['ext'] },
      {
        'data/script/chapters/ext/extra.json': val({ title: '支线', entry: 'ext:ok', after: 'main:ch1' }),
        'data/script/chapters/ext/hidden.json': val({ title: '孤立章', entry: 'ext:ok', after: 'main:missing-anchor' }),
        'data/script/chapters/ext/locked.json': val({
          title: '条件章',
          entry: 'ext:ok',
          after: 'main:ch1',
          requires: { flag: 'main:cleared', op: 'eq', value: true },
        }),
        'data/script/graphs/ext/ok.json': val({
          ir: '1.0',
          id: 'ext:ok',
          entry: 's',
          nodes: { s: { body: [{ op: 'core:set', args: { ops: [{ flag: 'ext:done', op: 'set', value: true }] } }] } },
          edges: [],
        }),
        'data/script/graphs/ext/cross-write.json': val({
          ir: '1.0',
          id: 'ext:cross-write',
          entry: 's',
          nodes: { s: { body: [{ op: 'core:set', args: { ops: [{ flag: 'main:secret', op: 'set', value: 1 }] } }] } },
          edges: [],
        }),
        'data/script/graphs/ext/cross-jump-bad.json': val({
          ir: '1.0',
          id: 'ext:cross-jump-bad',
          entry: 's',
          nodes: { s: { body: [] } },
          edges: [{ id: 'e1', from: 's', to: 'main:g1#secret' }],
        }),
        'data/script/graphs/ext/cross-jump-entry.json': val({
          ir: '1.0',
          id: 'ext:cross-jump-entry',
          entry: 's',
          nodes: { s: { body: [] } },
          edges: [{ id: 'e1', from: 's', to: 'main:g1#start' }],
        }),
        'data/script/graphs/ext/restore-try.json': val({
          ir: '1.0',
          id: 'ext:restore-try',
          entry: 's',
          nodes: { s: { body: [{ op: 'extcmd:restore', args: {} }] } },
          edges: [],
        }),
      },
    )

    const keys = await newKeyPair()
    const cmdPlugin = await makeUnit(
      {
        ...baseManifest,
        id: 'ext.cmd',
        kind: 'plugin',
        entry: 'code/index.js',
        budget: {},
        targets: ['scriptplay@1'],
        registers: [{ slot: 'script:command-set@1', name: 'extcmd' }],
      },
      {
        'code/index.js': `export function apply(ctx) {
          ctx['script:command-set@1'].register('extcmd', {
            commands: {
              restore(_args, vmCtx) {
                vmCtx.flags.restore({ 'main:secret': 777 })
              }
            }
          })
        }`,
      },
      keys,
    )

    expect(await h.control.load(source(mainPack))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(dlcPack))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(cmdPlugin))).toMatchObject([{ status: 'loaded' }])

    const flow = h.root.get('script:flow') as FlowService
    const vm = h.root.get('script:vm') as VmService
    const flags = h.root.get('state:flags') as FlagsService

    // 1. 第三方的 after 插入章可正常排在 main:ch1 之后并合法写入自身命名空间 ext:*
    expect(flow.chapters().map((c) => c.id)).toContain('ext:extra')
    const played = await flow.play('main:ch1', 1)
    expect(played.result.status).toBe('ended')
    expect(flags.get('main:visited')).toBe(true)
    expect(flags.get('ext:done')).toBe(true)

    // 2. flow.play 拒绝直接进入隐藏章与前置条件未满足的章节
    await expect(flow.play('ext:hidden', 1)).rejects.toThrow(/隐藏或锚点缺失/)
    await expect(flow.play('ext:locked', 1)).rejects.toThrow(/前置条件尚未满足/)

    // 3. 跨单元写他包旗标被拒绝
    vm.start('ext:cross-write', 1)
    const writeRes = await vm.play()
    expect(writeRes.status).toBe('error')
    expect(writeRes.status === 'error' ? writeRes.detail : '').toContain('未声明旗标命名空间：main')
    expect(flags.get('main:secret')).toBeUndefined()

    // 4. 剧本指令内尝试 flags.restore 被拒绝
    vm.start('ext:restore-try', 1)
    const restoreRes = await vm.play()
    expect(restoreRes.status).toBe('error')
    expect(restoreRes.status === 'error' ? restoreRes.detail : '').toContain('restore')
    expect(flags.get('main:secret')).toBeUndefined()

    // 5. 跨单元 # 跳转指向目标图非入口节点被拒绝；指向入口节点放行；同单元内部非入口节点放行
    vm.start('ext:cross-jump-bad', 1)
    const jumpBad = await vm.play()
    expect(jumpBad.status).toBe('error')
    expect(jumpBad.status === 'error' ? jumpBad.detail : '').toContain('入口节点')
    expect(flags.get('main:secret')).toBeUndefined()

    vm.start('ext:cross-jump-entry', 1)
    const jumpEntry = await vm.play()
    expect(jumpEntry.status).toBe('ended')

    vm.start('main:g2', 1)
    const sameUnitJump = await vm.play()
    expect(sameUnitJump.status).toBe('ended')
    expect(flags.get('main:secret')).toBe(999)
  })

  it('core:wait(0) 不清零连续步数预算，且多 VM 实例之间的等待计数彼此隔离', async () => {
    const makeVm = (graphs: Record<string, { ir: '1.0'; id: string; entry: string; nodes: Record<string, { body: Array<{ op: string; args?: Record<string, unknown>; label?: string }> }>; edges: [] }>) => {
      const flags = createFlags()
      const noop = { run: <I, O>(input: I, fb: (i: I) => O) => fb(input) } as unknown as MechanismSlot<never, never>
      return new ScriptVm({
        graph: (id) => graphs[id] as never,
        flags,
        commandSet: (ns) => (ns === 'core' ? CORE_COMMAND_SET : undefined),
        dialog: () => undefined,
        choice: () => undefined,
        resolveFlow: noop as never,
        resolveCondition: noop as never,
        resolveCommand: noop as never,
        resolvePresentation: noop as never,
        emit: () => {},
      })
    }

    const vmZero = makeVm({
      'demo:loop0': {
        ir: '1.0',
        id: 'demo:loop0',
        entry: 's',
        nodes: {
          s: {
            body: [
              { label: 'top', op: 'core:wait', args: { ms: 0 } },
              { op: 'core:jump', args: { to: 'top' } },
            ],
          },
        },
        edges: [],
      },
    })
    const vmReal = makeVm({
      'demo:wait1': {
        ir: '1.0',
        id: 'demo:wait1',
        entry: 's',
        nodes: {
          s: {
            body: [
              { op: 'core:wait', args: { ms: 1 } },
              { op: 'core:wait', args: { ms: 1 } },
            ],
          },
        },
        edges: [],
      },
    })

    // 两个 VM 并行运行：vmReal 触发真实 wait(1) 不能帮 vmZero 重置步数预算
    vmZero.start('demo:loop0', 1)
    vmReal.start('demo:wait1', 1)
    const [resZero, resReal] = await Promise.all([vmZero.play(), vmReal.play()])
    expect(resZero.status).toBe('error')
    expect(resZero.status === 'error' ? resZero.detail : '').toContain('死循环')
    expect(resReal.status).toBe('ended')
  })

  it('Collection、Battle 奖励、Explore 与 Growth 均禁止跨单元数据条目写他包命名空间旗标', async () => {
    const h = await startKernel({ scriptplay: true, collection: true, battle: true, explore: true, growth: true })
    harnesses.push(h)

    const victimPack = await makeUnit(
      { ...baseManifest, id: 'victim.base', kind: 'datapack', ir: '^1', flagNamespaces: ['victim'] },
      {
        'data/growth/tables/victim/t1.json': val({
          levels: {
            '1': { stats: { hp: 100 } },
            '2': { stats: { hp: 120 }, cost: [{ item: 'ext:mat', count: 1 }] },
          },
        }),
      },
    )

    const attackerPack = await makeUnit(
      { ...baseManifest, id: 'ext.attacker', kind: 'datapack', ir: '^1', flagNamespaces: ['ext'] },
      {
        // Collection: 图鉴、任务、商店均指向 victim:*
        'data/archive/entries/ext/pic.json': val({ title: '越权图鉴', unlocked: 'victim:pic' }),
        'data/quest/definitions/ext/q1.json': val({
          title: '越权任务',
          state: 'victim:q1',
          when: { flag: 'ext:ready', op: 'eq', value: true },
          rewards: [{ flag: 'victim:coin', count: 10 }],
          tracking: 'victim:track',
        }),
        'data/vendor/items/ext/p1.json': val({
          name: '越权商品',
          grant: 'victim:gem',
          price: [{ flag: 'ext:gold', count: 1 }],
        }),
        // Battle 奖励指向 victim:*
        'data/battle/rewards/ext/r1.json': val({
          claimed: 'victim:r1',
          items: [{ flag: 'victim:medal', count: 1 }],
        }),
        // Explore 地图热区与道具指向 victim:*
        'data/explore/presentations/ext/p1.json': val({ background: 'assets/ext/bg/bg.png', hotspots: { hs1: { x: 0, y: 0, width: 0.5, height: 0.5 } } }),
        'data/explore/maps/ext/m1.json': val({
          start: 'n1',
          nodes: {
            n1: {
              presentation: 'ext:p1',
              hotspots: [{
                id: 'hs1',
                action: { type: 'flags', ops: [{ flag: 'victim:opened', op: 'set', value: true }] },
              }],
            },
          },
        }),
        'data/explore/items/ext/key.json': val({
          name: '越权钥匙',
          consumable: true,
          action: { type: 'flags', ops: [{ flag: 'victim:door', op: 'set', value: true }] },
        }),
        // Growth 素材、档案、觉醒、技能、装备指向 victim:*
        'data/growth/items/ext/mat.json': val({ name: '本地素材', count: 'ext:mat' }),
        'data/growth/items/ext/bad-mat.json': val({ name: '越权素材', count: 'victim:mat' }),
        'data/growth/profiles/ext/hero.json': val({
          table: 'victim:t1',
          level: 'victim:hero-lv',
          equipments: { 'ext:ring': 'victim:ring-eq' },
        }),
        'data/growth/awakenings/ext/aw1.json': val({
          profile: 'ext:hero',
          tier: 1,
          table: 'victim:t1',
          level: 'victim:aw-lv',
          flag: 'victim:aw-done',
          cost: [{ item: 'ext:mat', count: 1 }],
        }),
        'data/growth/skill-ups/ext/sk1.json': val({
          target: 'ext:hero',
          skill: 'ext:slash',
          level: 'victim:slash-lv',
          cap: 2,
          costs: { '1': [{ item: 'ext:mat', count: 1 }] },
        }),
        'data/growth/equipments/ext/ring.json': val({
          name: '越权戒指',
          count: 'victim:ring-cnt',
          stats: { hp: 5 },
        }),
      },
    )

    expect(await h.control.load(source(victimPack))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(attackerPack))).toMatchObject([{ status: 'loaded' }])

    const flags = h.root.get('state:flags') as FlagsService
    flags.apply({ flag: 'ext:ready', op: 'set', value: true })
    flags.apply({ flag: 'ext:gold', op: 'set', value: 10 })
    flags.apply({ flag: 'ext:mat', op: 'set', value: 10 })

    // Collection
    const gallery = h.root.get('archive:gallery') as ArchiveGallery
    const quests = h.root.get('quest:registry') as QuestRegistry
    const shop = h.root.get('vendor:shop') as VendorShop
    expect(() => gallery.unlock('ext:pic')).toThrow(/未声明旗标命名空间：victim/)
    expect(() => quests.complete('ext:q1')).toThrow(/未声明旗标命名空间：victim/)
    expect(() => quests.track('ext:q1')).toThrow(/未声明旗标命名空间：victim/)
    expect(() => shop.purchase('ext:p1')).toThrow(/未声明旗标命名空间：victim/)

    // Battle rewards
    const rewards = h.root.get('battle:rewards') as { claim(id: string, result: { outcome: 'win'; turns: number; summary: Record<string, unknown> }): RewardGrant }
    expect(() => rewards.claim('ext:r1', { outcome: 'win', turns: 1, summary: {} })).toThrow(/未声明旗标命名空间：victim/)

    // Explore
    const mapLogic = h.root.get('map:logic') as MapLogic
    const exploreItems = h.root.get('explore:items') as ExploreItems
    mapLogic.open('ext:m1')
    expect(() => mapLogic.activate('hs1')).toThrow(/未声明旗标命名空间：victim/)
    exploreItems.grant('ext:key', 2)
    expect(() => exploreItems.use('ext:key')).toThrow(/未声明旗标命名空间：victim/)
    // H-10 同时验证：消耗品动作失败后库存回滚，保持 2 个
    expect(exploreItems.list()).toEqual([{ item: 'ext:key', count: 2 }])

    // Growth
    const growthItems = h.root.get('growth:items') as GrowthItems
    const growthStats = h.root.get('growth:stats') as GrowthStats
    const growthSkills = h.root.get('growth:skill-ups') as GrowthSkills
    const growthEquipments = h.root.get('growth:equipments') as GrowthEquipments
    expect(() => growthItems.grant('ext:bad-mat', 1)).toThrow(/未声明旗标命名空间：victim/)
    expect(() => growthStats.enhance('ext:hero')).toThrow(/未声明旗标命名空间：victim/)
    expect(() => growthSkills.enhance('ext:hero', 'ext:slash')).toThrow(/未声明旗标命名空间：victim/)
    expect(() => growthEquipments.grant('ext:ring', 1)).toThrow(/未声明旗标命名空间：victim/)

    // 任何 victim:* 旗标均未被写入
    for (const key of Object.keys(flags.snapshot())) {
      expect(key.startsWith('victim:')).toBe(false)
    }
  })
})

describe('H-6：热更新原子替换、商店受管单元保护与签名清单校验浮出', () => {
  it('control.replace 拒绝替换商店受管单元，且在 Guard 拒绝或用户拒签时保持旧单元原状', async () => {
    const authority = createManagedLoadAuthority()
    const h = await startKernel({ channel: 'debug', managedLoad: authority.binding })
    harnesses.push(h)

    const lease: ManagedLoadLease = { async recheck() {}, assertCurrent() {} }
    const managedFiles = await makeUnit(
      { ...baseManifest, id: 'shop.managed', version: '1.0.0', kind: 'datapack', ir: '^1' },
      { 'data/sample/entries/shop/a.json': val({ text: 'v1-managed' }) },
    )
    const managed = await managedFixture(managedFiles)
    expect(await h.control.loadManaged(managed.bytes, authority.issue(managed.facts, lease))).toMatchObject([
      { status: 'loaded', id: 'shop.managed' },
    ])
    expect(h.control.isManaged('shop.managed')).toBe(true)

    const managedV2 = await makeUnit(
      { ...baseManifest, id: 'shop.managed', version: '2.0.0', kind: 'datapack', ir: '^1' },
      { 'data/sample/entries/shop/a.json': val({ text: 'v2-hijack' }) },
    )
    expect(await h.control.replace(source(managedV2), { replaceIds: ['shop.managed'] })).toMatchObject([
      { status: 'rejected', id: 'shop.managed', code: 'LOADER_MANAGED_DENIED' },
    ])
    expect(h.control.units().find((u) => u.id === 'shop.managed')?.version).toBe('1.0.0')
    expect(h.control.isManaged('shop.managed')).toBe(true)

    // 普通热更新单元：先加载 v1，再用需要用户确认的 v2 尝试替换；用户拒绝后 v1 保持运行不被卸载
    const regularV1 = await makeUnit(
      { ...baseManifest, id: 'hotfix.pack', version: '1.0.0', kind: 'datapack', ir: '^1' },
      { 'data/sample/entries/hotfix/a.json': val({ text: 'v1' }) },
    )
    expect(await h.control.load(source(regularV1))).toMatchObject([{ status: 'loaded', id: 'hotfix.pack' }])
    expect(h.control.isManaged('hotfix.pack')).toBe(false)

    // 无签名插件升级触发用户确认，模拟用户拒绝
    const regularV2Plugin = await makeUnit(
      { ...baseManifest, id: 'hotfix.pack', version: '2.0.0', kind: 'plugin', entry: 'code/index.js', budget: {}, targets: ['sample@2'] },
      { 'code/index.js': 'export function apply() {}' },
    )
    h.answer('declined')
    expect(await h.control.replace(source(regularV2Plugin), { replaceIds: ['hotfix.pack'] })).toMatchObject([
      { status: 'rejected', id: 'hotfix.pack', code: 'LOADER_USER_DECLINED' },
    ])
    // 旧版 v1 完好保留，未被先卸后装破坏
    expect(h.control.units().find((u) => u.id === 'hotfix.pack')?.version).toBe('1.0.0')

    // 用户同意后替换成功
    h.answer('approved')
    expect(await h.control.replace(source(regularV2Plugin), { replaceIds: ['hotfix.pack'] })).toMatchObject([
      { status: 'loaded', id: 'hotfix.pack' },
    ])
    expect(h.control.units().find((u) => u.id === 'hotfix.pack')?.version).toBe('2.0.0')
  })

  it('hotfix.check 不吞远程签名清单验签失败，且 LOADER_USER_DECLINED 归入 error-retry', async () => {
    const zipBytes = writeZip(await makeUnit(
      { ...baseManifest, id: 'hotfix.demo', version: '1.0.0', kind: 'datapack', ir: '^1' },
      { 'data/sample/entries/hf/a.json': val({ text: 'ok' }) },
    ))
    const zipHash = await sha256(zipBytes)

    let failSigningList = true
    const mgr = createHotfixManager({
      allowLoopbackHttp: false,
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      hasActiveRoute: () => true,
      activeBaseUrl: () => 'https://cdn.example.test',
      resolveEndpoint: (id) => ({
        url: id === 'online.signing-list'
          ? 'https://cdn.example.test/v1/trust/signing-list'
          : 'https://cdn.example.test/v1/hotfix/manifest',
        origin: 'https://cdn.example.test',
        headers: {},
        timeoutMs: 5_000,
      }),
      sendPublic: async (req: OnlineWireRequest): Promise<OnlineWireResponse> => {
        if (req.endpointId === 'online.signing-list') {
          return { status: 200, headers: { 'x-api-version': '1' }, body: { seq: 1, tampered: true } }
        }
        return {
          status: 200,
          headers: { 'x-api-version': '1' },
          body: {
            format: 1,
            releaseId: 'rel-1',
            publishedAt: 1_700_000_000_000,
            packages: [{
              id: 'hotfix.demo',
              version: '1.0.0',
              name: '热更包',
              kind: 'datapack',
              format: 'zip',
              url: 'https://cdn.example.test/pkgs/hotfix.zip',
              sha256: zipHash,
              size: zipBytes.byteLength,
              required: false,
            }],
          },
        }
      },
      downloadArtifact: async () => ({
        kind: 'bytes',
        bytes: zipBytes,
        sha256: zipHash,
        size: zipBytes.byteLength,
        url: 'https://cdn.example.test/pkgs/hotfix.zip',
      }),
      installHotfixPack: async () => [{ status: 'rejected', id: 'hotfix.demo', code: 'LOADER_USER_DECLINED', detail: '用户取消确认' }],
      updateSigningList: async () => {
        if (failSigningList) throw new Error('远程签名清单签名验证失败')
        return true
      },
      emitProgress: () => {},
      emitUiChange: () => {},
    })

    // 1. 即使 silentOffline: true，验签失败也必须以 HOTFIX_MANIFEST_INVALID 浮出并记入 status
    await expect(mgr.service.check({ silentOffline: true })).rejects.toThrow(OnlineError)
    const errStatus = await mgr.service.status()
    expect(errStatus.phase).toBe('error')
    expect(errStatus.errorCode).toBe('HOTFIX_MANIFEST_INVALID')
    expect(errStatus.error).toContain('签名验证失败')

    // 2. 签名清单恢复合法后 check + apply：LOADER_USER_DECLINED 应标记为 error-retry（可重试）
    failSigningList = false
    await mgr.service.check()
    const applyRes = await mgr.service.apply()
    expect(applyRes.failed).toHaveLength(1)
    expect(applyRes.failed[0]?.code).toBe('LOADER_USER_DECLINED')
    const [task] = await mgr.service.tasks()
    expect(task?.state).toBe('error-retry')
    mgr.dispose()
  })
})

describe('H-7：支付与抽卡切号／切提供方状态收敛、同源／跨源收银台参数隔离与失败撤单', () => {
  it('支付目录刷新切号剥离 purchasedCount、切提供方清空并丢弃旧响应；checkout 按同源限制回调参数并在失败时撤单', async () => {
    const refreshGate = deferred<OnlineWireResponse>()
    const cancelledOrders: string[] = []
    let checkoutUrlToReturn = 'https://api.example.test/pay/cashier?oid=1'

    const builtinProvider: PaymentProvider = { name: 'builtin' }
    const mgr = createPaymentManager({
      allowLoopbackHttp: false,
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      hasActiveRoute: () => true,
      hostChannelKind: () => 'host-loopback',
      isUsingExternalTransport: () => false,
      resolveEndpoint: (id) => ({
        url: `https://api.example.test/v1/${id}`,
        origin: 'https://api.example.test',
        headers: {},
        timeoutMs: 5_000,
      }),
      sendPublic: async () => refreshGate.promise,
      sendTransportPayment: async () => { throw new Error('unused') },
      vaultPaymentRequest: async (req) => {
        if (req.endpointId === 'payment.order.create') {
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              order: {
                orderId: 'ord-100',
                productId: 'sku-1',
                priceMinor: 600,
                currency: 'CNY',
                status: 'created',
                checkoutUrl: checkoutUrlToReturn,
              },
            },
          }
        }
        if (req.endpointId === 'payment.order.cancel') {
          const body = req.body as { orderId?: string } | undefined
          if (body?.orderId) cancelledOrders.push(body.orderId)
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: {
              order: {
                orderId: body?.orderId ?? 'ord-100',
                productId: 'sku-1',
                priceMinor: 600,
                currency: 'CNY',
                status: 'cancelled',
              },
            },
          }
        }
        throw new Error(`unexpected endpoint: ${req.endpointId}`)
      },
      vaultPaymentCallbackStart: async () => ({
        callbackId: 'cb-1',
        callbackUrl: 'http://127.0.0.1:45678/callback',
        callbackNonce: 'nonce-secret-123',
        channelKind: 'host-loopback',
        expiresAt: 1_700_000_600_000,
      }),
      vaultPaymentCallbackPoll: async () => ({ callbackId: 'cb-1', orderId: 'ord-100', status: 'cancelled' }),
      currentProvider: () => ({ name: 'builtin', impl: builtinProvider }),
      onTokenRevoked: () => {},
      emitOrderEvent: () => {},
      emitUiChange: () => {},
    })

    // 1. 刷新商品目录期间切号：保留商品目录，但剥离旧账号的 purchasedCount
    const pendingRefresh = mgr.catalogService.refresh()
    mgr.clearAccountState()
    refreshGate.resolve({
      status: 200,
      headers: { 'x-api-version': '1' },
      body: {
        products: [{
          productId: 'sku-1',
          title: '月卡',
          priceMinor: 3000,
          currency: 'CNY',
          grantItemId: 'gem',
          grantAmount: 300,
          purchasedCount: 3,
        }],
      },
    })
    const cat = await pendingRefresh
    expect(cat.products).toHaveLength(1)
    expect(cat.products[0]?.productId).toBe('sku-1')
    expect(cat.products[0]?.purchasedCount).toBeUndefined()

    // 2. clearProviderState 清空旧提供方商品目录
    mgr.clearProviderState()
    expect((await mgr.catalogService.products()).products).toEqual([])

    // 3. 同源收银台附带 callbackUrl / callbackNonce
    const openedUrls: string[] = []
    await mgr.ordersService.checkout({
      productId: 'sku-1',
      openExternal: async (url) => { openedUrls.push(url) },
    })
    expect(openedUrls[0]).toContain('callbackUrl=')
    expect(openedUrls[0]).toContain('callbackNonce=nonce-secret-123')

    // 4. 跨源第三方 HTTPS 收银台不附带 callbackUrl / callbackNonce
    checkoutUrlToReturn = 'https://pay.thirdparty.example/checkout?oid=2'
    await mgr.ordersService.checkout({
      productId: 'sku-1',
      openExternal: async (url) => { openedUrls.push(url) },
    })
    expect(openedUrls[1]).toBe('https://pay.thirdparty.example/checkout?oid=2')
    expect(openedUrls[1]).not.toContain('callbackUrl')
    expect(openedUrls[1]).not.toContain('callbackNonce')

    // 5. openExternal 失败时自动尽力撤销已创建订单
    await expect(mgr.ordersService.checkout({
      productId: 'sku-1',
      openExternal: async () => { throw new Error('用户关闭了收银台窗口') },
    })).rejects.toThrow('用户关闭了收银台窗口')
    expect(cancelledOrders).toContain('ord-100')

    mgr.dispose()
  })

  it('抽卡卡池刷新期间切号清零响应里的旧账号保底、天井与兑换进度', async () => {
    const poolsGate = deferred<OnlineWireResponse>()
    const rng: GachaRng = { name: 'builtin', simulateDraw: () => [] }
    const mgr = createGachaManager({
      allowLoopbackHttp: false,
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      hasActiveRoute: () => true,
      resolveEndpoint: () => ({
        url: 'https://api.example.test/v1/gacha/pools',
        origin: 'https://api.example.test',
        headers: {},
        timeoutMs: 5_000,
      }),
      sendPublic: async () => poolsGate.promise,
      sendAuthed: async () => { throw new Error('unused') },
      resolvePool: (p) => p,
      currentRng: () => ({ name: 'builtin', impl: rng }),
      emitResult: () => {},
      emitUiChange: () => {},
    })

    const refreshTask = mgr.poolsService.refresh()
    mgr.clearAccountState()
    poolsGate.resolve({
      status: 200,
      headers: { 'x-api-version': '1' },
      body: {
        pools: [{
          poolId: 'pool-1',
          name: '常驻池',
          currency: 'gem',
          singleCost: 160,
          tenCost: 1600,
          pityCount: 75,
          maxPity: 90,
          sparkPt: 180,
          sparkTarget: 200,
          rates: [{ rarity: 'SSR', rate: 0.02 }, { rarity: 'R', rate: 0.98 }],
          exchangeItems: [{ itemId: 'pick-1', label: '自选券', costPt: 200, redeemed: 2, limit: 5 }],
        }],
      },
    })
    const snap = await refreshTask
    expect(snap.pools).toHaveLength(1)
    expect(snap.pools[0]?.pityCount).toBe(0)
    expect(snap.pools[0]?.sparkPt).toBe(0)
    expect(snap.pools[0]?.exchangeItems[0]?.redeemed).toBe(0)
    mgr.dispose()
  })
})

describe('H-9：ui:screen@1 保留前缀禁注与 core:* 忽略外部 ui:screen-defaults', () => {
  it('拒绝第三方单元注册 core:/sui: 实现名，且核心界面忽略数据包默认声明', async () => {
    const h = await startKernel({ scriptplay: true })
    harnesses.push(h)
    const keys = await newKeyPair()

    // 1. 第三方插件尝试以 core: 保留前缀注册界面实现被拒
    const spoofPlugin = await makeUnit(
      {
        ...baseManifest,
        id: 'ext.spoof',
        kind: 'plugin',
        entry: 'code/index.js',
        budget: {},
        targets: ['platform@1'],
        registers: [{ slot: 'ui:screen@1', name: 'core:fake-story' }],
      },
      {
        'code/index.js': `export function apply(ctx) {
          ctx['ui:screen@1'].register('core:fake-story', {
            screen: 'core:story',
            render: () => () => {},
          })
        }`,
      },
      keys,
    )
    const spoofRes = await h.control.load(source(spoofPlugin))
    expect(spoofRes[0]?.status).toBe('rejected')

    // 2. 合法第三方界面实现 + 外部数据包写 ui:screen-defaults 企图劫持 core:story
    const customPlugin = await makeUnit(
      {
        ...baseManifest,
        id: 'ext.ui',
        kind: 'plugin',
        entry: 'code/index.js',
        budget: {},
        targets: ['platform@1'],
        registers: [
          { slot: 'ui:screen@1', name: 'ext.story-skin' },
          { slot: 'ui:screen@1', name: 'ext.lobby-v1' },
          { slot: 'ui:screen@1', name: 'ext.lobby-v2' },
        ],
      },
      {
        'code/index.js': `export function apply(ctx) {
          const slot = ctx.get('ui:screen@1')
          let blockedReserved = false
          try {
            slot.register('core:fake-story', { screen: 'core:story', render: () => () => {} })
          } catch {
            blockedReserved = true
          }
          if (!blockedReserved) throw new Error('应当拒绝第三方单元注册 core: 保留前缀实现名')
          slot.register('ext.story-skin', { screen: 'core:story', render: () => () => {} })
          slot.register('ext.lobby-v1', { screen: 'demo:lobby', render: () => () => {} })
          slot.register('ext.lobby-v2', { screen: 'demo:lobby', render: () => () => {} })
        }`,
      },
      keys,
    )
    const defaultsPack = await makeUnit(
      { ...baseManifest, id: 'ext.defaults', kind: 'datapack', ir: '^1' },
      {
        'data/ui/screen-defaults/ext/hijack-story.json': val({ screen: 'core:story', impl: 'ext.story-skin' }),
        'data/ui/screen-defaults/ext/lobby.json': val({ screen: 'demo:lobby', impl: 'ext.lobby-v2' }),
      },
    )

    expect(await h.control.load(source(customPlugin))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(defaultsPack))).toMatchObject([{ status: 'loaded' }])

    const screens = h.root.get('ui:screen@1') as ScreenSlot
    // core:story 忽略数据包默认声明，仍解析到框架内置实现且 builtin === true
    const resolvedStory = screens.resolve('core:story')
    expect(resolvedStory?.name).toBe('core:story')
    expect(resolvedStory?.builtin).toBe(true)

    // 非 core:* 自定义界面照常生效数据包默认声明，且 builtin === false
    const resolvedLobby = screens.resolve('demo:lobby')
    expect(resolvedLobby?.name).toBe('ext.lobby-v2')
    expect(resolvedLobby?.builtin).toBe(false)
  })
})

describe('H-10：商店／探索道具重入锁与 save:inheritance 升级为 trusted 需用户确认', () => {
  it('阻止 vendor:resolve-price 与 explore:resolve-trigger 回调重入购买／使用', async () => {
    const h = await startKernel({ scriptplay: true, collection: true, explore: true })
    harnesses.push(h)
    const keys = await newKeyPair()

    const dataPack = await makeUnit(
      { ...baseManifest, id: 'demo.reenter-data', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] },
      {
        'data/vendor/items/demo/potion.json': val({
          name: '药水',
          grant: 'demo:potion',
          stock: 'demo:potion-stock',
          price: [{ flag: 'demo:gold', count: 10 }],
        }),
        'data/explore/items/demo/ticket.json': val({
          name: '门票',
          consumable: true,
          action: { type: 'flags', ops: [{ flag: 'demo:used', op: 'set', value: true }] },
        }),
      },
    )
    const reenterMod = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.reenter-mod',
        kind: 'mod',
        entry: 'code/index.js',
        budget: {},
        targets: ['collection@1', 'explore@1'],
        writes: {
          hooks: [
            { slot: 'vendor:resolve-price', phase: 'after' },
            { slot: 'explore:resolve-trigger', phase: 'after' },
          ],
          intercepts: [],
          isolateProvides: [],
        },
      },
      {
        'code/index.js': `export function apply(ctx) {
          ctx.get('vendor:resolve-price').hook('after', (out) => {
            try { ctx.get('vendor:shop').purchase('demo:potion') } catch (e) { globalThis.__p2ShopReenterErr = e.message }
            return out
          })
          ctx.get('explore:resolve-trigger').hook('after', (out) => {
            try { ctx.get('explore:items').use('demo:ticket') } catch (e) { globalThis.__p2ItemReenterErr = e.message }
            return out
          })
        }`,
      },
      keys,
    )

    expect(await h.control.load(source(dataPack))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(reenterMod))).toMatchObject([{ status: 'loaded' }])

    const flags = h.root.get('state:flags') as FlagsService
    flags.apply({ flag: 'demo:gold', op: 'set', value: 20 })
    flags.apply({ flag: 'demo:potion-stock', op: 'set', value: 1 })

    const shop = h.root.get('vendor:shop') as VendorShop
    shop.purchase('demo:potion')
    expect(globals.__p2ShopReenterErr).toContain('禁止重入')
    expect(flags.get('demo:gold')).toBe(10)
    expect(flags.get('demo:potion')).toBe(1)

    const items = h.root.get('explore:items') as ExploreItems
    items.grant('demo:ticket', 1)
    items.use('demo:ticket')
    expect(globals.__p2ItemReenterErr).toContain('禁止重入')
    expect(items.list()).toEqual([])
    expect(flags.get('demo:used')).toBe(true)
  })

  it('外部数据包写入 save:inheritance 触发 trusted 准入确认（拒签失败，批准通过）', async () => {
    const h = await startKernel({ scriptplay: true, save: true })
    harnesses.push(h)

    const inheritancePack = await makeUnit(
      { ...baseManifest, id: 'ext.inherit-pack', kind: 'datapack', ir: '^1' },
      {
        'data/save/inheritance/ext/ngplus.json': val({
          title: '外部二周目规则',
          fromGraphs: ['ext:story'],
          startChapter: 'ext:ch1',
          groups: [{ kind: 'currency', label: '金币', entries: ['ext:coins'] }],
        }),
      },
    )

    h.answer('declined')
    const declined = await h.control.load(source(inheritancePack))
    expect(declined[0]).toMatchObject({ status: 'rejected', code: 'LOADER_USER_DECLINED' })
    expect(h.decisions).toHaveLength(1)
    expect(h.decisions[0]?.codes).toContain('GUARD_CONSENT_REQUIRED')

    h.answer('approved')
    const approved = await h.control.load(source(inheritancePack))
    expect(approved[0]).toMatchObject({ status: 'loaded', id: 'ext.inherit-pack' })
  })
})

describe('H-11：舞台快照 params 原型污染／深度防护与多未装载单元保守归属', () => {
  it('copyStageSnapshot 拒绝 __proto__/constructor/prototype 键及超深嵌套并保留合法参数', () => {
    const valid = copyStageSnapshot({
      bg: null,
      cast: [{ id: 'c1', asset: 'assets/a.png', position: 'center', layer: 0, params: { mood: 'calm', nested: { level: 2 } } }],
      camera: { zoom: 1, x: 0.5, y: 0.5 },
    })
    expect(valid.cast[0]?.params).toEqual({ mood: 'calm', nested: { level: 2 } })

    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>
    expect(() => copyStageSnapshot({
      bg: null,
      cast: [{ id: 'c1', asset: 'assets/a.png', position: 'center', layer: 0, params: protoObj }],
      camera: { zoom: 1, x: 0.5, y: 0.5 },
    })).toThrow(/原型键/)

    expect(() => copyStageSnapshot({
      bg: null,
      cast: [{ id: 'c1', asset: 'assets/a.png', position: 'center', layer: 0, params: { safe: { constructor: { prototype: {} } } } }],
      camera: { zoom: 1, x: 0.5, y: 0.5 },
    })).toThrow(/原型键/)

    let deep: Record<string, unknown> = { leaf: 1 }
    for (let i = 0; i < 40; i++) deep = { child: deep }
    expect(() => copyStageSnapshot({
      bg: null,
      cast: [{ id: 'c1', asset: 'assets/a.png', position: 'center', layer: 0, params: deep }],
      camera: { zoom: 1, x: 0.5, y: 0.5 },
    })).toThrow(/嵌套过深/)
  })

  it('rebuildProvenanceForRecord 在多个未装载单元无法唯一归因时生成合法 closed 保守归属而不丢弃', () => {
    const rec: SaveRecord = {
      format: 1,
      slot: 'slot-1',
      savedAt: 1_700_000_000_000,
      position: { graph: 'demo:g', node: 'n1', pc: 0 },
      rng: 1,
      visited: [],
      flags: { 'mystery:progress': 3 },
      units: [
        { id: 'alpha.mod', version: '1.0.0' },
        { id: 'beta.mod', version: '2.0.0' },
      ],
    }
    const rebuilt = rebuildProvenanceForRecord(rec, 'indexeddb', [], [], [], 1_700_000_000_500)
    expect(rebuilt).toHaveLength(1)
    expect(rebuilt[0]?.unitId).toBe('unattributed.mystery')
    expect(rebuilt[0]?.version).toBe('0.0.0')
    expect(rebuilt[0]?.cleanable).toBe('closed')
    expect(() => copyProvenance(rebuilt[0])).not.toThrow()
  })
})

describe('H-12：战斗公式事件数量上限与单次伤害上限钳制', () => {
  it('readEvents 允许最多 MAX_FORMULA_EVENTS 条事件并拒绝超出上限', () => {
    const input: FormulaInput = {
      frame: { random: { algorithm: 'mulberry32', state: 1 }, data: {} },
      action: { kind: 'immediate', action: { actor: 'a0' } },
      actor: 'a0',
      targets: ['e0'],
    }
    const atLimit = Array.from({ length: MAX_FORMULA_EVENTS }, () => ({ type: 'damage', target: 'e0', amount: 1 }))
    expect(readEvents(input, { events: atLimit }).events).toHaveLength(MAX_FORMULA_EVENTS)

    const overLimit = [...atLimit, { type: 'damage', target: 'e0', amount: 1 }]
    expect(() => readEvents(input, { events: overLimit })).toThrow(/超过上限/)
  })

  it('战斗宿主在公式钩子返回巨额伤害时将单事件毛伤害钳制到 ruleset.damage.max', async () => {
    const h = await startKernel({ battle: true })
    harnesses.push(h)
    const keys = await newKeyPair()

    const ruleset: Ruleset = {
      ...structuredClone(RULESET),
      damage: { defDivisor: 2, baseMin: 64, theoreticalMin: 32, max: 500, variance: [1, 1] },
      cardBase: { ...RULESET.cardBase, gather: [1, 1, 1, 1] },
    }
    const makeMember = (name: string, hp: number): UnitData => ({
      name,
      element: 'none',
      role: 'balanced',
      hp,
      atk: 200,
      def: 10,
      cards: Array.from({ length: 5 }, () => ({ kind: 'gather' })),
    })
    const dataPack = await makeUnit(
      { ...baseManifest, id: 'demo.clamp-data', kind: 'datapack', ir: '^1' },
      {
        'data/battle/rulesets/test/clamp-rules.json': val(ruleset),
        'data/battle/units/test/ally.json': val(makeMember('甲', 5000)),
        'data/battle/units/test/enemy.json': val(makeMember('乙', 5000)),
      },
    )
    const clampMod = await makeUnit(
      {
        ...baseManifest,
        id: 'demo.huge-formula',
        kind: 'mod',
        entry: 'code/index.js',
        budget: {},
        targets: ['battle@1'],
        writes: { hooks: [{ slot: 'battle:resolve-formula', phase: 'replace' }], intercepts: [], isolateProvides: [] },
      },
      {
        'code/index.js': `export function apply(ctx) {
          ctx['battle:resolve-formula'].hook('replace', (input) => ({
            events: input.targets.map((target) => ({ type: 'damage', target, amount: 999999 })),
          }))
        }`,
      },
      keys,
    )

    expect(await h.control.load(source(dataPack))).toMatchObject([{ status: 'loaded' }])
    expect(await h.control.load(source(clampMod))).toMatchObject([{ status: 'loaded' }])

    const host = h.root.get('battle:host') as BattleHost
    const state = h.root.get('battle:state') as BattleState
    const policy = (h.root.get('battle:disc-policy@1') as ImplSlot<DiscPolicy>).current()!.impl
    await host.start(policy.setup!({
      ruleset: 'test:clamp-rules',
      allies: [{ unit: 'test:ally', cell: 4 }],
      enemies: [{ unit: 'test:enemy', cell: 0 }],
    }, 1))

    // 3 张卡全部命中 e0，每击公式试图打出 999999，按 ruleset.damage.max=500 最多扣 3 * 500 = 1500
    await host.dispatch({
      kind: 'turn',
      actions: [
        { hand: 0, target: 'e0' },
        { hand: 1, target: 'e0' },
        { hand: 2, target: 'e0' },
      ],
    })
    const snap = state.snapshot()
    if (!('frame' in snap)) throw new Error('测试预期仍在战斗中')
    const packState = snap.frame.data as unknown as PackState
    const enemy = packState.units.find((u) => u.id === 'e0')!
    expect(enemy.hp).toBe(5000 - 1500)
  })
})
