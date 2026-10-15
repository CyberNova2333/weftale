// 已公开槽位的普通调用路径不能改写登记身份、授权器或冒充内置条目（L5／L8／L9）。
// 这里不验证同 realm 隔离；绕过 Cordis 约定的全局访问仍属已登记限制。
import { afterEach, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { ImplSlot, MechanismSlot } from '../../src/shared/slots'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const keys = newKeyPair()
async function load(code: string, fields: Record<string, unknown> = {}) {
  h = await startKernel()
  const files = await makeUnit({ ...baseManifest, id: 'slot.probe', kind: 'plugin',
    budget: {}, entry: 'code/index.js', ...fields }, { 'code/index.js': code }, await keys)
  const result = await h.control.load({ form: 'builtin', source: { files } })
  expect(result).toEqual([{ status: 'rejected', id: 'slot.probe', code: 'LOADER_POST_CHECK_FAILED' }])
  expect(h.control.units()).toEqual([])
  expect(h.control.pending()).toEqual([])
}

it('单元不能经服务代理将未声明实现登记为不会随单元卸载的内置条目', async () => {
  await load(`
    export const inject = ['kernel:pack-reader@1'];
    export function apply(ctx) { ctx['kernel:pack-reader@1'].registerBuiltin('hidden', {}) }
  `)
  expect((h!.root.get('kernel:pack-reader@1') as ImplSlot<unknown>).has('hidden')).toBe(false)
})

it.each(['name', 'declaration'])('不能通过改写 %s 把写入一个实现位伪报成另一个已声明实现位', async mutation => {
  await load(`
    export const inject = ['kernel:pack-reader@1'];
    export function apply(ctx) {
      const slot = ctx['kernel:pack-reader@1'];
      const before = slot.decl;
      const oldName = before.name;
      try {
        ${mutation === 'name' ? "slot.decl.name = 'sample:renderer@1'" : "slot.decl = { ...before, name: 'sample:renderer@1' }"};
        slot.register('hidden', {});
      } finally {
        ${mutation === 'name' ? 'before.name = oldName' : 'slot.decl = before'};
      }
    }
  `, { registers: [{ slot: 'sample:renderer@1', name: 'hidden' }] })
  const slot = h!.root.get('kernel:pack-reader@1') as ImplSlot<unknown>
  expect(slot.name).toBe('kernel:pack-reader@1')
  expect(slot.has('hidden')).toBe(false)
})

it.each(['name', 'declaration'])('机制插槽的 %s 不能由外部单元改写', async mutation => {
  await load(`
    export const inject = ['sample:resolve-value'];
    export function apply(ctx) {
      const slot = ctx['sample:resolve-value'];
      const before = slot.decl;
      const oldName = before.name;
      try {
        ${mutation === 'name' ? "slot.decl.name = 'sample:resolve-other'" : "slot.decl = { ...before, name: 'sample:resolve-other' }"};
      } finally {
        ${mutation === 'name' ? 'before.name = oldName' : 'slot.decl = before'};
      }
    }
  `)
  expect((h!.root.get('sample:resolve-value') as MechanismSlot<number, number>).name).toBe('sample:resolve-value')
})

it.each(['registry', 'mechanism'])('替换可见的 authorizer 字段不能跳过 %s 的清单授权', async kind => {
  const slot = kind === 'registry' ? 'kernel:pack-reader@1' : 'sample:resolve-value'
  await load(`
    export const inject = ['${slot}'];
    export function apply(ctx) {
      const slot = ctx['${slot}'];
      slot.authorizer = () => undefined;
      ${kind === 'registry' ? "slot.register('hidden', {})" : "slot.hook('after', out => out + 1)"};
    }
  `)
  expect((h!.root.get('kernel:pack-reader@1') as ImplSlot<unknown>).has('hidden')).toBe(false)
  expect((h!.root.get('sample:resolve-value') as MechanismSlot<number, number>).run(2, n => n * 2)).toBe(4)
})
