// 新装载固定当前宿主；裁决期间的切换与卸载不迁移已有单元（TBD 6／10）。
import { afterEach, expect, it } from 'vitest'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { PlatformHostService } from '../../src/core/platform/index'
import type { ImplSlot } from '../../src/shared/slots'
import type { HostBackend } from '../../src/shared/host-types'

let h: Harness | undefined
const globals = globalThis as Record<string, unknown>
afterEach(async () => {
  await h?.dispose(); h = undefined
  delete globals.__hostSwitchCaps
  delete globals.__hostSwitchImports
})
const keys = newKeyPair()
const signed = async (id: string, fields: Record<string, unknown>, code: string) => ({
  form: 'builtin', source: { files: await makeUnit({
    ...baseManifest, id, kind: 'plugin', budget: {}, entry: 'code/index.js', ...fields,
  }, { 'code/index.js': code }, await keys) },
})
const selection = () => h!.root.get('platform:host') as PlatformHostService
const slots = () => h!.root.get('host:backend@1') as ImplSlot<HostBackend>
const unit = (id: string, cap = 'caps:net-fetch') => signed(id, { caps: [{ name: cap }] }, `
  export const inject = ['${cap}'];
  export function apply(ctx) {
    (globalThis.__hostSwitchCaps ??= {})['${id}'] = ctx['${cap}'];
  }
`)
const captured = () => globals.__hostSwitchCaps as Record<string, unknown>
const alternate = (tiered = false, available = true, sensitivity = 'T1') => signed('host.alternate', {
  registers: [{ slot: 'host:backend@1', name: 'alternate' }],
}, `
  export function apply(ctx) {
    ctx['host:backend@1'].register('alternate', {
      name: 'alternate', tier: 'web',
      capabilities: () => [{ name: 'caps:net-fetch', sensitivity: '${sensitivity}', available: ${available} }],
      createCap: (name, unit) => ({ backend: 'alternate', owner: unit.id }),
      importModule: async (bytes, label) => {
        (globalThis.__hostSwitchImports ??= []).push(label);
        return import('data:text/javascript;base64,' + btoa(String.fromCharCode(...bytes)));
      },
    }, ${tiered ? "{ tiers: ['web'] }" : '{}'});
  }
`)

it('切换后新装载由所选后端验能力、建能力并执行代码；旧单元能力不迁移', async () => {
  h = await startKernel()
  expect((await h.control.load(await unit('unit.before')))[0]!.status).toBe('loaded')
  const original = captured()['unit.before']
  expect((await h.control.load(await alternate()))[0]!.status).toBe('loaded')
  selection().select('alternate')
  expect((await h.control.load(await unit('unit.after')))[0]!.status).toBe('loaded')
  expect(captured()['unit.after']).toEqual({ backend: 'alternate', owner: 'unit.after' })
  expect(globals.__hostSwitchImports).toEqual(['unit.after'])
  expect(captured()['unit.before']).toBe(original)
  selection().select('builtin')
  expect((await h.control.load(await unit('unit.return')))[0]!.status).toBe('loaded')
  expect(captured()['unit.return']).toEqual({ cap: 'caps:net-fetch', owner: 'unit.return' })
  expect(captured()['unit.after']).toEqual({ backend: 'alternate', owner: 'unit.after' })
})

it('必需能力以当前后端为准，启动时后端存在该能力也不能放行', async () => {
  h = await startKernel({ host: testHost([{ name: 'caps:fs-read', sensitivity: 'T1', available: true }]) })
  await h.control.load(await alternate())
  selection().select('alternate')
  expect(await h.control.load(await unit('unit.missing', 'caps:fs-read'))).toEqual([
    { status: 'rejected', id: 'unit.missing', code: 'GUARD_CAP_UNAVAILABLE' },
  ])
  expect(globals.__hostSwitchImports).toBeUndefined()
})

it('等待用户裁决期间切换，重新判定与执行仍使用开始装载时的后端', async () => {
  h = await startKernel({ beforeDecision: async request => {
    if (request.unit.id === 'unit.waiting') selection().select('alternate')
  } })
  await h.control.load(await alternate(false, false))
  expect((await h.control.load(await unit('unit.waiting')))[0]!.status).toBe('loaded')
  expect(selection().info().backend).toBe('alternate')
  expect(captured()['unit.waiting']).toEqual({ cap: 'caps:net-fetch', owner: 'unit.waiting' })
  expect(globals.__hostSwitchImports).toBeUndefined()
  expect(await h.control.load(await unit('unit.next'))).toEqual([
    { status: 'rejected', id: 'unit.next', code: 'GUARD_CAP_UNAVAILABLE' },
  ])
})

it('读取来源期间切换，本次装载仍固定调用 load 时的后端', async () => {
  h = await startKernel()
  await h.control.load(await alternate())
  const { source: { files } } = await unit('unit.reading')
  expect((await h.control.load({ form: 'directory', source: {
    list: async () => {
      selection().select('alternate')
      return Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length }))
    },
    read: async (path: string) => files[path]!,
  } }))[0]!.status).toBe('loaded')
  expect(captured()['unit.reading']).toEqual({ cap: 'caps:net-fetch', owner: 'unit.reading' })
  expect(globals.__hostSwitchImports).toBeUndefined()
})

it('选中实现卸载后通知回落；新装载使用内置后端，旧能力仍可用', async () => {
  h = await startKernel()
  await h.control.load(await alternate())
  const notifications: string[] = []
  h.root.on('platform:on-capability-change', info => void notifications.push(info.backend))
  selection().select('alternate')
  await h.control.load(await unit('unit.retained'))
  const original = captured()['unit.retained']
  await h.control.unload('host.alternate')
  expect(selection().info().backend).toBe('builtin')
  expect(notifications).toEqual(['alternate', 'builtin'])
  expect(captured()['unit.retained']).toBe(original)
  expect(h.control.units().map(info => info.id)).toContain('unit.retained')
  expect((await h.control.load(await unit('unit.fallback')))[0]!.status).toBe('loaded')
  expect(captured()['unit.fallback']).toEqual({ cap: 'caps:net-fetch', owner: 'unit.fallback' })
})

it('通过实现位直接选择以及能力档自动选中也发送变化通知', async () => {
  h = await startKernel()
  const notifications: string[] = []
  h.root.on('platform:on-capability-change', info => void notifications.push(info.backend))
  await h.control.load(await alternate(true))
  expect(selection().info().backend).toBe('alternate')
  slots().select('builtin')
  slots().select('alternate')
  await h.control.unload('host.alternate')
  expect(notifications).toEqual(['alternate', 'builtin', 'alternate', 'builtin'])
})

it('等待裁决期间原后端被卸载，本次装载继续使用原对象，后续装载回落', async () => {
  h = await startKernel({ beforeDecision: async request => {
    if (request.unit.id === 'unit.detached') await h!.control.unload('host.alternate')
  } })
  await h.control.load(await alternate(false, true, 'T2'))
  selection().select('alternate')
  expect((await h.control.load(await unit('unit.detached')))[0]!.status).toBe('loaded')
  expect(selection().info().backend).toBe('builtin')
  expect(captured()['unit.detached']).toEqual({ backend: 'alternate', owner: 'unit.detached' })
  expect((await h.control.load(await unit('unit.later')))[0]!.status).toBe('loaded')
  expect(captured()['unit.later']).toEqual({ cap: 'caps:net-fetch', owner: 'unit.later' })
})
