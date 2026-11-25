import { afterEach, describe, expect, it, vi } from 'vitest'
import { createInputRoute, type InputRoute } from '../../src/shared/input-route'
import { DEFAULT_STORY_KEYS, storyKeysError } from '../../src/shared/story-keys'
import { createStoryKeyboard, storyKeyStorage } from '../../src/shell/story-keyboard'
import { mountShell } from '../../src/shell'
import type { TrustFrame } from '../../src/host/shared/trust-frame'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'

const custom = { advance: 'j', back: 'k', previous: 'u', next: 'i' }
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

it('整组校验也检查默认别名和保留键，允许交换，读到坏记录回退', async () => {
  expect(storyKeysError({ ...DEFAULT_STORY_KEYS, back: ' ' })).toContain('「推进／确认」和「返回」')
  for (const key of ['Tab', '2', 'a', 's', 'l', 'Escape']) expect(storyKeysError({ ...custom, advance: key })).toBeTruthy()
  let finish!: () => void
  const written = new Promise<void>(resolve => { finish = resolve })
  const storage = { read: async () => '{', write: vi.fn(() => written) }
  const store = createStoryKeyboard(storage)
  await store.ready
  expect(store.current()).toEqual(DEFAULT_STORY_KEYS)
  const swapped = { ...DEFAULT_STORY_KEYS, previous: 'ArrowDown', next: 'ArrowUp' }
  const saving = store.save(swapped)
  await vi.waitFor(() => expect(storage.write).toHaveBeenCalledOnce())
  expect(store.current()).toEqual(DEFAULT_STORY_KEYS)
  finish()
  expect(await saving).toBeUndefined()
  const route = createInputRoute(store.current)
  expect(route.resolve('choice', { type: 'key', key: 'ArrowUp' })).toEqual({ type: 'focus', direction: 1 })
  expect(route.resolve('option', { type: 'gamepad', button: 12 })).toEqual({ type: 'focus', direction: -1 })
  expect(route.resolve('option', { type: 'key', key: '3' })).toEqual({ type: 'confirm', index: 2 })
  expect(await store.save({ ...custom, next: 'k' })).toContain('「返回」和「下一选项」')
  storage.write.mockImplementation(() => { throw new Error('不可写') })
  expect(await store.save(custom)).toContain('保存失败')
  expect(store.current()).toEqual(swapped)

  // 并发 save 串行排队：先发后至的慢写不会覆盖后发先完成的键位
  let finishFirst!: () => void
  const firstGate = new Promise<void>((r) => { finishFirst = r })
  let calls = 0
  let lastSaved: unknown
  const queued = createStoryKeyboard({
    read: async () => DEFAULT_STORY_KEYS,
    write: async (keys) => {
      if (++calls === 1) await firstGate
      lastSaved = keys
    },
  })
  await queued.ready
  const slowSave = queued.save({ advance: 'z', back: 'x', previous: 'q', next: 'e' })
  const fastSave = queued.save(custom)
  await vi.waitFor(() => expect(calls).toBe(1))
  finishFirst()
  expect(await Promise.all([slowSave, fastSave])).toEqual([undefined, undefined])
  expect(lastSaved).toEqual(custom)
  expect(queued.current()).toEqual(custom)
})

const key = (target: EventTarget, value: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init }))

async function app(database: string) {
  const host = document.createElement('div')
  document.body.append(host)
  cleanup.push(() => host.remove())
  const keyboard = createStoryKeyboard(storyKeyStorage(database))
  await keyboard.ready
  const shell = mountShell(host, keyboard)
  const h = await startKernel({ surface: shell.surface, screens: shell.screens, storyKeys: shell.storyKeys, scriptplay: true, text: true, save: true })
  cleanup.push(h.dispose, shell.dispose)
  let showTrust!: (shown: boolean) => void
  const trustBack = vi.fn(async () => {})
  const trust = { element: document.createElement('iframe'), binding: { signingList: async () => ({ expired: false }) },
    ui: { setTheme: async () => {}, back: trustBack, onActive(fn: typeof showTrust) { showTrust = fn; return () => {} } } } as unknown as TrustFrame
  shell.attach({ context: h.root, control: h.control, trust, tier: 'web', picker: { pick: async () => null }, build: { buildId: 'test', channel: 'debug' } })
  const button = (sel: string) => host.querySelector<HTMLButtonElement>(sel)!
  const route = h.root.get('input:route') as InputRoute
  async function settings() {
    await vi.waitFor(() => expect(button('[data-skin="shell.card.settings"] button')).toBeTruthy())
    button('[data-skin="shell.card.settings"] button').click()
    await vi.waitFor(() => expect(button('#cs-story-key-advance')).toBeTruthy())
    const section = host.querySelector<HTMLElement>('[data-skin="settings.group.keyboard"]')!
    const fields = [...section.querySelectorAll('select')]
    function set(id: string, value: string) {
      const field = section.querySelector<HTMLSelectElement>('#cs-story-key-' + id)!
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const [save, reset] = section.querySelectorAll('button')
    return { set, save: save!, reset: reset!, fields, section }
  }
  return { h, shell, host, route, button, settings, showTrust, trustBack }
}

describe.skipIf(typeof document === 'undefined')('实际设置页与剧情键盘', () => {
  function isolate() {
    const name = 'test-story-keys-' + crypto.randomUUID()
    cleanup.push(() => new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error)
    }))
    return name
  }

  it('指出冲突、整组保存；重建外壳读回四组选择，一键恢复默认', async () => {
    const database = isolate()
    const first = await app(database)
    const ui = await first.settings()
    ui.set('next', 'ArrowUp')
    expect(ui.section.textContent).toContain('「上一选项」和「下一选项」')
    expect(ui.save.disabled).toBe(true)
    expect(first.shell.storyKeys()).toEqual(DEFAULT_STORY_KEYS)
    for (const [action, value] of Object.entries(custom)) ui.set(action, value)
    ui.save.click()
    await vi.waitFor(() => expect(ui.section.textContent).toContain('剧情键位已保存。'))
    expect(first.route.resolve('story', { type: 'key', key: 'j' })).toEqual({ type: 'advance' })
    key(ui.fields[0]!, 'k')
    expect(ui.section.isConnected).toBe(true)
    first.shell.dispose()
    const reopened = await app(database)
    const saved = await reopened.settings()
    expect(saved.fields.map(f => f.value)).toEqual(Object.values(custom))
    saved.reset.click()
    await vi.waitFor(() => expect(saved.section.textContent).toContain('已恢复默认剧情键位。'))
    expect(saved.fields.every(f => f.value === '')).toBe(true)
    expect(reopened.route.resolve('story', { type: 'key', key: 'j' })).toBeUndefined()
    const restored = createStoryKeyboard(storyKeyStorage(database))
    await restored.ready
    expect(restored.current()).toEqual(DEFAULT_STORY_KEYS)
  })

  it('剧情使用新键，分支跳过禁用项；抽屉、弹窗和信任页截住各自的按键', async () => {
    const database = isolate()
    const a = await app(database)
    const ui = await a.settings()
    for (const [action, value] of Object.entries(custom)) ui.set(action, value)
    ui.save.click()
    await vi.waitFor(() => expect(ui.section.textContent).toContain('剧情键位已保存。'))
    a.button('[data-skin="navigator.back"]').click()
    const say = (text: string) => ({ op: 'core:say', args: { text } })
    const graph = { ir: '1.0', id: 'demo:keys', entry: 'start', nodes: {
      start: { body: [say('路口'), { op: 'core:choice', args: { options: [
        { text: '左', edge: 'left' }, { text: '锁', edge: 'locked' }, { text: '右', edge: 'right' },
      ] } }] }, left: { body: [say('左边')] }, right: { body: [say('右边')] },
    }, edges: [{ id: 'left', from: 'start', to: 'left' }, { id: 'locked', from: 'start', to: 'left', when: { flag: 'demo:key', op: 'set' }, unmet: 'disable' }, { id: 'right', from: 'start', to: 'right' }] }
    const files = await makeUnit({ ...baseManifest, id: 'demo.keys', kind: 'datapack', ir: '^1', flagNamespaces: ['demo'] }, {
      'data/script/graphs/demo/keys.json': JSON.stringify({ value: graph }),
      'data/script/chapters/demo/keys.json': JSON.stringify({ value: { title: '路口', entry: 'demo:keys' } }),
    })
    expect((await a.h.control.load({ form: 'builtin', source: { files } }))[0]?.status).toBe('loaded')
    await vi.waitFor(() => expect(a.button('.home-chapter button')).toBeTruthy())
    a.button('.home-chapter button').click()
    const text = () => a.host.querySelector('.adv-dialog-text')?.textContent
    const ready = () => new Promise(resolve => setTimeout(resolve, 180))
    await vi.waitFor(() => expect(text()).toBe('路口'))
    await ready()
    const stage = a.shell.surface
    for (const old of ['Enter', ' ']) key(stage, old)
    key(stage, 'j', { ctrlKey: true })
    key(stage, 'j', { repeat: true })
    key(stage, 'j', { isComposing: true })
    expect(text()).toBe('路口')
    key(stage, 'k')
    expect(a.button('.modal-mask')).toBeTruthy()
    key(stage, 'j')
    key(stage, 'k')
    expect(a.button('.modal-mask')).toBeNull()
    const settings = [...stage.querySelectorAll('button')].find(b => b.textContent === '设置')!
    settings.click()
    expect(a.button('.settings-drawer')).toBeTruthy()
    key(stage, 'j')
    key(stage, 'k')
    expect(a.button('.settings-drawer')).toBeNull()
    a.showTrust(true)
    key(stage, 'j')
    key(stage, 'k')
    expect(a.trustBack).not.toHaveBeenCalled()
    key(stage, 'Escape')
    expect(a.trustBack).toHaveBeenCalledOnce()
    a.showTrust(false)
    await ready()
    expect(text()).toBe('路口')
    key(stage, 'j')
    await vi.waitFor(() => expect(a.button('.adv-choice-option')).toBeTruthy())
    await ready()
    const choices = [...stage.querySelectorAll<HTMLButtonElement>('.adv-choice-option')]
    expect(choices[1]!.disabled).toBe(true)
    // 取消原生按钮的默认点击，否则替换后的回车／空格仍可能选中分支。
    for (const old of ['Enter', ' ']) expect(key(choices[0]!, old)).toBe(false)
    expect(choices[0]!.isConnected).toBe(true)
    key(choices[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(choices[0])
    key(choices[0]!, 'i')
    expect(document.activeElement).toBe(choices[2])
    key(choices[2]!, 'u')
    expect(document.activeElement).toBe(choices[0])
    key(choices[0]!, 'u')
    expect(document.activeElement).toBe(choices[2])
    key(choices[2]!, 'j')
    await vi.waitFor(() => expect(text()).toBe('右边'))
  })
})
