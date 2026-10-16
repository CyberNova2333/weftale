// 测试装置：扮演 boot 的角色（只有 boot 与测试才 import cordis），装上 Kernel 与夹具根插件，
// 用内存信任存储代替信任页（写入逻辑与信任页共用 src/trust/logic.ts）。
import { Context, type Fiber } from 'cordis'
import * as kernel from '../../src/core/kernel/index'
import type { KernelConfig, KernelControl, RootModuleRef } from '../../src/core/kernel/index'
import type { CapDescriptor, SigningListView } from '../../src/core/kernel/guard/judge'
import type { HostBackend } from '../../src/shared/host-types'
import type { DecisionRequest, TrustBinding } from '../../src/shared/trust-types'
import type { Rpm, BuildChannel, RpmBuiltinPack } from '../../src/shared/rpm'
import { sha256, type TaggedHash } from '../../src/shared/hash'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { applyApproval, emptyStore, querySnapshot, type TrustStoreData } from '../../src/trust/logic'
import * as sample from '../fixtures/sample-root'
import * as platform from '../../src/core/platform/index'

const H = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}` as TaggedHash

/** 夹具根插件 sample 的「入口字节」：测试里以固定文本代替产物文件。 */
export const SAMPLE_ENTRY_BYTES = toBytes('fixture:sample-root@2')
const PLATFORM_ENTRY_BYTES = toBytes('fixture:platform@1')

export async function fixtureRpm(channel: BuildChannel = 'release', builtinPacks: RpmBuiltinPack[] = []): Promise<Rpm> {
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
      { owner: 'platform', id: 'platform:host', policy: 'closed' },
    ],
    slots: [
      { owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' },
      { owner: 'sample', id: 'sample:resolve-value', policy: 'public', kind: 'mechanism' },
      { owner: 'sample', id: 'sample:renderer@1', policy: 'public', kind: 'registry' },
      { owner: 'platform', id: 'host:backend@1', policy: 'public', kind: 'registry' },
    ],
    registries: [{ owner: 'sample', id: 'sample:entries', policy: 'public' }],
    builtinPacks,
    manifestHash: H('f'),
  }
}

export function testHost(caps: CapDescriptor[] = [{ name: 'caps:net-fetch', sensitivity: 'T2', available: true }]): HostBackend {
  return {
    name: 'test',
    tier: 'web',
    capabilities: () => caps,
    createCap: (name, unit) => ({ cap: name, owner: unit.id }),
    // 测试宿主用 data: URL 执行包内 ESM；正式宿主按 §8.9 代价 2 用 blob:／自定义协议
    importModule: (code) => import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(code)}`),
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

export async function startKernel(options: { channel?: BuildChannel; signingList?: SigningListView; host?: HostBackend; store?: TrustStoreData; roots?: RootModuleRef[]; trust?: TrustBinding; beforeDecision?: (request: DecisionRequest) => Promise<void>; watchDynamicCode?: KernelConfig['watchDynamicCode']; builtinPacks?: RpmBuiltinPack[] } = {}): Promise<Harness> {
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
  root.on('kernel:on-unit-loaded', (p) => void events.push({ type: 'loaded', payload: p }))
  root.on('kernel:on-unit-rejected', (p) => void events.push({ type: 'rejected', payload: p }))
  const kf = root.plugin(kernel, {
    rpm: await fixtureRpm(channel, options.builtinPacks), channel, host, trust: options.trust ?? trust,
    signingList: () => (options.trust ?? trust).signingList(),
    roots: options.roots ?? [sampleRoot(), {
      id: 'platform', contract: 'platform@1', bytes: async () => PLATFORM_ENTRY_BYTES,
      load: async () => platform, config: { host },
    }],
    onControl: (c: KernelControl) => { control = c },
    ...(options.watchDynamicCode ? { watchDynamicCode: options.watchDynamicCode } : {}),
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
