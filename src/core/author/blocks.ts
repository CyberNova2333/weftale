// SPDX-License-Identifier: AGPL-3.0-only
import type { Instruction } from '../../shared/ir'

export type BlockGroup = '流程' | '对话与选项' | '状态与旗标' | '舞台与音频' | '我的积木'
export interface BlockTemplate {
  group: BlockGroup
  title: string
  instruction: Instruction
}

function block(group: BlockGroup, title: string, op: string, args?: Record<string, unknown>): BlockTemplate {
  return { group, title, instruction: args ? { op, args } : { op } }
}
const flag = 'draft:flag'
const templates = [
  block('流程', '等待', 'core:wait', { ms: 0 }),
  { group: '流程', title: '标签', instruction: { op: 'core:wait', label: 'label', args: { ms: 0 } } } as const,
  block('流程', '跳转', 'core:jump', { to: '' }),
  block('流程', '条件跳转', 'core:jump-if', { when: { flag, op: 'set' }, to: '' }),
  block('流程', '结束', 'core:end'),
  block('对话与选项', '台词', 'core:say', { speaker: '', text: '' }),
  block('对话与选项', '分支选项', 'core:choice', { options: [{ text: '', edge: '' }] }),
  block('状态与旗标', '设定旗标', 'core:set', { ops: [{ flag, op: 'set', value: true }] }),
  block('状态与旗标', '增加数值', 'core:set', { ops: [{ flag, op: 'add', value: 1 }] }),
  block('状态与旗标', '减少数值', 'core:set', { ops: [{ flag, op: 'add', value: -1 }] }),
  block('状态与旗标', '切换旗标', 'core:set', { ops: [{ flag, op: 'toggle' }] }),
  block('状态与旗标', '清除旗标', 'core:set', { ops: [{ flag, op: 'unset' }] }),
  block('舞台与音频', '背景', 'core:bg', { asset: '' }),
  block('舞台与音频', '立绘', 'core:cast', { id: '', action: 'show', asset: '', position: 'center' }),
  block('舞台与音频', '镜头', 'core:camera', { action: 'reset', ms: 0 }),
  block('舞台与音频', '效果', 'core:effect', { name: '', target: 'screen' }),
  block('舞台与音频', '转场', 'core:transition', { name: 'core:fade', ms: 0 }),
  block('舞台与音频', '背景音乐', 'core:bgm', { action: 'play', asset: '' }),
  block('舞台与音频', '音效', 'core:se', { asset: '' }),
]

/** 每次交付独立的模板副本。扩展命令只取分派名，不把处理函数交给编辑器。 */
export function blockPalette(customOps: readonly string[]): BlockTemplate[] {
  return [...structuredClone(templates), ...customOps.map(op => block('我的积木', op, op, {}))]
}
