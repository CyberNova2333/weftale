// 测试装置：扮演 boot 的角色（只有 boot 与测试才 import cordis），装上 Kernel 与夹具根插件，
// 用内存信任存储代替信任页（写入逻辑与信任页共用 src/trust/logic.ts）。
import { Context, type Fiber } from 'cordis'
import * as kernel from '../../src/core/kernel/index'
import type { KernelControl } from '../../src/core/kernel/index'
import type { CapDescriptor, SigningListView } from '../../src/core/kernel/guard/judge'
import type { HostBackend } from '../../src/shared/host-types'
import type { DecisionRequest, TrustBinding } from '../../src/shared/trust-types'
import type { Rpm, BuildChannel } from '../../src/shared/rpm'
import type { TaggedHash } from '../../src/shared/hash'
import { toBase64 } from '../../src/shared/bytes'
import { applyApproval, emptyStore, querySnapshot, type TrustStoreData } from '../../src/trust/logic'
import * as sample from '../fixtures/sample-root'

const H = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}` as TaggedHash

export function fixtureRpm(channel: BuildChannel = 'release'): Rpm {
  return {
    buildId: '2026.10.15-test',
    buildChannel: channel,
    rootPlugins: [
      { id: 'kernel', contract: 'kernel@1', entryHash: H('1') },
      { id: 'sample', contract: 'sample@2', entryHash: H('2') },
    ],
    services: [
      { owner: 'kernel', id: 'kernel:loader', policy: 'closed' },
      { owner: 'kernel', id: 'caps:*', policy: 'closed' },
      { owner: 'kernel', id: 'guard:report', policy: 'closed' },
      { owner: 'sample', id: 'sample:engine', policy: 'public' },
    ],
    slots: [
      { owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' },
      { owner: 'sample', id: 'sample:resolve-value', policy: 'public', kind: 'mechanism' },
      { owner: 'sample', id: 'sample:renderer@1', policy: 'public', kind: 'registry' },
    ],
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
  decisions: DecisionRequest[]
  answer: (a: Answer) => void
  events: Array<{ type: 'loaded' | 'rejected'; payload: unknown }>
  dispose(): Promise<void>
}

export async function startKernel(options: { channel?: BuildChannel; signingList?: SigningListView; host?: HostBackend; store?: TrustStoreData } = {}): Promise<Harness> {
  const root = new Context()
  let store = options.store ?? emptyStore()
  let next: Answer = 'approved'
  const decisions: DecisionRequest[] = []
  const trust: TrustBinding = {
    snapshot: async (q) => querySnapshot(store, q),
    decide: async (req) => {
      decisions.push(req)
      if (next === 'approved') store = applyApproval(store, req, Date.now())
      return next
    },
  }
  const fibers = new Set<Fiber>()
  let control: KernelControl | undefined
  const channel = options.channel ?? 'release'
  const events: Harness['events'] = []
  root.on('kernel:on-unit-loaded', (p) => void events.push({ type: 'loaded', payload: p }))
  root.on('kernel:on-unit-rejected', (p) => void events.push({ type: 'rejected', payload: p }))
  const kf = root.plugin(kernel, {
    rpm: fixtureRpm(channel), channel, host: options.host ?? testHost(), trust,
    signingList: () => options.signingList ?? { publishers: [], revoked: [], expired: false },
    rootFibers: () => fibers,
    onControl: (c: KernelControl) => { control = c },
  })
  fibers.add(kf)
  await kf
  const sf = root.plugin(sample)
  fibers.add(sf)
  await sf
  if (!control) throw new Error('Kernel 未交出控制面')
  return {
    root, control, decisions, events,
    store: () => store,
    answer: (a) => { next = a },
    dispose: async () => { await kf.dispose(); await sf.dispose() },
  }
}
