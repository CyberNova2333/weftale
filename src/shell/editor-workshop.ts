// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthorControl } from '../core/author/index'
import type { AttachedSignedPluginInput } from '../core/author/project-pack'
import type { WorkshopSignature, WorkshopUnit } from '../core/author/workshop'
import { commandSource, hintSource, readCommandSource, type WorkshopCommand, type WorkshopStep } from '../core/author/workshop-source'
import { toBytes } from '../shared/bytes'
import { h } from '../shared/dom'
import { PACK_FILE_BYTES } from '../shared/pack-source'
import type { PackFormat } from '../shared/pack-output'
import { button } from './editor-fields'

const input = (label: string, placeholder = '') => h('input', { 'aria-label': label, placeholder })
const field = (label: string, node: HTMLElement) => h('label', { class: 'editor-field' }, label, node)
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)
const names = { say: '显示文字', flag: '设置旗标', edge: '沿连线跳转', end: '结束剧情' } as const

export function createWorkshopPanel(
  control: AuthorControl,
  onAttachPlugin?: (input: AttachedSignedPluginInput) => Promise<void>,
) {
  const id = input('扩展包 ID', '例如 studio.route'), name = input('扩展名称'), version = input('扩展版本', '例如 1.0.0')
  const publisher = input('扩展发布者'), ns = input('命令命名空间', '例如 studio'), command = input('命令名', '例如 route')
  const steps: WorkshopStep[] = []
  const list = h('ol', { class: 'workshop-steps' })
  const actions = h('div', { class: 'editor-actions' })
  const blocks = h('fieldset', {}, h('legend', {}, '命令积木'), field('命名空间', ns), field('命令名', command), actions, list)
  const source = h('textarea', { 'aria-label': '命令源码', spellcheck: 'false', rows: 12, readonly: true })
  const withHints = h('input', { type: 'checkbox', 'aria-label': '生成配套节点提示' })
  const title = input('积木标题'), hintFields = h('div')
  const hintsCode = h('textarea', { 'aria-label': '节点提示源码', rows: 6, readonly: true })
  const hints = h('fieldset', { hidden: true }, field('积木标题', title), hintFields, field('提示 Mod 源码', hintsCode))
  const hintsByKey = new Map<string, string>()
  const outputs = h('div', { class: 'workshop-units' })
  const message = h('output', { 'aria-live': 'polite' })
  const prepare = button('生成待签单元', () => { void generate() })
  const fields = h('fieldset', { class: 'workshop-fields' })
  const downloads = new Map<HTMLAnchorElement, Blob>()
  let revision = 0
  let busy = false
  function suspend() {
    for (const link of downloads.keys()) {
      if (link.hasAttribute('href')) URL.revokeObjectURL(link.href)
      link.removeAttribute('href')
    }
  }
  function resume() {
    for (const [link, blob] of downloads) if (!link.hasAttribute('href')) link.href = URL.createObjectURL(blob)
  }
  function invalidate() { revision++; suspend(); downloads.clear(); outputs.replaceChildren(); message.textContent = '' }
  function download(blob: Blob, filename: string, label: string) {
    const link = h('a', { href: URL.createObjectURL(blob), download: filename }, label)
    downloads.set(link, blob)
    return link
  }
  function draft(): WorkshopCommand { return { namespace: ns.value, command: command.value, steps } }
  function parameters() {
    return [...new Set(steps.flatMap(s => (s.kind === 'say' || s.kind === 'edge') && s.parameter && s.value ? [s.value] : []))]
  }
  function nodeHints() {
    return { title: title.value, parameters: Object.fromEntries(parameters().filter(k => hintsByKey.get(k)).map(k => [k, hintsByKey.get(k)!])) }
  }
  function updateHints() {
    hints.hidden = !withHints.checked
    if (!withHints.checked) return
    const keys = parameters()
    if (JSON.stringify(keys) !== hintFields.dataset.keys) {
      hintFields.dataset.keys = JSON.stringify(keys)
      hintFields.replaceChildren(...keys.map(key => {
        const el = input(key + ' 的提示')
        el.value = hintsByKey.get(key) ?? ''
        el.oninput = () => { hintsByKey.set(key, el.value); invalidate(); updateHints() }
        return field(key + ' 的提示', el)
      }))
    }
    try { hintsCode.value = hintSource(draft(), nodeHints()) }
    catch (error) { hintsCode.value = ''; message.textContent = errorText(error) }
  }
  function changed() { invalidate(); source.value = commandSource(draft()); updateHints() }
  function draw() {
    list.replaceChildren(...steps.map((step, i) => {
      const row = h('li', {}, h('strong', {}, names[step.kind]))
      if (step.kind !== 'end') {
        const value = input('动作 ' + (i + 1) + ' 的值')
        value.value = step.kind === 'flag' ? step.flag : step.value
        value.oninput = () => { if (step.kind === 'flag') step.flag = value.value; else step.value = value.value; changed() }
        if (step.kind !== 'flag') {
          const binding = h('select', { 'aria-label': '动作 ' + (i + 1) + ' 的取值方式' },
            h('option', { value: 'literal' }, '固定文字'), h('option', { value: 'parameter' }, '读取参数'))
          binding.value = step.parameter ? 'parameter' : 'literal'
          binding.onchange = () => { step.parameter = binding.value === 'parameter'; changed() }
          row.append(binding)
        }
        row.append(field(step.kind === 'flag' ? '旗标名' : '值或参数名', value))
      }
      const move = (to: number) => { steps.splice(i, 1); steps.splice(to, 0, step); draw(); changed() }
      row.append(button('上移', () => move(i - 1), i === 0), button('下移', () => move(i + 1), i === steps.length - 1),
        button('移除', () => { steps.splice(i, 1); draw(); changed() }))
      return row
    }))
  }
  for (const kind of ['say', 'flag', 'edge', 'end'] as const) {
    actions.append(button(names[kind], () => {
      if (kind === 'end') steps.push({ kind })
      else if (kind === 'flag') steps.push({ kind, flag: '' })
      else steps.push({ kind, value: '', parameter: false })
      draw(); changed()
    }))
  }
  ns.oninput = command.oninput = changed
  for (const el of [id, name, version, publisher]) el.oninput = invalidate
  withHints.onchange = title.oninput = () => { invalidate(); updateHints() }
  const edit = button('编辑命令源码', () => { source.readOnly = false; source.focus() })
  const restore = button('读回积木源码', () => {
    blocks.disabled = prepare.disabled = false
    source.removeAttribute('aria-invalid'); changed()
  })
  source.oninput = () => {
    invalidate()
    try {
      const next = readCommandSource(source.value)
      ns.value = next.namespace; command.value = next.command
      steps.splice(0, steps.length, ...next.steps)
      draw(); updateHints(); source.removeAttribute('aria-invalid')
      blocks.disabled = prepare.disabled = false
    } catch (error) {
      source.setAttribute('aria-invalid', 'true'); blocks.disabled = prepare.disabled = true
      message.textContent = errorText(error)
    }
  }

  function outputUnit(unit: WorkshopUnit) {
    const signature = h('textarea', { 'aria-label': unit.id + ' 签名', rows: 2, placeholder: '粘贴 signature.json 或选取文件' })
    const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': unit.id + ' 签名文件' })
    const unsigned = h('input', { type: 'checkbox', 'aria-label': unit.id + ' 未签名测试包' })
    const result = h('output', { 'aria-live': 'polite' })
    const link = h('span')
    const manifest = h('textarea', { readonly: true, rows: 3, 'aria-label': unit.id + ' 待签清单' })
    manifest.value = unit.manifest
    let reading = 0
    signature.oninput = () => { reading++; file.value = ''; unsigned.checked = false; result.textContent = '' }
    file.onchange = async () => {
      const document = file.files?.[0], generation = ++reading
      signature.value = ''; unsigned.checked = false
      if (!document) return
      try {
        if (document.size > PACK_FILE_BYTES) throw new Error('签名文件过大，请选择 signature.json。')
        const json = await document.text()
        if (generation === reading) signature.value = json
      } catch (error) { if (generation === reading) result.textContent = errorText(error) }
    }
    unsigned.onchange = () => { reading++; result.textContent = unsigned.checked ? '调试包只可在调试渠道请求装载。' : '' }
    async function publish(format: PackFormat) {
      if (busy) return
      const current = revision
      busy = fields.disabled = true
      result.textContent = '正在校验并写出…'
      const proof: WorkshopSignature = unsigned.checked ? { mode: 'unsigned-test' } : { mode: 'signed', json: signature.value }
      try {
        const output = await unit.publish(format, proof)
        if (current !== revision) return
        if (output.format === 'zip') {
          const previous = link.querySelector('a')
          if (previous) { URL.revokeObjectURL(previous.href); downloads.delete(previous) }
          link.replaceChildren(download(new Blob([output.bytes], { type: 'application/zip' }), output.filename, '下载 ' + output.filename))
          result.textContent = output.storedAs ? 'ZIP 已写入已保存的包。' : 'ZIP 已就绪。'
        } else result.textContent = '目录已写入已保存的包。'
      } catch (error) { result.textContent = errorText(error) }
      finally { busy = fields.disabled = false }
    }
    const attachBtn = unit.kind === 'plugin' && onAttachPlugin
      ? button('加入整项目分发包', async () => {
          if (busy) return
          if (unsigned.checked) {
            result.textContent = '整项目分发包只允许附带已签名命令插件，请取消勾选未签名测试包并填入作者 signature.json。'
            return
          }
          if (!signature.value.trim()) {
            result.textContent = '请先粘贴或选择作者 signature.json，再加入整项目分发包。'
            return
          }
          busy = fields.disabled = true
          result.textContent = '正在核验签名并加入项目…'
          try {
            await onAttachPlugin({
              manifest: unit.manifest,
              code: toBytes(unit.source),
              signatureJson: signature.value,
            })
            result.textContent = '已加入整项目分发包：' + unit.id
          } catch (error) {
            result.textContent = errorText(error)
          } finally {
            busy = fields.disabled = false
          }
        })
      : undefined
    return h('section', {}, h('strong', {}, unit.id + (unit.kind === 'plugin' ? ' · 命令插件（游戏与编辑器）' : ' · 节点提示 Mod（编辑器）')),
      field('待签清单', manifest), download(new Blob([unit.manifest], { type: 'application/json' }), unit.id + '.pack.json', '下载待签清单'),
      field('作者签名', signature), file, field('生成未签名测试包', unsigned),
      h('div', { class: 'editor-actions' }, button('导出扩展 ZIP', () => { void publish('zip') }),
        button('导出扩展目录', () => { void publish('directory') }), attachBtn, link), result)
  }

  async function generate() {
    invalidate()
    const current = revision
    try {
      const units = await control.prepareWorkshop({ identity: { id: id.value.trim(), name: name.value.trim(),
        version: version.value.trim(), publisher: publisher.value.trim() }, command: draft(), source: source.value, hints: withHints.checked ? nodeHints() : undefined })
      if (current !== revision) return
      outputs.replaceChildren(...units.map(outputUnit))
      message.textContent = '用作者自己的签名工具签署各单元的待签清单，再导入对应的签名文件。'
    } catch (error) { if (current === revision) message.textContent = errorText(error) }
  }
  fields.append(h('div', { class: 'editor-export-fields' }, field('包 ID', id), field('名称', name), field('版本', version), field('发布者', publisher)),
    blocks, h('div', { class: 'editor-actions' }, edit, restore), field('命令源码', source),
    field('生成配套节点提示', withHints), hints, prepare, message, outputs)
  source.value = commandSource(draft())
  const element = h('details', { class: 'editor-workshop' }, h('summary', {}, '我的积木 · 扩展工坊'), fields)
  return { element, setActive(active: boolean) { if (active) resume(); else suspend() } }
}
