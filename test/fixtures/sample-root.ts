// 夹具根插件「sample」：带一个机制插槽与一个实现位，只用于契约测试（doc-v1.3.0：Phase 0 的「装载一个 Mod」
// 以夹具中带机制插槽的样例根插件演示）。不进产物、不进 RPM 生成。
import type { Context } from 'cordis'
import { defineContract } from '../../src/shared/contract-decl'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../src/shared/slots'
import { Registry } from '../../src/shared/registry'

export const contract = defineContract({
  id: 'sample',
  contract: 'sample@2',
  services: [{ name: 'sample:engine', policy: 'public' }],
  mechanismSlots: [{ name: 'sample:resolve-value', policy: 'public' }],
  notifySlots: [],
  implSlots: [{ name: 'sample:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'plain' }],
  // 数据包写入用的样例 registry（附录 D Q43）：条目须为对象；next 链接不得成环
  registries: [{ name: 'sample:entries', policy: 'public', schema: 'sample-entry' }],
})

/** 样例 registry 的跨条目约束：沿 next 链接走，回到起点即成环。 */
function sampleCycle(entries: ReadonlyMap<string, unknown>): 'LOADER_REGISTRY_CYCLE' | undefined {
  for (const start of entries.keys()) {
    const seen = new Set<string>()
    let at: string | undefined = start
    while (at !== undefined) {
      if (seen.has(at)) return 'LOADER_REGISTRY_CYCLE'
      seen.add(at)
      const v = entries.get(at) as { next?: unknown } | undefined
      at = typeof v?.next === 'string' ? v.next : undefined
    }
  }
  return undefined
}

export interface SampleEngine {
  compute(n: number): number
  render(text: string): string | undefined
  rendererName(): string | undefined
}

export const name = 'sample'
export const inject = ['kernel:loader']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const mechanism = new MechanismSlot<number, number>(contract.mechanismSlots[0]!, auth)
  const renderer = new ImplSlot<(text: string) => string>(contract.implSlots[0]!, auth)
  renderer.registerBuiltin('plain', (t) => t)
  ctx.provide('sample:resolve-value', mechanism)
  ctx.provide('sample:renderer@1', renderer)
  const entries = new Registry(contract.registries[0]!, auth, {
    validate: (v) => (typeof v === 'object' && v !== null && !Array.isArray(v) ? undefined : '条目须为对象'),
    crossCheck: sampleCycle,
  })
  ctx.provide('sample:entries', entries)
  const engine: SampleEngine = {
    compute: (n) => mechanism.run(n, (x) => x * 2),
    render: (t) => renderer.current()?.impl(t),
    rendererName: () => renderer.current()?.name,
  }
  ctx.provide('sample:engine', engine)
}
