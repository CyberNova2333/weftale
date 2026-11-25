import { afterEach, expect, it, vi } from 'vitest'
import { openInheritanceModal } from '../../src/shell/inheritance-modal'
import type { OpenModal } from '../../src/shell/playback'
import type { SaveSlotsService } from '../../src/core/save'
import { skinCoverage } from '../helpers/skin-coverage'

const root = document.createElement('div')
afterEach(() => { root.remove(); root.replaceChildren() })
const open: OpenModal = (_title, body, actions, options) => {
  const close = () => { options?.onClose?.(); root.replaceChildren() }
  root.replaceChildren(body, ...actions?.(close) ?? [])
  document.body.append(root)
  return close
}
it('确认前可取消；选择空槽并确认后只创建一次，显示跳过原因和旧档计数', async () => {
  const slots: SaveSlotsService = {
    list: vi.fn(), save: vi.fn(), load: vi.fn(), remove: vi.fn(),
    previewInheritance: vi.fn(async () => [{ id: 'demo:rule', title: '从开头开始', chapter: 'demo:start',
      cycle: { kind: 'inheritance' as const, count: 1 }, kept: ['图鉴'], skipped: ['技能：缺少定义'], blocked: [], token: 'proof' }]),
    inherit: vi.fn(async () => ({ slot: '02', savedAt: 1, position: { graph: 'demo:g', node: 's', pc: 0 }, units: [] })),
  }
  const created = vi.fn()
  const show = () => openInheritanceModal(open, slots, '01', ['01'], created)
  await show()
  expect(root.textContent).toContain('首次继承')
  expect(root.textContent).toContain('技能：缺少定义')
  expect(skinCoverage(root)).toEqual({ missing: [], unknown: [] })
  root.querySelector<HTMLButtonElement>('[data-skin="modal.button.cancel"]')!.click()
  expect(slots.inherit).not.toHaveBeenCalled()
  await show()
  const input = root.querySelector('input')!
  const confirm = root.querySelector<HTMLButtonElement>('[data-skin="modal.button.confirm"]')!
  input.value = '01'; input.dispatchEvent(new Event('input'))
  expect(confirm.disabled).toBe(true)
  input.value = '02'; input.dispatchEvent(new Event('input'))
  confirm.click(); confirm.click()
  await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(1))
  expect(slots.inherit).toHaveBeenCalledExactlyOnceWith('01', '02', 'demo:rule', 'proof')
})

it('inherit 失败时恢复控件可编辑并展示错误提示，修正槽位后可重试成功', async () => {
  let shouldFail = true
  const slots: SaveSlotsService = {
    list: vi.fn(), save: vi.fn(), load: vi.fn(), remove: vi.fn(),
    previewInheritance: vi.fn(async () => [{ id: 'demo:rule', title: '从开头开始', chapter: 'demo:start',
      cycle: { kind: 'inheritance' as const, count: 1 }, kept: ['图鉴'], skipped: [], blocked: [], token: 'proof' }]),
    inherit: vi.fn(async (_s, dest) => {
      if (shouldFail) throw new Error('目标槽位写入冲突')
      return { slot: dest, savedAt: 2, position: { graph: 'demo:g', node: 's', pc: 0 }, units: [] }
    }),
  }
  const created = vi.fn()
  await openInheritanceModal(open, slots, '01', ['01'], created)
  const input = root.querySelector('input') as HTMLInputElement
  const select = root.querySelector('select') as HTMLSelectElement
  const confirm = root.querySelector<HTMLButtonElement>('[data-skin="modal.button.confirm"]')!
  confirm.click()
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('目标槽位写入冲突'))
  expect(select.disabled).toBe(false)
  expect(input.disabled).toBe(false)
  expect(confirm.disabled).toBe(false)
  shouldFail = false
  input.value = '03'; input.dispatchEvent(new Event('input'))
  confirm.click()
  await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(1))
  expect(slots.inherit).toHaveBeenNthCalledWith(2, '01', '03', 'demo:rule', 'proof')
})
