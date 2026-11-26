// SPDX-License-Identifier: AGPL-3.0-only
import { h } from '../shared/dom'

export const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const button = (title: string, click: () => void, disabled = false) =>
  h('button', { type: 'button', onclick: click, disabled }, title)

const names: Record<string, string> = {
  speaker: '说话人', text: '正文', voice: '语音', label: '标签名', to: '目标', ms: '时长（毫秒）',
  edge: '连线 ID', options: '选项', ops: '旗标操作', when: '条件', flag: '旗标', op: '操作',
  value: '值', asset: '资源路径', position: '位置', action: '动作', id: '标识', volume: '音量',
  params: '参数', target: '作用对象', name: '名称', prompt: '提示', all: '全部满足', any: '任一满足', not: '取反',
}
const title = (key: string) => Object.hasOwn(names, key) ? names[key]! : key
const testFlag = () => ({ flag: '', op: 'set' })

const comparisons = { set: '已设置', unset: '未设置', eq: '等于', ne: '不等于', lt: '小于', le: '小于等于', gt: '大于', ge: '大于等于' }
const operations = { set: '设为', add: '加上', toggle: '切换', unset: '清除' }

function select(label: string, choices: Record<string, string>, current: string, choose: (v: string) => void) {
  const el = h('select', {}, Object.entries(choices).map(([k, v]) => h('option', { value: k }, v)))
  if (!Object.hasOwn(choices, current)) el.append(h('option', { value: current }, current))
  el.value = current
  el.addEventListener('change', () => choose(el.value))
  return h('label', { class: 'editor-field' }, label, el)
}

/** 新增参数时由作者选择类型；只允许添加尚不存在的自有字段。 */
export function extraParameter(args: Record<string, unknown>, changed: () => void) {
  const key = h('input', { 'aria-label': '参数名', placeholder: '参数名' })
  let kind = 'string'
  const type = select('类型', { string: '文本', number: '数值', boolean: '布尔值', object: '对象', array: '数组' },
    kind, v => { kind = v })
  const defaults: Record<string, unknown> = { string: '', number: 0, boolean: false, object: {}, array: [] }
  const add = button('添加', () => {
    if (!key.value || Object.hasOwn(args, key.value)) {
      key.setCustomValidity('请填写尚未使用的参数名。')
      key.reportValidity()
      return
    }
    Object.defineProperty(args, key.value, { value: defaults[kind], enumerable: true, configurable: true, writable: true })
    changed()
  })
  key.addEventListener('input', () => key.setCustomValidity(''))
  return h('details', { class: 'editor-advanced' }, h('summary', {}, '添加参数'), key, type, add)
}

export type Changed = (redraw?: boolean) => void

/** 编辑原草稿树中的值，操作局限在所选字段。结构变更才请求重绘，以保留输入焦点。 */
export function field(key: string, value: unknown, set: (next: unknown) => void, changed: Changed, role?: 'condition' | 'operation'): HTMLElement {
  const change = (next: unknown, redraw = false) => { set(next); changed(redraw) }
  if (Array.isArray(value)) {
    const list = h('fieldset', { class: 'editor-group' }, h('legend', {}, title(key)))
    value.forEach((item, i) => {
      list.append(h('div', { class: 'editor-subrow' },
        field(String(i + 1), item, next => { value[i] = next }, changed, key === 'all' || key === 'any' ? 'condition' : key === 'ops' ? 'operation' : undefined),
        button('移除此项', () => { value.splice(i, 1); changed(true) })))
    })
    const create = () => {
      if (key === 'options') return { text: '', edge: '' }
      if (key === 'ops') return { flag: '', op: 'set', value: true }
      if (key === 'all' || key === 'any') return testFlag()
      return value.length ? structuredClone(value[value.length - 1]) : ''
    }
    list.append(button('添加一项', () => { value.push(create()); changed(true) }))
    return list
  }
  if (record(value)) {
    const group = h('fieldset', { class: 'editor-group' }, h('legend', {}, title(key)))
    const isCondition = role === 'condition' || key === 'when' || key === 'not'
    const isFlag = (role === 'operation' || isCondition) && typeof value.flag === 'string' && typeof value.op === 'string'
    for (const [k, v] of Object.entries(value)) {
      if (isFlag && k === 'op') {
        group.append(select('操作', isCondition ? comparisons : operations, String(v), op => {
          value.op = op
          if (isCondition ? ['set', 'unset'].includes(op) : ['toggle', 'unset'].includes(op)) delete value.value
          else if (['lt', 'le', 'gt', 'ge', 'add'].includes(op)) {
            if (typeof value.value !== 'number') value.value = 0
          } else value.value ??= true
          changed(true)
        }))
      } else {
        if (isFlag && k === 'value' && ['eq', 'ne', 'set'].includes(String(value.op))) {
          group.append(select('值类型', { string: '文本', number: '数值', boolean: '布尔值' }, typeof v, type => {
            value.value = type === 'number' ? 0 : type === 'boolean' ? true : ''
            changed(true)
          }))
        }
        group.append(field(k, v, next => { value[k] = next }, changed))
      }
    }
    if (isCondition) group.append(h('div', { class: 'editor-actions' },
      button('全部满足', () => change({ all: [value, testFlag()] }, true)),
      button('任一满足', () => change({ any: [value, testFlag()] }, true)),
      button('取反', () => change({ not: value }, true)),
      Object.hasOwn(value, 'not') ? button('移除取反', () => change(value.not, true)) : null))
    if (key === 'params' || !Object.keys(value).length) group.append(extraParameter(value, () => changed(true)))
    return group
  }
  if (typeof value === 'boolean') {
    const input = h('input', { type: 'checkbox', checked: value })
    input.addEventListener('change', () => change(input.checked))
    return h('label', { class: 'editor-field' }, title(key), input)
  }
  const input = key === 'text' && typeof value === 'string' ? h('textarea', { rows: 2 }) : h('input')
  input.value = value === null ? '' : String(value)
  input.addEventListener('input', () => {
    const raw = input.value
    change(typeof value === 'number' && raw.trim() && Number.isFinite(Number(raw)) ? Number(raw) : raw)
  })
  return h('label', { class: 'editor-field' }, title(key), input)
}
