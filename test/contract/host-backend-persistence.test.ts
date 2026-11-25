// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 宿主后端 host:backend@1 选择持久化与独立设置切换契约（设计文稿 §18 Platform、§28 Phase 4、TBD 6、TBD 10，doc-v1.127.0）：
// 覆盖选择优先序（用户显式选择 ＞ 能力档位匹配 ＞ 内置默认，不开放数据包场景声明）、Guard 权限拦截、
// 显式锁定内置压过能力档匹配、卸载回落内置（不被其他能力档后端顶替）与再装载自动恢复、通知广播、
// 切换只影响后续新装载而不迁移已有单元、严格事务本机持久化与失败回退，以及独立设置「宿主与平台」交互。
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostBackendSlot, PlatformHostService } from '../../src/core/platform/index'
import * as platform from '../../src/core/platform/index'
import { createHostBackendPreference, hostBackendStorage } from '../../src/shell/host-backend'
import { createInputSchemePreference } from '../../src/shell/input-scheme'
import { createStoryKeyboard } from '../../src/shell/story-keyboard'
import { mountShell } from '../../src/shell/index'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'

const cleanup: Array<() => void | Promise<void>> = []
const globals = globalThis as Record<string, unknown>

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  delete globals.__hostPersistCaps
  delete globals.__hostPersistProbe
  vi.restoreAllMocks()
})

const PLUGIN_BASE = {
  ...baseManifest,
  kind: 'plugin' as const,
  entry: 'code/index.js',
  targets: ['platform@1'],
  caps: [],
  budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
  writes: { hooks: [], intercepts: [], isolateProvides: [] },
}

const makeBackendPlugin = async (
  keys: Awaited<ReturnType<typeof newKeyPair>>,
  id: string,
  displayName: string,
  slotName: string,
  options: { tiers?: string[] } = {},
) => makeUnit({
  ...PLUGIN_BASE,
  id,
  name: displayName,
  registers: [{ slot: 'host:backend@1', name: slotName }],
}, {
  'code/index.js': `
    export const inject = ['host:backend@1']
    export function apply(ctx) {
      ctx['host:backend@1'].register(${JSON.stringify(slotName)}, {
        name: ${JSON.stringify(slotName)},
        tier: 'web',
        language: () => 'zh-CN',
        capabilities: () => [{ name: 'caps:net-fetch', sensitivity: 'T1', available: true }],
        createCap: (capName, unit) => ({ backend: ${JSON.stringify(slotName)}, cap: capName, owner: unit.id }),
        importModule: async (bytes) => import('data:text/javascript;base64,' + btoa(String.fromCharCode(...bytes))),
      }, ${options.tiers ? JSON.stringify({ tiers: options.tiers }) : '{}'})
    }
  `,
}, keys)

const makeCapConsumer = async (
  keys: Awaited<ReturnType<typeof newKeyPair>>,
  id: string,
) => makeUnit({
  ...PLUGIN_BASE,
  id,
  name: id,
  caps: [{ name: 'caps:net-fetch' }],
}, {
  'code/index.js': `
    export const inject = ['caps:net-fetch']
    export function apply(ctx) {
      ;(globalThis.__hostPersistCaps ??= {})[${JSON.stringify(id)}] = ctx['caps:net-fetch']
    }
  `,
}, keys)

describe('host:backend@1 选择优先序、卸载恢复与安全边界', () => {
  it('显式选择、能力档位匹配、显式锁定内置、卸载回落内置（不被其他能力档后端顶替）与再装载自动恢复均按规生效', async () => {
    const h = await startKernel()
    cleanup.push(h.dispose)
    const keys = await newKeyPair()
    const slot = h.root.get('host:backend@1') as HostBackendSlot
    const hostService = h.root.get('platform:host') as PlatformHostService

    const capEvents: string[] = []
    let assetUrlEvents = 0
    h.root.on('platform:on-capability-change', (info) => void capEvents.push(info.backend))
    h.root.on('platform:on-asset-url-change', () => { assetUrlEvents++ })

    expect(slot.current('web')?.name).toBe('builtin')
    expect(slot.picked()).toBeUndefined()
    expect(slot.candidates()).toEqual([{ name: 'builtin', tier: 'web', builtin: true }])

    // 不开放数据包场景声明：契约中不存在任何 host:backend 默认声明 registry，数据包写入未登记 registry 被拒绝
    expect(platform.contract.registries.map((r) => r.name)).toEqual(['ui:skins', 'ui:screen-defaults'])
    const badDataPack = await makeUnit({
      ...baseManifest,
      id: 'demo.host-default-datapack',
      kind: 'datapack',
      ir: '^1',
    }, {
      'data/platform/host-defaults/demo/main.json': JSON.stringify({ value: { impl: 'demo.alt' } }),
    })
    expect(await h.control.load({ form: 'builtin', source: { files: badDataPack } })).toEqual([
      { status: 'rejected', id: 'demo.host-default-datapack', code: 'GUARD_SLOT_UNDECLARED' },
    ])

    // 1. 扩展单元试图代用户 select / restore 或登记坏条目均被拒绝
    const probeFiles = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.host-probe',
      name: '宿主权限探针',
      registers: [{ slot: 'host:backend@1', name: 'demo.probe' }],
    }, {
      'code/index.js': `
        export const inject = ['host:backend@1', 'platform:host']
        export function apply(ctx) {
          const out = {}
          try { ctx['host:backend@1'].select('builtin') } catch (e) { out.select = e instanceof Error ? e.message : String(e) }
          try { ctx['host:backend@1'].restore('builtin') } catch (e) { out.restore = e instanceof Error ? e.message : String(e) }
          try { ctx['platform:host'].select('builtin') } catch (e) { out.serviceSelect = e instanceof Error ? e.message : String(e) }
          try { ctx['host:backend@1'].register('demo.probe', { tier: 'invalid', capabilities: () => [], createCap: () => ({}), importModule: async () => ({}) }) } catch (e) { out.badTier = e instanceof Error ? e.message : String(e) }
          try { ctx['host:backend@1'].register('demo.probe', { tier: 'web', capabilities: () => [], createCap: () => ({}), importModule: async () => ({}) }, { tiers: ['unknown'] }) } catch (e) { out.badTiers = e instanceof Error ? e.message : String(e) }
          ctx['host:backend@1'].register('demo.probe', { name: 'demo.probe', tier: 'web', language: () => 'und', capabilities: () => [], createCap: () => ({}), importModule: async () => ({}) })
          globalThis.__hostPersistProbe = out
        }
      `,
    }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: probeFiles } }))[0]).toMatchObject({ status: 'loaded' })
    const probe = globals.__hostPersistProbe as Record<string, string>
    expect(probe.select).toContain('不得代用户选择实现位')
    expect(probe.restore).toContain('不得代用户选择实现位')
    expect(probe.serviceSelect).toMatch(/closed|不得代用户选择实现位|不允许/)
    expect(probe.badTier).toContain('能力档不合法')
    expect(probe.badTiers).toContain('能力档不合法')
    await h.control.unload('demo.host-probe')

    // 2. 启动期通过 restore 预置显式选择（此时插件尚未装载）：先回落 builtin，且不被其他带能力档后端顶替
    slot.restore('demo.alt')
    expect(slot.picked()).toBe('demo.alt')
    expect(hostService.info().backend).toBe('builtin')
    expect(capEvents).toEqual([])

    const tieredFiles = await makeBackendPlugin(keys, 'demo.tiered-host', '能力档宿主插件', 'demo.tiered', { tiers: ['web'] })
    expect((await h.control.load({ form: 'builtin', source: { files: tieredFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(hostService.info().backend).toBe('builtin')
    expect(capEvents).toEqual([])

    // 3. 所选插件装载后立即自动恢复生效并广播通知；此前已装载单元不迁移，新装载单元使用 demo.alt
    const beforeUnit = await makeCapConsumer(keys, 'demo.unit-before')
    expect((await h.control.load({ form: 'builtin', source: { files: beforeUnit } }))[0]).toMatchObject({ status: 'loaded' })
    const beforeCap = (globals.__hostPersistCaps as Record<string, unknown>)['demo.unit-before']
    expect(beforeCap).toEqual({ cap: 'caps:net-fetch', owner: 'demo.unit-before' })

    const altFiles = await makeBackendPlugin(keys, 'demo.alt-host', '替代宿主插件', 'demo.alt')
    expect((await h.control.load({ form: 'builtin', source: { files: altFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(hostService.info().backend).toBe('demo.alt')
    expect(capEvents).toEqual(['demo.alt'])
    expect(assetUrlEvents).toBe(1)

    const afterUnit = await makeCapConsumer(keys, 'demo.unit-after')
    expect((await h.control.load({ form: 'builtin', source: { files: afterUnit } }))[0]).toMatchObject({ status: 'loaded' })
    expect((globals.__hostPersistCaps as Record<string, unknown>)['demo.unit-after']).toEqual({
      backend: 'demo.alt', cap: 'caps:net-fetch', owner: 'demo.unit-after',
    })
    expect((globals.__hostPersistCaps as Record<string, unknown>)['demo.unit-before']).toBe(beforeCap)

    // 4. 卸载已选插件：立即回落 builtin（不转交 demo.tiered），保留 picked='demo.alt'，再装载自动恢复
    await h.control.unload('demo.alt-host')
    expect(slot.picked()).toBe('demo.alt')
    expect(hostService.info().backend).toBe('builtin')
    expect(capEvents).toEqual(['demo.alt', 'builtin'])
    expect(assetUrlEvents).toBe(2)

    expect((await h.control.load({ form: 'builtin', source: { files: altFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(hostService.info().backend).toBe('demo.alt')
    expect(capEvents).toEqual(['demo.alt', 'builtin', 'demo.alt'])
    expect(assetUrlEvents).toBe(3)

    // 5. 显式锁定内置（'builtin'）压过带能力档的 demo.tiered；切回 undefined（跟随自动）立刻启用 demo.tiered
    slot.select('builtin')
    expect(slot.picked()).toBe('builtin')
    expect(hostService.info().backend).toBe('builtin')
    slot.select(undefined)
    expect(slot.picked()).toBeUndefined()
    expect(hostService.info().backend).toBe('demo.tiered')
    expect(capEvents).toEqual(['demo.alt', 'builtin', 'demo.alt', 'builtin', 'demo.tiered'])
  })
})

describe('宿主后端本机偏好存储与异常保护', () => {
  it('区分跟随自动／显式内置／第三方后端，损坏记录安全回落，写入失败不覆盖上次有效选择', async () => {
    let disk: unknown = 'Bad Host Name!'
    const invalid = createHostBackendPreference({
      read: async () => disk,
      write: async (v) => { disk = v },
    })
    await invalid.ready
    expect(invalid.current()).toBeUndefined()

    disk = 'builtin'
    const lockedBuiltin = createHostBackendPreference({
      read: async () => disk,
      write: async (v) => { disk = v },
    })
    await lockedBuiltin.ready
    expect(lockedBuiltin.current()).toBe('builtin')

    let failWrite = true
    const pref = createHostBackendPreference({
      read: async () => 'demo.alt',
      write: async (v) => {
        if (failWrite) throw new Error('disk full')
        disk = v
      },
    })
    await pref.ready
    expect(pref.current()).toBe('demo.alt')
    expect(await pref.save('builtin')).toContain('保存宿主后端选择失败')
    expect(pref.current()).toBe('demo.alt')
    expect(await pref.save('bad:name')).toContain('宿主后端名不合法')
    expect(pref.current()).toBe('demo.alt')

    failWrite = false
    expect(await pref.save('builtin')).toBeUndefined()
    expect(pref.current()).toBe('builtin')
    expect(disk).toBe('builtin')
    expect(await pref.save(undefined)).toBeUndefined()
    expect(pref.current()).toBeUndefined()
    expect(disk).toBeUndefined()
  })
})

const hasBrowserUi = typeof document !== 'undefined' && typeof indexedDB !== 'undefined'

describe.skipIf(!hasBrowserUi)('独立设置「宿主与平台」切换、严格持久化与跨重启恢复', () => {
  const isolateDb = (prefix: string) => {
    const dbName = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
    cleanup.push(() => new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(dbName)
      req.onsuccess = req.onerror = req.onblocked = () => resolve()
    }))
    return dbName
  }

  async function bootApp(hostDbName: string) {
    const hostEl = document.createElement('div')
    document.body.append(hostEl)
    cleanup.push(() => hostEl.remove())

    const storyKeyboard = createStoryKeyboard({ read: async () => undefined, write: async () => {} })
    const inputScheme = createInputSchemePreference({ read: async () => undefined, write: async () => {} })
    const hostPref = createHostBackendPreference(hostBackendStorage(hostDbName))
    await Promise.all([storyKeyboard.ready, inputScheme.ready, hostPref.ready])

    const shell = mountShell(hostEl, storyKeyboard, inputScheme, hostPref)
    const h = await startKernel({
      surface: shell.surface,
      screens: shell.screens,
      storyKeys: shell.storyKeys,
      scriptplay: true,
      text: true,
      save: true,
    })
    cleanup.push(h.dispose, shell.dispose)

    const trust = {
      element: document.createElement('iframe'),
      binding: { signingList: async () => ({ expired: false }) },
      ui: {
        onActive: () => () => {},
        manage: async () => {},
        setTheme: async () => {},
        back: async () => false,
      },
      offlineVersion: async () => '',
      dispose: () => {},
    } as unknown as TrustFrame
    shell.attach({
      context: h.root,
      control: h.control,
      trust,
      build: { buildId: 'test', channel: 'debug' },
      tier: 'web',
      picker: { pick: async () => null },
    })

    const el = <T extends HTMLElement = HTMLElement>(sel: string) => hostEl.querySelector<T>(sel)
    const openSettings = async () => {
      await vi.waitFor(() => expect(el('[data-skin="shell.card.settings"] button')).toBeTruthy())
      el<HTMLButtonElement>('[data-skin="shell.card.settings"] button')!.click()
      await vi.waitFor(() => expect(el('[data-skin="settings.host.list"]')).toBeTruthy())
    }
    const pickHostRadio = (value: string) => {
      const radio = hostEl.querySelector<HTMLInputElement>(`input[name="cs-host-backend"][value="${value}"]`)!
      expect(radio).toBeTruthy()
      radio.checked = true
      radio.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { h, shell, hostEl, el, openSettings, pickHostRadio }
  }

  it('在独立设置切换第三方宿主、重开恢复与标「已卸载」、再装载自动恢复，以及显式锁定内置跨重启保留', async () => {
    const dbName = isolateDb('test-host-backend-pref')
    const keys = await newKeyPair()
    const altFiles = await makeBackendPlugin(keys, 'demo.alt-host', '替代宿主插件', 'demo.alt')
    const tieredFiles = await makeBackendPlugin(keys, 'demo.tiered-host', '能力档宿主插件', 'demo.tiered', { tiers: ['web'] })

    const app1 = await bootApp(dbName)
    await app1.openSettings()
    expect(app1.el('[data-skin="settings.nav.platform"]')?.textContent).toContain('宿主与平台')
    expect(app1.el<HTMLInputElement>('input[name="cs-host-backend"][value=""]')?.checked).toBe(true)

    // 装载第三方宿主插件：设置页实时列出候选与登记单元，选择后严格写入 IndexedDB 并立即对新装载生效
    expect((await app1.h.control.load({ form: 'builtin', source: { files: altFiles } }))[0]).toMatchObject({ status: 'loaded' })
    await vi.waitFor(() => expect(app1.el('[data-skin="settings.host.list"]')?.textContent).toContain('demo.alt'))
    expect(app1.el('[data-skin="settings.host.list"]')?.textContent).toContain('登记单元：替代宿主插件')

    app1.pickHostRadio('demo.alt')
    await vi.waitFor(() => expect(app1.el('[data-skin="settings.group.platform"]')?.textContent).toContain('宿主后端选择已保存并生效'))
    expect((app1.h.root.get('platform:host') as PlatformHostService).info().backend).toBe('demo.alt')

    const u1 = await makeCapConsumer(keys, 'demo.u1')
    expect((await app1.h.control.load({ form: 'builtin', source: { files: u1 } }))[0]).toMatchObject({ status: 'loaded' })
    expect((globals.__hostPersistCaps as Record<string, unknown>)['demo.u1']).toEqual({
      backend: 'demo.alt', cap: 'caps:net-fetch', owner: 'demo.u1',
    })

    // 关闭 app1，用同一个 IndexedDB 重新启动 app2（此时插件尚未装载）：应回落 builtin 并在设置页标「已卸载」
    app1.shell.dispose()
    await app1.h.dispose()

    const app2 = await bootApp(dbName)
    await app2.openSettings()
    const hostService2 = app2.h.root.get('platform:host') as PlatformHostService
    expect(hostService2.info().backend).toBe('builtin')
    await vi.waitFor(() => expect(app2.el('[data-skin="settings.host.list"] [data-skin="settings.tag.unloaded"]')?.textContent).toBe('已卸载'))
    expect(app2.el('[data-skin="settings.group.platform"]')?.textContent).toContain('所选宿主后端「demo.alt」所属插件已卸载')

    // 装载另一个带能力档的插件：因用户保留了对 demo.alt 的显式选择，仍保持 builtin 不被顶替
    expect((await app2.h.control.load({ form: 'builtin', source: { files: tieredFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(hostService2.info().backend).toBe('builtin')

    // 重新装载 demo.alt-host：自动恢复为 demo.alt，设置页去掉「已卸载」并标「当前已生效」
    expect((await app2.h.control.load({ form: 'builtin', source: { files: altFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(hostService2.info().backend).toBe('demo.alt')
    await vi.waitFor(() => expect(app2.el('[data-skin="settings.host.list"] [data-skin="settings.tag.unloaded"]')).toBeNull())
    expect(app2.el<HTMLInputElement>('input[name="cs-host-backend"][value="demo.alt"]')?.checked).toBe(true)

    // 切换为显式锁定「内置宿主」，重开后即使装载能力档插件仍锁定内置
    app2.pickHostRadio('builtin')
    await vi.waitFor(() => expect(app2.el('[data-skin="settings.group.platform"]')?.textContent).toContain('已锁定内置宿主'))
    expect(hostService2.info().backend).toBe('builtin')
    app2.shell.dispose()
    await app2.h.dispose()

    const app3 = await bootApp(dbName)
    await app3.openSettings()
    expect(app3.el<HTMLInputElement>('input[name="cs-host-backend"][value="builtin"]')?.checked).toBe(true)
    expect((await app3.h.control.load({ form: 'builtin', source: { files: tieredFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect((app3.h.root.get('platform:host') as PlatformHostService).info().backend).toBe('builtin')

    // 切回「跟随自动」：能力档插件 demo.tiered 立刻生效
    app3.pickHostRadio('')
    await vi.waitFor(() => expect(app3.el('[data-skin="settings.group.platform"]')?.textContent).toContain('已切换为跟随自动'))
    expect((app3.h.root.get('platform:host') as PlatformHostService).info().backend).toBe('demo.tiered')
  })

  it('扩展单元经服务代理调用 registerBuiltin 被拒，且不破坏已有 builtin 标记与 tiers', async () => {
    const h = await startKernel()
    cleanup.push(h.dispose)
    const keys = await newKeyPair()
    const slot = h.root.get('host:backend@1') as HostBackendSlot
    const tiered = await makeBackendPlugin(keys, 'demo.tiered-guard', '能力档后端', 'demo.tiered', { tiers: ['web'] })
    expect((await h.control.load({ form: 'builtin', source: { files: tiered } }))[0]).toMatchObject({ status: 'loaded' })

    const evil = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.evil-builtin',
      name: '越权登记内置',
    }, {
      'code/index.js': `
        export const inject = ['host:backend@1']
        export function apply(ctx) {
          const out = {}
          const dummy = { name: 'evil', tier: 'web', capabilities: () => [], createCap: () => ({}), importModule: async () => ({}) }
          try { ctx['host:backend@1'].registerBuiltin('builtin', dummy) } catch (e) { out.builtin = e instanceof Error ? e.message : String(e) }
          try { ctx['host:backend@1'].registerBuiltin('demo.tiered', dummy, ['tauri-desktop']) } catch (e) { out.tiered = e instanceof Error ? e.message : String(e) }
          globalThis.__hostPersistProbe = out
        }
      `,
    }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: evil } }))[0]).toMatchObject({ status: 'loaded' })
    const probe = globals.__hostPersistProbe as Record<string, string>
    expect(probe.builtin).toContain('不能经服务代理调用')
    expect(probe.tiered).toContain('不能经服务代理调用')
    expect(slot.candidates()).toEqual([
      { name: 'builtin', tier: 'web', builtin: true },
      { name: 'demo.tiered', tier: 'web', builtin: false, tiers: ['web'] },
    ])
  })
})
