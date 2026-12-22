// 测试装置：扮演 boot 的角色（只有 boot 与测试才 import cordis），装上 Kernel 与夹具根插件，
// 用内存信任存储代替信任页（写入逻辑与信任页共用 src/trust/logic.ts）。
import type { StoryKeys } from '../../src/shared/story-keys'
import { Context, type Fiber } from 'cordis'
import * as kernel from '../../src/core/kernel/index'
import type { KernelConfig, KernelControl, RootModuleRef } from '../../src/core/kernel/index'
import type { CapDescriptor, SigningListView } from '../../src/core/kernel/guard/judge'
import type { HostBackend } from '../../src/shared/host-types'
import type { DecisionRequest, TrustBinding } from '../../src/shared/trust-types'
import { contractRpmEntries as contractEntries, type Rpm, type BuildChannel, type RpmBuiltinPack } from '../../src/shared/rpm'
import { sha256, type TaggedHash } from '../../src/shared/hash'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { applyApproval, emptyStore, querySnapshot, type TrustStoreData } from '../../src/trust/logic'
import * as sample from '../fixtures/sample-root'
import * as platform from '../../src/core/platform/index'
import * as scriptplay from '../../src/core/scriptplay/index'
import * as asset from '../../src/core/asset/index'
import * as text from '../../src/core/text/index'
import * as save from '../../src/core/save/index'
import * as translate from '../../src/core/translate/index'
import * as author from '../../src/core/author/index'
import * as audio from '../../src/core/audio/index'
import * as stage from '../../src/core/stage/index'
import * as battle from '../../src/core/battle/index'
import * as extra from '../../src/core/extra/index'
import * as explore from '../../src/core/explore/index'
import * as growth from '../../src/core/growth/index'
import * as collection from '../../src/core/collection/index'
import * as online from '../../src/core/online/index'
import { browserFonts } from '../../src/host/shared/browser'

const H = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}` as TaggedHash

/** 夹具根插件 sample 的「入口字节」：测试里以固定文本代替产物文件。 */
export const SAMPLE_ENTRY_BYTES = toBytes('fixture:sample-root@2')
const PLATFORM_ENTRY_BYTES = toBytes('fixture:platform@1')

/** 可选的真实根插件：测试按需装上（入口字节以固定文本代替产物文件）。 */
const OPTIONAL_ROOTS = {
  scriptplay: { module: scriptplay, bytes: toBytes('fixture:scriptplay@1') },
  asset: { module: asset, bytes: toBytes('fixture:asset@1') },
  audio: { module: audio, bytes: toBytes('fixture:audio@1') },
  stage: { module: stage, bytes: toBytes('fixture:stage@1') },
  text: { module: text, bytes: toBytes('fixture:text@1') },
  save: { module: save, bytes: toBytes('fixture:save@1') },
  translate: { module: translate, bytes: toBytes('fixture:translate@1') },
  author: { module: author, bytes: toBytes('fixture:author@1') },
  battle: { module: battle, bytes: toBytes('fixture:battle@1') },
  extra: { module: extra, bytes: toBytes('fixture:extra@1') },
  explore: { module: explore, bytes: toBytes('fixture:explore@1') },
  growth: { module: growth, bytes: toBytes('fixture:growth@1') },
  collection: { module: collection, bytes: toBytes('fixture:collection@1') },
  online: { module: online, bytes: toBytes('fixture:online@1') },
} as const
export type OptionalRoot = keyof typeof OPTIONAL_ROOTS

export async function fixtureRpm(channel: BuildChannel = 'release', builtinPacks: RpmBuiltinPack[] = [], extra: readonly OptionalRoot[] = []): Promise<Rpm> {
  const rpm = await baseFixtureRpm(channel, builtinPacks)
  for (const id of extra) {
    const { module, bytes } = OPTIONAL_ROOTS[id]
    const entries = contractEntries(module.contract)
    rpm.rootPlugins.push({ id, contract: module.contract.contract, entryHash: await sha256(bytes) })
    rpm.services.push(...entries.services)
    rpm.slots.push(...entries.slots)
    rpm.registries.push(...entries.registries)
  }
  return rpm
}

async function baseFixtureRpm(channel: BuildChannel, builtinPacks: RpmBuiltinPack[]): Promise<Rpm> {
  return {
    buildId: '2026.10.15-test',
    buildChannel: channel,
    rootPlugins: [
      { id: 'kernel', contract: 'kernel@1', entryHash: H('1') },
      { id: 'sample', contract: 'sample@2', entryHash: await sha256(SAMPLE_ENTRY_BYTES) },
      { id: 'platform', contract: 'platform@1', entryHash: await sha256(PLATFORM_ENTRY_BYTES) },
    ],
    services: [
      { owner: 'kernel', id: 'kernel:loader', policy: 'closed' },
      { owner: 'kernel', id: 'caps:*', policy: 'closed' },
      { owner: 'kernel', id: 'guard:report', policy: 'closed' },
      { owner: 'sample', id: 'sample:engine', policy: 'public' },
      ...contractEntries(platform.contract).services.filter((s) => s.id === 'platform:host' || s.id === 'perf:tier'),
    ],
    slots: [
      { owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' },
      { owner: 'sample', id: 'sample:resolve-value', policy: 'public', kind: 'mechanism' },
      { owner: 'sample', id: 'sample:renderer@1', policy: 'public', kind: 'registry' },
      { owner: 'platform', id: 'host:backend@1', policy: 'public', kind: 'registry', selectPolicy: 'never' },
      { owner: 'platform', id: 'input:scheme@1', policy: 'public', kind: 'registry', selectPolicy: 'never' },
      { owner: 'platform', id: 'ui:screen@1', policy: 'public', kind: 'registry' },
      { owner: 'platform', id: 'platform:resolve-asset-url', policy: 'trusted', kind: 'mechanism' },
    ],
    registries: [
      { owner: 'sample', id: 'sample:entries', policy: 'public' },
      // Platform 的界面层 registry（附录 D Q74、Q84）：数据包可写
      { owner: 'platform', id: 'ui:skins', policy: 'public' },
      { owner: 'platform', id: 'ui:screen-defaults', policy: 'public' },
    ],
    builtinPacks,
    manifestHash: H('f'),
  }
}

export function testHost(caps: CapDescriptor[] = [{ name: 'caps:net-fetch', sensitivity: 'T2', available: true }]): HostBackend {
  return {
    name: 'test',
    tier: 'web',
    language: () => 'und',
    // 与真实宿主一致：浏览器里提供 document.fonts，Node 里没有（Q83）
    fonts: browserFonts(),
    capabilities: () => caps,
    createCap: (name, unit) => ({ cap: name, owner: unit.id }),
    // 测试宿主用 data: URL 执行包内 ESM；正式宿主按 §8.9 代价 2 用 blob:／自定义协议
    importModule: (code) => import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(code)}#${crypto.randomUUID()}`),
    importModuleGuarded: (code, _label, beforeImport) => {
      beforeImport()
      return import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(code)}#${crypto.randomUUID()}`)
    },
  }
}

export type Answer = 'approved' | 'declined'

export interface Harness {
  root: Context
  control: KernelControl
  store: () => TrustStoreData
  /** 模拟用户在信任页内的其他写操作（如 TF5 撤销）。 */
  updateStore: (f: (s: TrustStoreData) => TrustStoreData) => void
  decisions: DecisionRequest[]
  answer: (a: Answer) => void
  events: Array<{ type: 'loaded' | 'rejected'; payload: unknown }>
  dispose(): Promise<void>
}

export type _Fiber = Fiber

export const sampleRoot = (bytes = SAMPLE_ENTRY_BYTES): RootModuleRef => ({ id: 'sample', contract: 'sample@2', bytes: async () => bytes, load: async () => sample })

export const platformRoot = (host = testHost(), surface?: unknown, screens?: unknown, storyKeys?: () => StoryKeys): RootModuleRef => ({
  id: 'platform', contract: 'platform@1', bytes: async () => PLATFORM_ENTRY_BYTES,
  load: async () => platform, config: { host, surface, storyKeys, ...(screens ? { screens } : {}) },
})

export async function startKernel(options: { managedLoad?: KernelConfig['managedLoad']; channel?: BuildChannel; signingList?: SigningListView; host?: HostBackend; surface?: unknown; screens?: unknown; storyKeys?: () => StoryKeys; store?: TrustStoreData; roots?: RootModuleRef[]; trust?: TrustBinding; beforeDecision?: (request: DecisionRequest) => Promise<void>; watchDynamicCode?: KernelConfig['watchDynamicCode']; guardRules?: KernelConfig['guardRules']; builtinPacks?: RpmBuiltinPack[]; translateConfig?: translate.TranslateConfig; onAuthorControl?: (control: author.AuthorControl) => void; authorConfig?: Omit<author.AuthorConfig, 'onAuthorControl'>; onSaveGcControl?: (gc: save.SaveGcControl) => void; onSaveCloudControl?: (cloud: save.SaveCloudControl) => void; onSaveAutoQuickControl?: (autoQuick: save.SaveAutoQuickControl) => void; cloudSaveEnabled?: boolean; hostKind?: string; onlineConfig?: online.OnlinePluginConfig; scriptplay?: boolean; asset?: boolean; text?: boolean; save?: boolean; translate?: boolean; author?: boolean; audio?: boolean; stage?: boolean; battle?: boolean; extra?: boolean; explore?: boolean; growth?: boolean; collection?: boolean; online?: boolean } = {}): Promise<Harness> {
  const root = new Context()
  let store = options.store ?? emptyStore()
  let next: Answer = 'approved'
  const decisions: DecisionRequest[] = []
  const trust: TrustBinding = {
    signingList: async () => options.signingList ?? { publishers: [], revoked: [], expired: false },
    updateSigningList: async () => { throw new Error('本夹具未提供官方清单更新') },
    snapshot: async (q) => querySnapshot(store, q),
    decide: async (req) => {
      decisions.push(req)
      await options.beforeDecision?.(req)
      if (next === 'approved') store = applyApproval(store, req, Date.now())
      return next
    },
  }
  let control: KernelControl | undefined
  const channel = options.channel ?? 'release'
  const events: Harness['events'] = []
  const host = options.host ?? testHost()
  const extra: OptionalRoot[] = [...(options.scriptplay || options.save || options.explore || options.growth || options.collection ? ['scriptplay' as const] : []), ...(options.asset || options.text || options.audio || options.stage || options.explore || options.collection ? ['asset' as const] : []), ...(options.audio ? ['audio' as const] : []), ...(options.stage || options.explore || options.collection ? ['stage' as const] : []), ...(options.text ? ['text' as const] : []), ...(options.save ? ['save' as const] : []), ...(options.translate ? ['translate' as const] : []), ...(options.author ? ['author' as const] : []), ...(options.battle ? ['battle' as const] : []), ...(options.extra ? ['extra' as const] : []), ...(options.explore || options.collection ? ['explore' as const] : []), ...(options.growth ? ['growth' as const] : []), ...(options.collection ? ['collection' as const] : []), ...(options.online || options.onlineConfig ? ['online' as const] : [])]
  root.on('kernel:on-unit-loaded', (p) => void events.push({ type: 'loaded', payload: p }))
  root.on('kernel:on-unit-rejected', (p) => void events.push({ type: 'rejected', payload: p }))
  const rpm = await fixtureRpm(channel, options.builtinPacks, extra)
  const effectiveTrust = options.trust ?? trust
  const kf = root.plugin(kernel, {
    rpm, channel, host, trust: effectiveTrust,
    signingList: () => effectiveTrust.signingList(),
    roots: options.roots ?? [sampleRoot(), platformRoot(host, options.surface, options.screens, options.storyKeys), ...extra.map((id): RootModuleRef => ({
      id, contract: OPTIONAL_ROOTS[id].module.contract.contract, bytes: async () => OPTIONAL_ROOTS[id].bytes, load: async () => OPTIONAL_ROOTS[id].module,
      ...(id === 'translate' ? { config: options.translateConfig ?? {} } : {}),
      ...(id === 'author' ? { config: { rpm, ...(options.onAuthorControl ? { onAuthorControl: options.onAuthorControl } : {}), ...options.authorConfig } } : {}),
      ...(id === 'save' && (options.onSaveGcControl || options.onSaveCloudControl || options.onSaveAutoQuickControl || options.hostKind || options.cloudSaveEnabled !== undefined)
        ? {
            config: {
              ...(options.hostKind ? { hostKind: options.hostKind } : {}),
              ...(options.cloudSaveEnabled !== undefined ? { cloudSaveEnabled: options.cloudSaveEnabled } : {}),
              ...(options.onSaveGcControl ? { onGcControl: options.onSaveGcControl } : {}),
              ...(options.onSaveCloudControl ? { onCloudControl: options.onSaveCloudControl } : {}),
              ...(options.onSaveAutoQuickControl ? { onAutoQuickControl: options.onSaveAutoQuickControl } : {}),
            },
          }
        : {}),
      ...(id === 'online'
        ? {
            config: {
              rpm,
              loadedUnits: () => control?.units() ?? [],
              updateSigningList: (raw: unknown) => effectiveTrust.updateSigningList(raw),
              installHotfixPack: async (_pkg: unknown, source: unknown, unitIds: readonly string[]) => {
                if (!control) return [{ status: 'rejected' as const, code: 'GUARD_INDETERMINATE', detail: '内核控制面尚未就绪' }]
                return control.replace({ form: 'zip', source: source as never }, { replaceIds: unitIds })
              },
              ...options.onlineConfig,
            },
          }
        : {}),
    }))],
    onControl: (c: KernelControl) => { control = c },
    ...(options.watchDynamicCode ? { watchDynamicCode: options.watchDynamicCode } : {}),
    ...(options.guardRules ? { guardRules: options.guardRules } : {}),
    ...(options.managedLoad ? { managedLoad: options.managedLoad } : {}),
  })
  await kf
  if (!control) throw new Error('Kernel 未交出控制面')
  return {
    root, control, decisions, events,
    store: () => store,
    updateStore: (f) => { store = f(store) },
    answer: (a) => { next = a },
    dispose: async () => { await kf.dispose() },
  }
}
