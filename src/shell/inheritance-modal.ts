// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { h, replace } from '../shared/dom'
import { cycleLabel } from '../shared/save-state'
import { isReservedInheritanceTarget, type SaveSlotsService, type SlotSummary } from '../core/save'
import type { OpenModal } from './playback'

/** 预览只读，点击最后的确认按钮才写入目标槽。 */
export async function openInheritanceModal(open: OpenModal, saves: SaveSlotsService, source: string, existing: string[], created: (slot: SlotSummary, enter: boolean) => void, stillOpen = () => true) {
  const plans = await saves.previewInheritance(source)
  if (!stillOpen()) return
  if (!plans.length) {
    open('从存档开始新周目', h('p', {}, '已装载的内容没有为这个存档指定新周目起点。你仍可以直接读取原档。'))
    return
  }
  const rule = h('select', { 'aria-label': '继承方案', 'data-skin': 'save.inheritance.rule' }, ...plans.map(plan => h('option', { value: plan.id }, plan.title)))
  const defaultSlot = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0')).find(id => !existing.includes(id))
  const target = h('input', { value: defaultSlot ?? '', 'aria-label': '新槽编号', 'data-skin': 'save.inheritance.target', placeholder: '输入未使用的槽位编号' })
  const info = h('div', { 'aria-live': 'polite' })
  const body = h('div', {}, h('p', {}, `源档为 ${source}，创建后仍可继续读取。`),
    h('label', {}, '继承方案 ', rule), h('label', {}, ' 新槽编号 ', target), info)
  let busy = false
  let openView = true
  const confirm = h('button', { class: 'btn primary', 'data-skin': 'modal.button.confirm', onclick: () => void submit() }, '创建并进入新周目')
  function render() {
    const plan = plans[rule.selectedIndex]!
    const dest = target.value.trim()
    const problems = [...plan.blocked]
    if (!dest || existing.includes(dest)) problems.push('请选择一个空槽位')
    else if (isReservedInheritanceTarget(dest)) problems.push('新周目目标槽不能选择自动存档或快速存档槽，请选择手动空槽位')
    replace(info, h('p', {}, `${cycleLabel(plan.cycle)} · 从 ${plan.chapter} 开始`),
      h('p', {}, '保留本机设置和已读台词。'),
      h('p', {}, `从原槽带入：${plan.kept.join('、') || '无'}`),
      h('p', {}, '剧情位置、分支、舞台、任务、商店、战斗和探索进度重新开始。其余未列入的等级、技能、装备、货币与道具使用开局值。'),
      ...plan.skipped.map(s => h('p', {}, `本次跳过 · ${s}`)), ...problems.map(s => h('p', { class: 'err' }, s)))
    confirm.disabled = busy || problems.length > 0
  }
  async function submit() {
    if (busy || confirm.disabled || !openView) return
    const plan = plans[rule.selectedIndex]!
    busy = true
    confirm.disabled = true
    rule.disabled = target.disabled = true
    try {
      const slot = await saves.inherit(source, target.value.trim(), plan.id, plan.token)
      const enter = openView && stillOpen()
      if (openView) close()
      created(slot, enter)
    } catch (error) {
      if (!openView) return
      busy = false
      rule.disabled = target.disabled = false
      render()
      info.append(h('p', { role: 'alert' }, error instanceof Error ? error.message : String(error)))
    }
  }
  rule.onchange = render
  target.oninput = render
  render()
  const close = open('从存档开始新周目', body, dismiss => [
    h('button', { class: 'btn', 'data-skin': 'modal.button.cancel', onclick: dismiss }, '关闭'), confirm,
  ], { onClose: () => { openView = false } })
}
