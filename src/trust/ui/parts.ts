// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 信任页的安全关键部件（设计文稿 §16.5–§16.8、§16.12、TBD 10／17／19；agy 设计稿 03 §2–§7）。
// SUI3：身份、来源、时间、写入方、逐文件变化与完整指纹一律如实列出，不省略、不截断；查不到的写「未知」。
import { h } from '../../shared/dom'
import { formatByteDelta, formatBytes, formatTime } from '../../shared/format'
import type { TaggedHash } from '../../shared/hash'
import type { CapabilityFact, DecisionRequest, FileFact } from '../../shared/trust-types'
import type { FileOwner } from '../../shared/source-info'
import { diffFiles, type ApprovalEntry } from '../logic'

const KIND_LABEL: Readonly<Record<string, string>> = { datapack: '数据包', resourcepack: '资源包', plugin: '插件', mod: 'Mod' }

export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind
export const unknown = (value: string | undefined): string => value ?? '未知'

/** `sha256:<hex>` → 64 位大写十六进制。 */
export function fingerprintHex(fp: TaggedHash): string {
  return fp.slice(fp.indexOf(':') + 1).toUpperCase()
}

/** 完整指纹：8 组 × 8 字符，每组拆成两个 4 字符块；首尾 4 字符为视觉锚点。附「复制完整指纹」。 */
export function fingerprintView(fp: TaggedHash, label = '复制完整指纹'): HTMLElement {
  const hex = fingerprintHex(fp)
  const groups = []
  for (let g = 0; g < 8; g++) {
    const quads = [0, 1].map((q) => {
      const i = g * 2 + q
      const text = hex.slice(i * 4, i * 4 + 4)
      return h('span', { class: i === 0 || i === 15 ? 'fp-q fp-anchor' : 'fp-q' }, text)
    })
    groups.push(h('span', { class: 'fp-g' }, ...quads))
  }
  const status = h('span', { class: 'cap-note', role: 'status' })
  const copy = h('button', {
    class: 'sui-btn secondary small', type: 'button',
    onclick: () => {
      navigator.clipboard.writeText(hex).then(
        () => { status.textContent = '已复制' },
        () => { status.textContent = '复制失败，请手动核对' },
      )
    },
  }, label)
  return h('div', { class: 'fp-box' },
    h('div', { class: 'fp-grid', 'aria-label': `完整指纹 ${hex}` }, ...groups),
    h('div', {}, copy, ' ', status))
}

/** 非 ASCII 名的规范化形式另以码位转义同时显示（NM1、TBD 19）。 */
export function escapeCodePoints(text: string): string {
  return [...text].map((c) => {
    const cp = c.codePointAt(0)!
    if (cp < 0x80) return c
    return cp > 0xffff ? `\\u{${cp.toString(16).toUpperCase()}}` : `\\u${cp.toString(16).toUpperCase().padStart(4, '0')}`
  }).join('')
}

const row = (k: string, ...v: (Node | string | false | undefined)[]) => h('div', { class: 'sui-row' }, h('span', { class: 'k' }, `${k}：`), h('span', { class: 'v' }, ...v))

export function listedTag(listed: boolean): HTMLElement {
  return listed ? h('span', { class: 'sui-tag inlist' }, '★ 官方清单内登记') : h('span', { class: 'sui-tag outlist' }, '✕ 官方清单外 · 第三方')
}

/** 扩展单元与发布者身份（§16.6、§16.7、TBD 19）。 */
export function identityCard(req: DecisionRequest): HTMLElement {
  const pub = req.request.publisher
  const signed = req.unit.signed
  return h('section', { class: 'sui-card' },
    h('h3', { class: 'sui-card-title' }, '扩展单元与发布者身份'),
    h('div', { class: 'sui-name' }, `【${req.unit.name}】`, ' ', !signed && h('span', { class: 'sui-tag unsigned' }, '未签名，名称未经核验')),
    row('单元标识', h('span', { class: 'mono' }, `${req.unit.id}@${req.unit.version}`)),
    row('类别', kindLabel(req.unit.kind)),
    row('声明发布者', h('strong', {}, pub.name), ' ', signed && listedTag(pub.listed)),
    row('规范化形式', pub.normalized, pub.ascii ? '（ASCII）' : ''),
    !pub.ascii && row('码位', h('span', { class: 'mono' }, escapeCodePoints(pub.normalized))),
    !signed && h('p', { class: 'cap-note' }, '该单元未包含有效签名，其名称、作者与版本由归档单方面声明。'),
  )
}

const tierTag = (cap: CapabilityFact): HTMLElement => {
  if (!cap.available) return h('span', { class: 'tier off' }, '不可用')
  if (cap.sensitivity === 'T2') return h('span', { class: 'tier t2' }, 'T2 敏感')
  if (cap.sensitivity === 'T3') return h('span', { class: 'tier t3' }, 'T3 隔离')
  return h('span', { class: 'tier t1' }, 'T1 基础')
}

/** 申请能力分级（TBD 10）：T2 置顶并标出是否需要你同意；宿主不提供的可选能力标为已降级。 */
export function capabilityCard(req: DecisionRequest): HTMLElement | undefined {
  const caps = req.capabilities
  if (caps.length === 0) return undefined
  const needConsent = new Set(req.request.consent?.caps ?? [])
  const order = (c: CapabilityFact) => (!c.available ? 3 : c.sensitivity === 'T2' ? 0 : c.sensitivity === 'T3' ? 1 : 2)
  const items = [...caps].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map((c) => h('li', {},
    tierTag(c),
    h('span', { class: 'mono' }, c.name),
    c.optional && h('span', { class: 'cap-note' }, '（可选）'),
    !c.available ? h('span', { class: 'cap-note' }, '当前平台不提供，已降级')
      : needConsent.has(c.name) ? h('span', { class: 'cap-note' }, '需要你同意')
        : c.sensitivity === 'T2' ? h('span', { class: 'cap-note' }, '清单内发布者免同意') : null))
  return h('section', { class: 'sui-card' }, h('h3', { class: 'sui-card-title' }, '申请的能力'), h('ul', { class: 'cap-list' }, ...items))
}

/** Mod 申请写入的 trusted 目标或运行期细粒度动作（§5、TS5）。 */
export function trustedTargetCard(req: DecisionRequest): HTMLElement | undefined {
  const consent = req.request.consent
  const targets = consent?.trustedTargets ?? []
  const actions = consent?.actions ?? []
  if (targets.length === 0 && actions.length === 0) return undefined
  if (actions.length > 0) {
    return h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, consent?.runtime ? '运行期敏感操作申请' : '申请改写或调用的受控操作'),
      h('p', { class: 'sui-banner warning' }, consent?.runtime
        ? '该单元正在调用需要按需确认的敏感异步操作，请核对具体动作节点：'
        : '该单元声明改写或调用以下受控能力，同意后生效：'),
      h('ul', { class: 'target-list' }, ...actions.map((a) => h('li', {},
        h('span', { class: 'mono' }, a.method ? `${a.target}#${a.method}` : a.phase ? `${a.target}@${a.phase}` : a.target),
        h('span', { class: 'cap-note' }, `（${a.mode ?? a.kind}）`)))))
  }
  return h('section', { class: 'sui-card' },
    h('h3', { class: 'sui-card-title' }, '申请改写的机制（trusted 目标）'),
    h('p', { class: 'sui-banner warning' }, '该单元声明改写以下框架机制，同意后它能改变这些机制的运行结果。'),
    h('ul', { class: 'target-list' }, ...targets.map((t) => h('li', {}, h('span', { class: 'mono' }, t)))))
}

/** 同名异钥：先到者与新来者并列比对（§16.5 冲突弹窗内容）。 */
export function conflictCard(req: DecisionRequest): HTMLElement | undefined {
  const old = req.request.conflict
  const pub = req.request.publisher
  if (!old || !pub.fingerprint) return undefined
  const guidance = pub.listed
    ? '新来者在官方清单内登记，旧记录可能是此前的仿冒抢占。'
    : old.listed
      ? '旧记录在官方清单内登记，新来者极可能是仿冒。'
      : '双方都不在官方清单内，请向发布者本人核实指纹后再决定。'
  return h('section', {},
    h('div', { class: 'cmp-grid' },
      h('div', { class: 'cmp-col' },
        h('h3', { class: 'sui-card-title' }, '【先到者】本地已记录'),
        row('官方背书', listedTag(old.listed)),
        row('记录时间', old.recordedAt === undefined ? (old.listed ? '官方清单' : '未知') : unknown(formatTime(old.recordedAt))),
        row('完整指纹', ''), fingerprintView(old.fingerprint, '复制旧指纹')),
      h('div', { class: 'cmp-col newcomer' },
        h('h3', { class: 'sui-card-title' }, '【新来者】本次装载请求'),
        row('官方背书', listedTag(pub.listed)),
        row('状态', h('span', { class: 'sui-tag pending' }, '⏸ 挂起等待裁决')),
        row('完整指纹', ''), fingerprintView(pub.fingerprint, '复制新指纹'))),
    h('p', { class: 'sui-banner warning' }, guidance, ' 选择「信任新密钥」会覆盖本地记录，并在信任存储中留痕。'))
}

const ownerText = (o: FileOwner | undefined): string | undefined =>
  o === undefined ? undefined : `${o.name ?? '（名称未知）'}（${o.kind === 'sid' ? 'SID' : 'uid'} ${o.id}）`

/** 未签名单元的批准／重新批准：归档 hash、时间、写入方与逐文件变化（§16.12 UA1–UA4、TBD 17）。 */
export function unsignedCard(req: DecisionRequest, previous: ApprovalEntry | undefined): HTMLElement | undefined {
  if (!req.codes.includes('GUARD_UNSIGNED_UNAPPROVED')) return undefined
  const files = req.fileTable
  const changes = diffFiles(previous?.files, files)
  const exec = changes.filter((c) => c.executable)
  const ordered = [...exec, ...changes.filter((c) => !c.executable)]
  const archive = req.sourceInfo?.archive
  const fileTimes = Object.values(files).map((f) => f.modifiedAt).filter((t): t is number => t !== undefined)
  const modified = archive?.modifiedAt ?? (fileTimes.length ? Math.max(...fileTimes) : undefined)
  const owners = archive?.owner ? [ownerText(archive.owner)!]
    : [...new Set(Object.values(files).map((f) => ownerText(f.owner)).filter((t): t is string => t !== undefined))]
  const label = { added: '+ 新增', modified: 'M 修改', removed: '- 删除' } as const
  const sizeOf = (path: string, change: 'added' | 'modified' | 'removed'): string => {
    const now: FileFact | undefined = files[path]
    const was = previous?.files[path]
    if (change === 'added') return formatBytes(now?.size) ?? ''
    if (change === 'removed') return was ? formatByteDelta(-was.size) : ''
    return now && was ? formatByteDelta(now.size - was.size) : ''
  }
  return h('section', {},
    h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, previous ? '归档哈希与时间变化' : '归档哈希与来源'),
      previous && row('上次批准的归档哈希', h('span', { class: 'mono' }, fingerprintHex(previous.archiveHash))),
      row(previous ? '当前归档哈希' : '归档哈希', h('span', { class: 'mono' }, fingerprintHex(req.archiveHash))),
      previous && row('上次批准时间', unknown(formatTime(previous.approvedAt))),
      row(archive ? '归档文件修改时间' : '文件最新修改时间', unknown(formatTime(modified))),
      row('写入方', owners.length ? owners.join('；') : '未知'),
      archive?.url && row('来源地址', h('span', { class: 'mono' }, archive.url)),
      archive?.tlsSubject && row('证书主体', h('span', { class: 'mono' }, archive.tlsSubject))),
    h('section', { class: 'sui-card' },
      h('h3', { class: 'sui-card-title' }, previous ? `逐文件变化（${changes.length} 项）` : `包内文件（${changes.length} 项）`),
      exec.length > 0 && h('p', { class: 'sui-banner' }, `检出可执行文件变更（${exec.length} 个）：未签名包中的可执行文件存在后门风险。`),
      changes.length === 0
        ? h('p', { class: 'cap-note' }, '文件内容未变化（仅重新打包）。')
        : h('ul', { class: 'diff-list' }, ...ordered.map((c) => h('li', { class: c.executable ? 'exec' : '' },
          h('span', { class: `diff-badge ${c.change}` }, label[c.change]),
          h('span', { class: 'path' }, c.path),
          h('span', {}, sizeOf(c.path, c.change)))))))
}
