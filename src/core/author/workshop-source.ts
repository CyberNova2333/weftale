// SPDX-License-Identifier: AGPL-3.0-only
import { RESERVED_NAMESPACES } from '../../shared/pack-identity'

export type WorkshopStep =
  | { kind: 'say' | 'edge'; value: string; parameter: boolean }
  | { kind: 'flag'; flag: string }
  | { kind: 'end' }

export interface WorkshopCommand {
  namespace: string
  command: string
  steps: WorkshopStep[]
}
export interface WorkshopHints { title: string; parameters: Record<string, string> }

const namespacePattern = /^[a-z0-9][a-z0-9_.-]{0,63}$/
const commandPattern = /^[a-z][a-z0-9-]{0,63}$/
const parameterPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const quote = (value: string) => JSON.stringify(value)
const helpers = [
  'function parameter(args, key) {',
  '  if (!Object.hasOwn(args, key) || typeof args[key] !== "string") throw new Error("缺少文本参数：" + key)',
  '  return args[key]',
  '}',
].join('\n')
const register = [
  'export function apply(ctx) {',
  '  ctx["script:command-set@1"].register(namespace, { ns: namespace, commands: {',
  '    async [command](args, vm) {',
].join('\n')
const close = '    }\n  } })\n}\n'

export function checkCommand(draft: WorkshopCommand) {
  if (!namespacePattern.test(draft.namespace) || RESERVED_NAMESPACES.includes(draft.namespace)) throw new Error('命名空间无效或已由框架保留。')
  if (!commandPattern.test(draft.command)) throw new Error('命令名需要以小写字母开头，可使用小写字母、数字和连字符。')
  if (!draft.steps.length) throw new Error('请至少加入一个动作。')
  for (const [i, step] of draft.steps.entries()) {
    const where = '第 ' + (i + 1) + ' 个动作'
    if ((step.kind === 'edge' || step.kind === 'end') && i !== draft.steps.length - 1) throw new Error(where + ' 已结束本条命令，请把它放在最后。')
    if (step.kind === 'flag' && (!/^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/u.test(step.flag)
      || RESERVED_NAMESPACES.includes(step.flag.split(':')[0]!))) throw new Error(where + ' 需要可写命名空间内的旗标名。')
    if (step.kind === 'edge' || step.kind === 'say') {
      if (step.parameter && !parameterPattern.test(step.value)) throw new Error(where + ' 的参数名无效。')
      if (step.kind === 'edge' && !step.value.trim()) throw new Error(where + ' 缺少连线 ID。')
    }
  }
}

export function commandSource(draft: WorkshopCommand): string {
  const lines = draft.steps.map(step => {
    if (step.kind === 'end') return 'return { end: true }'
    if (step.kind === 'flag') return 'vm.flags.apply({ flag: ' + quote(step.flag) + ', op: "set", value: true })'
    const value = step.parameter ? 'parameter(args, ' + quote(step.value) + ')' : quote(step.value)
    return step.kind === 'say' ? 'await vm.say({ text: ' + value + ' })' : 'return { edge: ' + value + ' }'
  })
  return ['const namespace = ' + quote(draft.namespace), 'const command = ' + quote(draft.command), helpers, register,
    ...lines.map(line => '      ' + line), close].join('\n')
}

function readString(source: string): string {
  try {
    const value: unknown = JSON.parse(source)
    if (typeof value === 'string') return value
  } catch { /* 输入期间保留尚未写完的原文。 */ }
  throw new Error('此处需要双引号包围的完整文字。')
}
function readStep(line: string): WorkshopStep {
  if (line === 'return { end: true }') return { kind: 'end' }
  const flag = /^vm\.flags\.apply\(\{ flag: (.+), op: "set", value: true \}\)$/.exec(line)
  if (flag) return { kind: 'flag', flag: readString(flag[1]!) }
  const say = /^await vm\.say\(\{ text: (.+) \}\)$/.exec(line)
  const edge = /^return \{ edge: (.+) \}$/.exec(line)
  const value = (say ?? edge)?.[1]
  if (!value) throw new Error('只能填写工坊支持的动作语句。')
  const parameter = /^parameter\(args, (.+)\)$/.exec(value)
  return { kind: say ? 'say' : 'edge', parameter: !!parameter, value: readString(parameter?.[1] ?? value) }
}

/** 解析模板语句，全程不载入作者正在输入的模块。 */
export function readCommandSource(source: string): WorkshopCommand {
  const lines = source.replaceAll('\r\n', '\n').trimEnd().split('\n')
  const ns = /^const namespace = (.+)$/.exec(lines[0] ?? '')
  const name = /^const command = (.+)$/.exec(lines[1] ?? '')
  if (!ns || !name) throw new Error('第 1、2 行需要声明命名空间和命令名。')
  const header = (helpers + '\n' + register).split('\n')
  const footer = close.trimEnd().split('\n')
  if (!header.every((line, i) => lines[i + 2] === line) || !footer.every((line, i) => lines.at(i - footer.length) === line)) {
    throw new Error('保留模板的参数读取和登记部分，在命令体内编辑动作。')
  }
  const steps = lines.slice(2 + header.length, -footer.length).flatMap((line, i) => {
    if (!line.trim()) return []
    try { return [readStep(line.trim())] }
    catch (error) { throw new Error('源码第 ' + (3 + header.length + i) + ' 行：' + (error instanceof Error ? error.message : String(error))) }
  })
  const draft = { namespace: readString(ns[1]!), command: readString(name[1]!), steps }
  checkCommand(draft)
  return draft
}

export function hintSource(draft: WorkshopCommand, hints: WorkshopHints): string {
  if (!hints.title.trim()) throw new Error('请填写节点标题。')
  const parameters = new Set(draft.steps.flatMap(s => (s.kind === 'edge' || s.kind === 'say') && s.parameter ? [s.value] : []))
  for (const [key, value] of Object.entries(hints.parameters)) {
    if (!parameters.has(key) || typeof value !== 'string') throw new Error('参数提示没有对应的文本参数：' + key)
  }
  return [
    'export function apply(ctx) {',
    '  ctx["editor:resolve-node"].hook("after", view => {',
    '    if (view.op !== ' + quote(draft.namespace + ':' + draft.command) + ') return view',
    '    return { title: ' + quote(hints.title) + ', parameterHints: ' + JSON.stringify(hints.parameters) + ' }',
    '  })',
    '}',
    '',
  ].join('\n')
}
