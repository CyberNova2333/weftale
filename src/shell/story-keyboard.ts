// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 剧情按键是本机偏好。四个动作一起校验、一起写入，以便直接交换两个动作的键。
import { h } from '../shared/dom'
import { ASSIGNABLE_KEYS, DEFAULT_ACTION_KEYS, DEFAULT_STORY_KEYS, STORY_ACTION_LABELS, STORY_ACTIONS, storyKeyLabel, storyKeysError, type StoryKeys } from '../shared/story-keys'

// 只在事务完成后确认保存。移动端结束进程时，尚在 WebView 内存中的写入可能丢失。
export function storyKeyStorage(name = 'adv.shell.storyKeys') {
  const store = 'keyboard'
  async function access(keys?: StoryKeys): Promise<unknown> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(store)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const tx = keys ? db.transaction(store, 'readwrite', { durability: 'strict' }) : db.transaction(store)
        const objectStore = tx.objectStore(store)
        const request = keys ? objectStore.put(keys, 'bindings') : objectStore.get('bindings')
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error ?? new Error('剧情键位事务已中止'))
      })
    } finally {
      db.close()
    }
  }
  return { read: () => access(), write: (keys: StoryKeys) => access(keys) }
}

export function createStoryKeyboard(storage = storyKeyStorage()) {
  let current = DEFAULT_STORY_KEYS
  const ready = storage.read().then(keys => {
    if (!storyKeysError(keys)) current = Object.freeze(keys as StoryKeys)
  }).catch(() => { /* 本机存储不可读时仍可用默认键游玩。 */ })
  let queue: Promise<unknown> = ready
  return {
    ready,
    current: () => current,
    save(keys: StoryKeys): Promise<string | undefined> {
      const error = storyKeysError(keys)
      if (error) return Promise.resolve(error)
      const snapshot = Object.freeze({ ...keys })
      const task = queue.then(async (): Promise<string | undefined> => {
        try {
          await storage.write(snapshot)
        } catch {
          return '保存失败，请检查本机存储后重试。当前键位仍然有效。'
        }
        current = snapshot
        return undefined
      })
      queue = task.then(() => undefined, () => undefined)
      return task
    },
  }
}

export function storyKeyboardSection(keyboard: ReturnType<typeof createStoryKeyboard>) {
  const draft = { ...keyboard.current() }
  const status = h('p', { class: 'settings-hint', role: 'status' })
  const save = h('button', { type: 'button', class: 'btn primary', 'data-skin': 'settings.button.save-keys', disabled: true, onclick: () => apply(draft) }, '保存剧情键位')
  const selects = new Map<string, HTMLSelectElement>()
  const reset = h('button', { type: 'button', class: 'btn', 'data-skin': 'settings.button.reset-keys', disabled: true, onclick: () => apply(DEFAULT_STORY_KEYS) }, '恢复默认剧情键位')
  function editing(enabled: boolean) {
    reset.disabled = !enabled
    for (const select of selects.values()) select.disabled = !enabled
    save.disabled = !enabled || Boolean(storyKeysError(draft)) || STORY_ACTIONS.every(a => draft[a] === keyboard.current()[a])
  }
  function showCurrent() {
    Object.assign(draft, keyboard.current())
    for (const action of STORY_ACTIONS) selects.get(action)!.value = draft[action]
    editing(true)
  }
  async function apply(keys: StoryKeys) {
    editing(false)
    status.textContent = '正在保存剧情键位…'
    const error = await keyboard.save(keys)
    if (error) {
      status.textContent = error
      editing(true)
      return
    }
    showCurrent()
    status.textContent = keys === DEFAULT_STORY_KEYS ? '已恢复默认剧情键位。' : '剧情键位已保存。'
  }
  const rows = STORY_ACTIONS.map(action => {
    const id = 'cs-story-key-' + action
    const defaults = DEFAULT_ACTION_KEYS[action].map(storyKeyLabel).join('或')
    const select = h('select', { id, disabled: true, class: 'cs-select', 'data-skin': 'settings.select.story-key', onchange: () => {
      draft[action] = select.value
      const error = storyKeysError(draft)
      status.textContent = error ?? ''
      editing(true)
    } }, h('option', { value: '' }, '默认（' + defaults + '）'),
    ...ASSIGNABLE_KEYS.map(key => h('option', { value: key }, storyKeyLabel(key))))
    select.value = draft[action]
    selects.set(action, select)
    return h('div', { class: 'settings-row cs-row' }, h('label', { class: 'settings-label', for: id }, STORY_ACTION_LABELS[action]), select)
  })
  void keyboard.ready.then(showCurrent)
  return h('section', { class: 'cs-group', 'data-skin': 'settings.group.keyboard', 'aria-label': '剧情键盘' },
    h('h2', { class: 'cs-group-title' }, '剧情键盘'),
    h('p', { class: 'settings-hint' }, '更改剧情中的按键。Esc 始终可以返回，数字和 Tab 保留原有用途。'),
    ...rows, status, h('div', { class: 'cs-choices' }, save, reset))
}
