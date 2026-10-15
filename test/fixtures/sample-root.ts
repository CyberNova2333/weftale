// 夹具根插件「sample」：带一个机制插槽与一个实现位，只用于契约测试（doc-v1.3.0：Phase 0 的「装载一个 Mod」
// 以夹具中带机制插槽的样例根插件演示）。不进产物、不进 RPM 生成。
import type { Context } from 'cordis'
import { defineContract } from '../../src/shared/contract-decl'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../src/core/kernel/slots'

export const contract = defineContract({
  id: 'sample',
  contract: 'sample@2',
  services: [{ name: 'sample:engine', policy: 'public' }],
  mechanismSlots: [{ name: 'sample:resolve-value', policy: 'public' }],
  notifySlots: [],
  implSlots: [{ name: 'sample:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'plain' }],
})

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
  const engine: SampleEngine = {
    compute: (n) => mechanism.run(n, (x) => x * 2),
    render: (t) => renderer.current()?.impl(t),
    rendererName: () => renderer.current()?.name,
  }
  ctx.provide('sample:engine', engine)
}
