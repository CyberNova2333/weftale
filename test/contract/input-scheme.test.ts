// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 第三方输入方案实现位 input:scheme@1 首批契约（设计文稿 §18 Platform、§28 Phase 4，doc-v1.126.0）：
// 覆盖注册＋用户选择、Guard 权限拦截、只读信号冻结与返回值清洗、异常安全退化、系统 Esc／返回按钮保底、
// 独立设置切换与严格事务持久化、卸载回落内置（保留玩家剧情键盘）与再装载自动恢复，以及编辑区／非剧情／独立信任页隔离。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSchemeInputRoute, sanitizeInputAction, standardInputRoute, type InputRoute, type InputSignal, type InputTarget } from '../../src/shared/input-route'
import { InputSchemeSlot } from '../../src/core/platform/input-scheme'
import { createStoryKeyboard, storyKeyStorage } from '../../src/shell/story-keyboard'
import { createInputSchemePreference, inputSchemeStorage } from '../../src/shell/input-scheme'
import { mountShell } from '../../src/shell/index'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

const customKeys = { advance: 'j', back: 'k', previous: 'u', next: 'i' }

const PLUGIN_BASE = {
  ...baseManifest,
  kind: 'plugin' as const,
  entry: 'code/index.js',
  targets: ['platform@1'],
  caps: [],
  budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
  writes: { hooks: [], intercepts: [], isolateProvides: [] },
}

const ZX_SCHEME_CODE = `
export const inject = ['input:scheme@1']
export function apply(ctx) {
  ctx['input:scheme@1'].register('demo.zx', {
    label: 'ZX 键盘方案',
    resolve(target, signal) {
      if (signal.type === 'key') {
        if (signal.key === 'x') return { type: 'back' }
        if (signal.key === 'z') {
          if (target === 'story') return { type: 'advance' }
          if (target === 'option') return { type: 'confirm' }
        }
        if (signal.key === 'w' && (target === 'choice' || target === 'option')) return { type: 'focus', direction: -1 }
        if (signal.key === 's' && (target === 'choice' || target === 'option')) return { type: 'focus', direction: 1 }
      }
      return undefined
    },
  })
}
`

describe('input:scheme@1 实现位、安全边界与权限拦截', () => {
  it('遵循注册＋用户选择：插件登记不自动替换 builtin，扩展调用 select／restore 被 Guard 拒绝，卸载回落并保留选择、再装自动恢复', async () => {
    const h = await startKernel()
    cleanup.push(h.dispose)
    const keys = await newKeyPair()
    const slot = h.root.get('input:scheme@1') as InputSchemeSlot
    const route = h.root.get('input:route') as InputRoute
    expect(slot).toBeDefined()
    expect(slot.current()?.name).toBe('builtin')
    expect(slot.picked()).toBeUndefined()
    expect(slot.candidates()).toEqual([{ name: 'builtin', label: '内置方案', builtin: true }])

    // 坏条目与非法名一律拒绝
    expect(() => slot.select('demo.missing')).toThrow('没有实现')
    expect(() => slot.restore('Bad Scheme!')).toThrow('输入方案名不合法')

    // 真实签名插件登记 demo.zx
    const pluginFiles = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.zx-plugin',
      name: 'ZX 输入插件',
      registers: [{ slot: 'input:scheme@1', name: 'demo.zx' }],
    }, { 'code/index.js': ZX_SCHEME_CODE }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: pluginFiles } }))[0]).toMatchObject({ status: 'loaded' })

    // 登记后绝不自动替换 builtin
    expect(slot.current()?.name).toBe('builtin')
    expect(slot.picked()).toBeUndefined()
    expect(slot.candidates()).toEqual([
      { name: 'builtin', label: '内置方案', builtin: true },
      { name: 'demo.zx', label: 'ZX 键盘方案', builtin: false },
    ])
    expect(h.control.implSource('input:scheme@1', 'demo.zx')?.name).toBe('ZX 输入插件')
    expect(route.resolve('story', { type: 'key', key: 'Enter' })).toEqual({ type: 'advance' })
    expect(route.resolve('story', { type: 'key', key: 'z' })).toBeUndefined()

    // 扩展单元试图代用户调用 select / restore、越权或登记坏条目均被拒绝
    const probeKey = '__weftaleInputSchemeProbe'
    const probePlugin = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.scheme-probe',
      name: '权限探针',
      registers: [{ slot: 'input:scheme@1', name: 'demo.probe' }],
    }, {
      'code/index.js': `
        export const inject = ['input:scheme@1']
        export function apply(ctx) {
          const slot = ctx['input:scheme@1']
          const out = {}
          try { slot.select('demo.zx') } catch (e) { out.select = e instanceof Error ? e.message : String(e) }
          try { slot.restore('demo.zx') } catch (e) { out.restore = e instanceof Error ? e.message : String(e) }
          try { slot.register('demo.zx', { resolve: () => undefined }) } catch (e) { out.undeclared = e instanceof Error ? e.message : String(e) }
          try { slot.register('demo.probe', { label: '   ', resolve: () => undefined }) } catch (e) { out.badLabel = e instanceof Error ? e.message : String(e) }
          try { slot.register('demo.probe', {}) } catch (e) { out.noResolve = e instanceof Error ? e.message : String(e) }
          slot.register('demo.probe', { label: '探针方案', resolve: () => undefined })
          try { slot.register('demo.probe', { resolve: () => undefined }) } catch (e) { out.dup = e instanceof Error ? e.message : String(e) }
          globalThis.${probeKey} = out
        }
      `,
    }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: probePlugin } }))[0]).toMatchObject({ status: 'loaded' })
    const probe = (globalThis as Record<string, unknown>)[probeKey] as Record<string, string>
    delete (globalThis as Record<string, unknown>)[probeKey]
    expect(probe.select).toContain('不得代用户选择实现位')
    expect(probe.restore).toContain('不得代用户选择实现位')
    expect(probe.undeclared).toContain('未在清单中声明该写边')
    expect(probe.badLabel).toContain('显示名')
    expect(probe.noResolve).toContain('缺少 resolve')
    expect(probe.dup).toContain('已有实现')
    expect(slot.current()?.name).toBe('builtin')
    await h.control.unload('demo.scheme-probe')

    // 另一插件声明并试图覆盖已被占用的同名方案 demo.zx：运行期报「已有实现」并被装载器回滚拒绝
    const dupPlugin = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.zx-dup',
      name: '重名插件',
      registers: [{ slot: 'input:scheme@1', name: 'demo.zx' }],
    }, { 'code/index.js': ZX_SCHEME_CODE }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: dupPlugin } }))[0]?.status).toBe('rejected')
    expect(slot.current()?.name).toBe('builtin')

    // 控制面选择后生效
    const events: string[] = []
    const off = slot.subscribe(() => events.push(`${slot.picked() ?? 'builtin'}=>${slot.current()?.name ?? 'none'}`))
    slot.select('demo.zx')
    expect(slot.current()?.name).toBe('demo.zx')
    expect(slot.picked()).toBe('demo.zx')
    expect(route.resolve('story', { type: 'key', key: 'z' })).toEqual({ type: 'advance' })
    expect(route.resolve('story', { type: 'key', key: 'Enter' })).toBeUndefined()

    // 卸载所选插件：立即回落 builtin，同时保留 picked 以便后续再装载自动恢复
    await h.control.unload('demo.zx-plugin')
    expect(slot.current()?.name).toBe('builtin')
    expect(slot.picked()).toBe('demo.zx')
    expect(route.resolve('story', { type: 'key', key: 'Enter' })).toEqual({ type: 'advance' })
    expect(route.resolve('story', { type: 'key', key: 'z' })).toBeUndefined()

    // 重新装载：自动恢复生效
    expect((await h.control.load({ form: 'builtin', source: { files: pluginFiles } }))[0]).toMatchObject({ status: 'loaded' })
    expect(slot.current()?.name).toBe('demo.zx')
    expect(route.resolve('story', { type: 'key', key: 'z' })).toEqual({ type: 'advance' })

    // 切回 builtin 后清空 picked
    slot.select('builtin')
    expect(slot.picked()).toBeUndefined()
    expect(slot.current()?.name).toBe('builtin')
    off()
    expect(events.length).toBeGreaterThanOrEqual(4)
  })

  it('只读信号冻结防篡改、返回值按目标严格清洗、抛错退化为 undefined，且系统 Esc 与返回按钮点击始终保留', () => {
    // sanitizeInputAction 矩阵校验
    expect(sanitizeInputAction('story', { type: 'advance', extra: 1 })).toEqual({ type: 'advance' })
    expect(sanitizeInputAction('control', { type: 'advance' })).toBeUndefined()
    expect(sanitizeInputAction('choice', { type: 'advance' })).toBeUndefined()
    expect(sanitizeInputAction('story', { type: 'confirm' })).toBeUndefined()
    expect(sanitizeInputAction('choice', { type: 'confirm' })).toBeUndefined()
    expect(sanitizeInputAction('choice', { type: 'confirm', index: 0 })).toEqual({ type: 'confirm', index: 0 })
    expect(sanitizeInputAction('choice', { type: 'confirm', index: -1 })).toBeUndefined()
    expect(sanitizeInputAction('choice', { type: 'confirm', index: 1.5 })).toBeUndefined()
    expect(sanitizeInputAction('option', { type: 'confirm' })).toEqual({ type: 'confirm' })
    expect(sanitizeInputAction('option', { type: 'focus', direction: -1 })).toEqual({ type: 'focus', direction: -1 })
    expect(sanitizeInputAction('option', { type: 'focus', direction: 2 })).toBeUndefined()
    expect(sanitizeInputAction('story', { type: 'focus', direction: 1 })).toBeUndefined()
    expect(sanitizeInputAction('control', { type: 'back' })).toEqual({ type: 'back' })
    expect(sanitizeInputAction('invalid' as InputTarget, { type: 'back' })).toBeUndefined()
    expect(sanitizeInputAction('story', null)).toBeUndefined()

    let seenSignal: unknown
    let mutateError = false
    let active: { name: string; impl: { resolve(target: InputTarget, signal: InputSignal): unknown } } = {
      name: 'demo:inspect',
      impl: {
        resolve(_target, signal) {
          seenSignal = signal
          try {
            ;(signal as { key?: string }).key = 'tampered'
          } catch {
            mutateError = true
          }
          // 故意返回非法动作以测试清洗
          return { type: 'advance' }
        },
      },
    }
    const route = createSchemeInputRoute(() => active as never, standardInputRoute)

    // 传入带有额外坐标字段的信号，插件必须只收到剥离坐标的冻结快照
    const withExtra = { type: 'two-finger-tap', x: 120, y: 340 } as unknown as InputSignal
    expect(route.resolve('control', withExtra)).toBeUndefined() // control 上 advance 被清洗掉
    expect(Object.isFrozen(seenSignal)).toBe(true)
    expect(mutateError).toBe(true)
    expect('x' in (seenSignal as object)).toBe(false)
    expect(seenSignal).toEqual({ type: 'two-finger-tap' })

    // 抛错方案安全退化为 undefined，同时 Esc 与 back-click 始终保底返回
    active = {
      name: 'demo:throwing',
      impl: {
        resolve() {
          throw new Error('插件异常')
        },
      },
    }
    expect(route.resolve('story', { type: 'key', key: 'a' })).toBeUndefined()
    expect(route.resolve('story', { type: 'click' })).toBeUndefined()
    for (const target of ['story', 'choice', 'option', 'back', 'control'] as const) {
      expect(route.resolve(target, { type: 'key', key: 'Escape' })).toEqual({ type: 'back' })
    }
    expect(route.resolve('back', { type: 'click' })).toEqual({ type: 'back' })
  })

  it('输入方案偏好存储：坏记录回落 builtin，等待事务完成再更新，写入失败提示并保持原选择', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const storage = { read: async () => 'Invalid Name!', write: vi.fn(() => pending) }
    const pref = createInputSchemePreference(storage)
    await pref.ready
    expect(pref.current()).toBeUndefined()

    const saving = pref.save('demo.zx')
    await vi.waitFor(() => expect(storage.write).toHaveBeenCalledWith('demo.zx'))
    // 事务未完成前不提前切换状态
    expect(pref.current()).toBeUndefined()
    finish()
    expect(await saving).toBeUndefined()
    expect(pref.current()).toBe('demo.zx')

    // 写入失败保留上次生效值
    storage.write.mockImplementation(() => Promise.reject(new Error('磁盘不可写')))
    expect(await pref.save('demo.other')).toContain('保存输入方案失败')
    expect(pref.current()).toBe('demo.zx')

    // 非法名称拒绝
    expect(await pref.save('Bad Name')).toContain('输入方案名不合法')
    expect(pref.current()).toBe('demo.zx')
  })
})

const pressKey = (target: EventTarget, value: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }))

describe.skipIf(typeof document === 'undefined')('独立设置页、剧情游玩、持久化重启与安全隔离端到端契约', () => {
  function isolateDb(prefix: string) {
    const name = `${prefix}-${crypto.randomUUID()}`
    cleanup.push(() => new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    }))
    return name
  }

  async function bootApp(keysDb: string, schemeDb: string) {
    const host = document.createElement('div')
    document.body.append(host)
    cleanup.push(() => host.remove())
    const keyboard = createStoryKeyboard(storyKeyStorage(keysDb))
    const schemePref = createInputSchemePreference(inputSchemeStorage(schemeDb))
    await Promise.all([keyboard.ready, schemePref.ready])
    const shell = mountShell(host, keyboard, schemePref)
    const h = await startKernel({
      surface: shell.surface,
      screens: shell.screens,
      storyKeys: shell.storyKeys,
      scriptplay: true,
      text: true,
      save: true,
    })
    cleanup.push(h.dispose, shell.dispose)

    let showTrust!: (shown: boolean) => void
    const trustBack = vi.fn(async () => {})
    const trust = {
      element: document.createElement('iframe'),
      binding: { signingList: async () => ({ expired: false }) },
      ui: {
        setTheme: async () => {},
        back: trustBack,
        onActive(fn: typeof showTrust) {
          showTrust = fn
          return () => {}
        },
      },
    } as unknown as TrustFrame
    shell.attach({
      context: h.root,
      control: h.control,
      trust,
      tier: 'web',
      picker: { pick: async () => null },
      build: { buildId: 'test', channel: 'debug' },
    })

    const say = (text: string) => ({ op: 'core:say', args: { text } })
    const graph = {
      ir: '1.0',
      id: 'demo:scheme-story',
      entry: 'start',
      nodes: {
        start: {
          body: [
            say('开场台词'),
            {
              op: 'core:choice',
              args: {
                options: [
                  { text: '甲路线', edge: 'a' },
                  { text: '封锁项', edge: 'locked' },
                  { text: '乙路线', edge: 'b' },
                ],
              },
            },
          ],
        },
        a: { body: [say('甲终点')] },
        b: { body: [say('乙终点')] },
      },
      edges: [
        { id: 'a', from: 'start', to: 'a' },
        { id: 'locked', from: 'start', to: 'a', when: { flag: 'demo:unlock', op: 'set' }, unmet: 'disable' },
        { id: 'b', from: 'start', to: 'b' },
      ],
    }
    const storyFiles = await makeUnit({
      ...baseManifest,
      id: 'demo.scheme-story',
      kind: 'datapack',
      ir: '^1',
      flagNamespaces: ['demo'],
    }, {
      'data/script/graphs/demo/scheme-story.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/scheme-story.json': JSON.stringify({ value: { title: '方案章节', entry: 'demo:scheme-story' } }),
    })
    expect((await h.control.load({ form: 'builtin', source: { files: storyFiles } }))[0]?.status).toBe('loaded')

    const el = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)
    const openSettings = async () => {
      await vi.waitFor(() => expect(el('[data-skin="shell.card.settings"] button')).toBeTruthy())
      el<HTMLButtonElement>('[data-skin="shell.card.settings"] button')!.click()
      await vi.waitFor(() => expect(el('[data-skin="settings.scheme.list"]')).toBeTruthy())
    }
    const backHome = () => el<HTMLButtonElement>('[data-skin="navigator.back"]')?.click()
    const pickSchemeRadio = (value: string) => {
      const radio = host.querySelector<HTMLInputElement>(`input[name="cs-input-scheme"][value="${value}"]`)!
      expect(radio).toBeTruthy()
      radio.checked = true
      radio.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { h, shell, host, el, openSettings, backHome, pickSchemeRadio, showTrust, trustBack }
  }

  it('在设置页切换第三方方案、剧情按所选方案响应且保护 Esc／编辑区／非剧情／信任页，卸载回落恢复玩家改键、重启与再装自动恢复', async () => {
    const keysDb = isolateDb('test-scheme-keys')
    const schemeDb = isolateDb('test-scheme-pref')
    const keys = await newKeyPair()
    const zxPluginFiles = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.zx-plugin',
      name: 'ZX 输入插件',
      registers: [{ slot: 'input:scheme@1', name: 'demo.zx' }],
    }, { 'code/index.js': ZX_SCHEME_CODE }, keys)

    const app1 = await bootApp(keysDb, schemeDb)
    // 1. 先配置玩家自己的剧情键盘（j/k/u/i）并保存
    await app1.openSettings()
    const kbSection = app1.el('[data-skin="settings.group.keyboard"]')!
    for (const [action, keyVal] of Object.entries(customKeys)) {
      const select = kbSection.querySelector<HTMLSelectElement>('#cs-story-key-' + action)!
      select.value = keyVal
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    kbSection.querySelector<HTMLButtonElement>('[data-skin="settings.button.save-keys"]')!.click()
    await vi.waitFor(() => expect(kbSection.textContent).toContain('剧情键位已保存。'))

    // 2. 装载第三方输入方案插件：设置页立刻展示候选与来源，但保持「内置方案」生效
    expect((await app1.h.control.load({ form: 'builtin', source: { files: zxPluginFiles } }))[0]).toMatchObject({ status: 'loaded' })
    await vi.waitFor(() => expect(app1.el('[data-skin="settings.scheme.list"]')?.textContent).toContain('ZX 键盘方案（demo.zx）'))
    expect(app1.el('[data-skin="settings.scheme.list"]')?.textContent).toContain('登记单元：ZX 输入插件')
    expect(app1.el<HTMLInputElement>('input[name="cs-input-scheme"][value="builtin"]')?.checked).toBe(true)

    // 3. 手动在设置页切换到第三方方案 demo.zx
    app1.pickSchemeRadio('demo.zx')
    await vi.waitFor(() => expect(kbSection.textContent).toContain('输入方案已保存并生效。'))
    expect(app1.el<HTMLInputElement>('input[name="cs-input-scheme"][value="demo.zx"]')?.checked).toBe(true)

    // 4. 返回主页：确认非剧情界面的弹窗不受第三方方案 x 键影响，Esc 照常关闭
    app1.backHome()
    await vi.waitFor(() => expect(app1.el('.home-chapter button')).toBeTruthy())
    app1.el<HTMLButtonElement>('[data-skin="shell.capsule.log"]')!.click()
    expect(app1.el('.modal-mask')).toBeTruthy()
    pressKey(app1.el('.modal-mask')!, 'x')
    expect(app1.el('.modal-mask')).toBeTruthy()
    pressKey(app1.el('.modal-mask')!, 'Escape')
    expect(app1.el('.modal-mask')).toBeNull()

    // 5. 进入剧情：按 demo:zx 的 z/x/w/s 响应；旧键 j/Enter/click 均不推进；Esc、关闭按钮、编辑区、信任页均受保护
    app1.el<HTMLButtonElement>('.home-chapter button')!.click()
    const line = () => app1.el('.adv-dialog-text')?.textContent
    const ready = () => new Promise(resolve => setTimeout(resolve, 180))
    await vi.waitFor(() => expect(line()).toBe('开场台词'))
    await ready()
    const stage = app1.shell.surface

    // 内置改键 j 与 Enter/click 都不推进
    pressKey(stage, 'j')
    pressKey(stage, 'Enter')
    app1.el<HTMLElement>('.adv-dialog-panel')!.click()
    expect(line()).toBe('开场台词')

    // x 打开播放菜单，再用 x 关闭
    pressKey(stage, 'x')
    expect(app1.el('.modal-mask')).toBeTruthy()
    pressKey(stage, 'x')
    expect(app1.el('.modal-mask')).toBeNull()

    // 系统 Escape 始终可打开与关闭弹窗，且显式关闭按钮点击始终可用
    pressKey(stage, 'Escape')
    expect(app1.el('.modal-mask')).toBeTruthy()
    pressKey(stage, 'Escape')
    expect(app1.el('.modal-mask')).toBeNull()
    app1.el<HTMLButtonElement>('[data-skin="shell.capsule.log"]')!.click()
    expect(app1.el('.modal-mask')).toBeTruthy()
    app1.el<HTMLButtonElement>('[data-skin="modal.button.close"]')!.click()
    expect(app1.el('.modal-mask')).toBeNull()

    // 播放设置抽屉：焦点在滑块（编辑区）时 x 不关闭抽屉；非编辑区 x 关闭抽屉
    app1.el<HTMLButtonElement>('[data-skin="dialog.tool.settings"]')!.click()
    await vi.waitFor(() => expect(app1.el('.settings-drawer')).toBeTruthy())
    const slider = app1.el<HTMLInputElement>('.settings-drawer input[type="range"]')!
    pressKey(slider, 'x')
    expect(app1.el('.settings-drawer')).toBeTruthy()
    pressKey(app1.el('.settings-drawer .settings-title')!, 'x')
    expect(app1.el('.settings-drawer')).toBeNull()

    // 独立信任页隔离：z / x 均被隔离，系统 Escape 正常转发 trustBack
    app1.showTrust(true)
    pressKey(stage, 'z')
    pressKey(stage, 'x')
    expect(app1.trustBack).not.toHaveBeenCalled()
    expect(app1.el('.modal-mask')).toBeNull()
    pressKey(stage, 'Escape')
    expect(app1.trustBack).toHaveBeenCalledOnce()
    app1.showTrust(false)
    await ready()
    expect(line()).toBe('开场台词')

    // z 推进到分支，s/w 跳过禁用项切换焦点，z 确认「乙路线」
    pressKey(stage, 'z')
    await vi.waitFor(() => expect(app1.host.querySelectorAll('.adv-choice-option')).toHaveLength(3))
    await ready()
    const choices = [...stage.querySelectorAll<HTMLButtonElement>('.adv-choice-option')]
    expect(choices[1]!.disabled).toBe(true)
    pressKey(choices[0]!, 's')
    expect(document.activeElement).toBe(choices[2])
    pressKey(choices[2]!, 'w')
    expect(document.activeElement).toBe(choices[0])
    pressKey(choices[0]!, 'w')
    expect(document.activeElement).toBe(choices[2])
    pressKey(choices[2]!, 'z')
    await vi.waitFor(() => expect(line()).toBe('乙终点'))

    // 6. 卸载已选插件：立即回落内置并恢复玩家保存的 j/k 剧情键盘，设置页标「已卸载」
    await app1.h.control.unload('demo.zx-plugin')
    await ready()
    pressKey(stage, 'x')
    expect(app1.el('.modal-mask')).toBeNull()
    pressKey(stage, 'k') // 玩家的自定义返回键立即生效！
    expect(app1.el('.modal-mask')).toBeTruthy()
    app1.el<HTMLButtonElement>('[data-skin="modal.button.home"]')!.click()
    await app1.openSettings()
    await vi.waitFor(() => expect(app1.el('[data-skin="settings.scheme.list"] [data-skin="settings.tag.unloaded"]')?.textContent).toBe('已卸载'))

    // 7. 模拟应用冷重启（全新外壳与内核读取同一隔离数据库）：卸载态仍记住选择、再装载自动恢复
    app1.shell.dispose()
    await app1.h.dispose()

    const app2 = await bootApp(keysDb, schemeDb)
    await app2.openSettings()
    await vi.waitFor(() => expect(app2.el('[data-skin="settings.scheme.list"] [data-skin="settings.tag.unloaded"]')?.textContent).toBe('已卸载'))
    // 再装载插件后自动恢复为当前生效方案
    expect((await app2.h.control.load({ form: 'builtin', source: { files: zxPluginFiles } }))[0]).toMatchObject({ status: 'loaded' })
    await vi.waitFor(() => {
      const list = app2.el('[data-skin="settings.scheme.list"]')!
      expect(list.querySelector('[data-skin="settings.tag.unloaded"]')).toBeNull()
      expect(app2.el<HTMLInputElement>('input[name="cs-input-scheme"][value="demo.zx"]')?.checked).toBe(true)
    })
    expect((app2.h.root.get('input:route') as InputRoute).resolve('story', { type: 'key', key: 'z' })).toEqual({ type: 'advance' })

    // 8. 在设置页切回「内置方案」：立即恢复玩家剧情键盘 j/k/u/i，重启后保持内置
    app2.pickSchemeRadio('builtin')
    await vi.waitFor(() => expect(app2.el('[data-skin="settings.group.keyboard"]')?.textContent).toContain('已切换为内置方案，剧情键盘设置已生效。'))
    expect((app2.h.root.get('input:route') as InputRoute).resolve('story', { type: 'key', key: 'j' })).toEqual({ type: 'advance' })
    expect((app2.h.root.get('input:route') as InputRoute).resolve('story', { type: 'key', key: 'z' })).toBeUndefined()

    const verifyPref = createInputSchemePreference(inputSchemeStorage(schemeDb))
    await verifyPref.ready
    expect(verifyPref.current()).toBeUndefined()
  })

  it('扩展单元经服务代理调用 registerBuiltin 被拒，且不破坏已有 builtin 标记', async () => {
    const h = await startKernel()
    cleanup.push(h.dispose)
    const keys = await newKeyPair()
    const slot = h.root.get('input:scheme@1') as InputSchemeSlot
    const zx = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.zx-guard',
      name: 'ZX 插件',
      registers: [{ slot: 'input:scheme@1', name: 'demo.zx' }],
    }, { 'code/index.js': ZX_SCHEME_CODE }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: zx } }))[0]).toMatchObject({ status: 'loaded' })

    const keyName = '__weftaleInputBuiltinProbe'
    const evil = await makeUnit({
      ...PLUGIN_BASE,
      id: 'demo.evil-scheme-builtin',
      name: '越权输入方案',
    }, {
      'code/index.js': `
        export const inject = ['input:scheme@1']
        export function apply(ctx) {
          const out = {}
          const dummy = { resolve: () => undefined }
          try { ctx['input:scheme@1'].registerBuiltin('builtin', dummy) } catch (e) { out.builtin = e instanceof Error ? e.message : String(e) }
          try { ctx['input:scheme@1'].registerBuiltin('demo.zx', dummy) } catch (e) { out.zx = e instanceof Error ? e.message : String(e) }
          globalThis.${keyName} = out
        }
      `,
    }, keys)
    expect((await h.control.load({ form: 'builtin', source: { files: evil } }))[0]).toMatchObject({ status: 'loaded' })
    const out = (globalThis as Record<string, unknown>)[keyName] as Record<string, string>
    delete (globalThis as Record<string, unknown>)[keyName]
    expect(out.builtin).toContain('不能经服务代理调用')
    expect(out.zx).toContain('不能经服务代理调用')
    expect(slot.candidates()).toEqual([
      { name: 'builtin', label: '内置方案', builtin: true },
      { name: 'demo.zx', label: 'ZX 键盘方案', builtin: false },
    ])
  })
})
