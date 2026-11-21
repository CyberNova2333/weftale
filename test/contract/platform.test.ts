// Platform 服务、实现位选择与回落通知；装载器联动见 host-switch.test.ts。
import { afterEach, expect, it } from 'vitest'
import { Context, type Fiber } from 'cordis'
import * as platform from '../../src/core/platform/index'
import type { PlatformHostService, PlatformHostInfo } from '../../src/core/platform/index'
import type { InputRoute } from '../../src/shared/input-route'
import type { HostBackend } from '../../src/shared/host-types'
import type { CapDescriptor } from '../../src/shared/guard-types'
import type { ImplSlot } from '../../src/shared/slots'

const fibers: Fiber[] = []
afterEach(async () => { for (const fiber of fibers.splice(0).reverse()) await fiber.dispose() })

const backend = (name: string, capabilities: CapDescriptor[] = []): HostBackend => ({
  name, tier: 'web', language: () => 'und', capabilities: () => capabilities,
  createCap: () => { throw new Error('本用例不创建能力') },
  importModule: async () => { throw new Error('本用例不执行模块') },
})

async function setup() {
  const root = new Context()
  // 此夹具只测 Platform 的登记与选择；装载授权由 Kernel 契约用例覆盖。
  root.provide('kernel:loader', { authorize() {} })
  const caps: CapDescriptor[] = [{ name: 'caps:example', sensitivity: 'T1', available: true }]
  const host = backend('builtin', caps)
  const fiber = root.plugin(platform, { host })
  fibers.push(fiber)
  await fiber
  const service = root.get('platform:host') as PlatformHostService
  const events: PlatformHostInfo[] = []
  const revocations = new Map<string, () => void>()
  root.on('platform:on-capability-change', value => void events.push(value))
  const add = async (name: string) => {
    const extension = root.plugin({
      name: `fixture-${name}`, inject: ['host:backend@1'],
      apply(ctx: Context) {
        const slot = ctx.get('host:backend@1') as ImplSlot<HostBackend>
        revocations.set(name, slot.register(name, backend(name)))
      },
    })
    fibers.push(extension)
    await extension
    return extension
  }
  return { root, host, caps, service, events, add, revocations }
}

it('报告 boot 交入的默认宿主，契约登记的服务、实现位与机制插槽均存在', async () => {
  const h = await setup()
  expect(h.service.info()).toEqual({ backend: 'builtin', tier: 'web', capabilities: h.caps })
  for (const declaration of [...platform.contract.services, ...platform.contract.implSlots, ...platform.contract.mechanismSlots]) {
    expect(h.root.get(declaration.name), declaration.name).toBeDefined()
  }
  // 包内逻辑地址重定向（§18 Platform 六点契约，doc-v1.41.0）
  expect(platform.contract.mechanismSlots).toEqual([{ name: 'platform:resolve-asset-url', policy: 'trusted' }])
})

it('界面语言与字体安装经 platform:host 取当前后端的；后端缺失或出错按取不到处理（附录 D Q83）', async () => {
  const h = await setup()
  expect([h.service.language(), h.service.fonts()]).toEqual(['und', undefined])
  const fonts = { add: () => undefined, delete: () => undefined }
  const fixture = h.root.plugin({
    name: 'fixture-lang', inject: ['host:backend@1'],
    apply(ctx: Context) {
      const slot = ctx.get('host:backend@1') as ImplSlot<HostBackend>
      slot.register('ja', { ...backend('ja'), language: () => 'ja-JP', fonts })
      slot.register('broken', { ...backend('broken'), language: () => { throw new Error('故障') } })
    },
  })
  fibers.push(fixture)
  await fixture
  h.service.select('ja')
  expect([h.service.language(), h.service.fonts()]).toEqual(['ja-JP', fonts])
  h.service.select('broken')
  expect(h.service.language()).toBe('und')
})

it('查询结果与通知中的能力描述不共享宿主可变对象', async () => {
  const h = await setup()
  const info = h.service.info()
  info.capabilities[0]!.available = false
  expect(h.service.info().capabilities[0]!.available).toBe(true)
  await h.add('alternate')
  h.service.select('alternate')
  h.service.select('builtin')
  h.events.at(-1)!.capabilities[0]!.name = 'caps:changed'
  expect(h.host.capabilities()[0]!.name).toBe('caps:example')
})

it('显式选择与清除选择更新报告；重复选择不重复通知', async () => {
  const h = await setup()
  await h.add('alternate')
  h.service.select('alternate')
  h.service.select('alternate')
  expect(h.service.info().backend).toBe('alternate')
  expect(h.events.map(event => event.backend)).toEqual(['alternate'])
  h.service.select(undefined)
  expect(h.service.info().backend).toBe('builtin')
  expect(h.events.map(event => event.backend)).toEqual(['alternate', 'builtin'])
})

it('选择不存在的实现报错，保留现有选择且不发送变化通知', async () => {
  const h = await setup()
  expect(() => h.service.select('missing')).toThrow('没有实现')
  expect(h.service.info().backend).toBe('builtin')
  expect(h.events).toEqual([])
})

it('选中实现卸载后，后续查询回到默认实现', async () => {
  const h = await setup()
  const extension = await h.add('alternate')
  h.service.select('alternate')
  await extension.dispose()
  expect(h.service.info().backend).toBe('builtin')
  expect((h.root.get('host:backend@1') as ImplSlot<HostBackend>).names()).toEqual(['builtin'])
  expect(h.events.map(event => event.backend)).toEqual(['alternate', 'builtin'])
})

it('显式撤销登记即回落并通知，重复撤销及随后卸载不重复通知', async () => {
  const h = await setup()
  const extension = await h.add('alternate')
  h.service.select('alternate')
  h.revocations.get('alternate')!()
  h.revocations.get('alternate')!()
  await extension.dispose()
  expect(h.service.info().backend).toBe('builtin')
  expect(h.events.map(event => event.backend)).toEqual(['alternate', 'builtin'])
})

it('卸载未选中的实现不改变当前后端，也不发送通知', async () => {
  const h = await setup()
  await h.add('selected')
  const other = await h.add('other')
  h.service.select('selected')
  await other.dispose()
  expect(h.service.info().backend).toBe('selected')
  expect(h.events.map(event => event.backend)).toEqual(['selected'])
})

it('首批输入规则仅判定动作，只有可确认的目标或选项数字返回确认', async () => {
  const { root } = await setup()
  const route = root.get('input:route') as InputRoute
  for (const signal of [{ type: 'click' }, { type: 'key', key: 'Enter' }, { type: 'key', key: ' ' }] as const) {
    expect(route.resolve('story', signal)).toEqual({ type: 'advance' })
    expect(route.resolve('option', signal)).toEqual({ type: 'confirm' })
    expect(route.resolve('back', signal)).toEqual({ type: 'back' })
    expect(route.resolve('choice', signal)).toBeUndefined()
    expect(route.resolve('control', signal)).toBeUndefined()
  }
  expect(route.resolve('control', { type: 'key', key: 'Escape' })).toEqual({ type: 'back' })
  expect(route.resolve('option', { type: 'key', key: '2' })).toEqual({ type: 'confirm', index: 1 })
  expect(route.resolve('story', { type: 'key', key: '2' })).toBeUndefined()
})
