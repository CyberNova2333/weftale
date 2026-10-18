// 核对设计稿与原型里的皮肤名：语法（src/shared/skin.ts 的 SKIN_NAME）、状态、实例名是否接在同类名之后、两边是否一致。
// 用法：node tools/check-skin-names.mjs <设计稿 04 路径> <原型 preview.html 路径>
import { readFileSync } from 'node:fs'
const [md, html] = process.argv.slice(2).map((p) => readFileSync(p, 'utf8'))
const SEGMENT = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*'
const STATES = ['hover', 'pressed', 'disabled', 'active', 'checked', 'playing']
const NAME = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})+$`)

// 04 第 3 节的表：| 所属 | `同类名` | `实例名` 或 — | 分类 | position | 状态 | 说明 |
const section = md.slice(md.indexOf('## 3.'), md.indexOf('## 4.'))
const rows = section.split('\n').filter((l) => l.startsWith('|') && l.includes('`'))
const listed = new Set()
const bad = []
for (const row of rows) {
  const cells = row.split('|').map((c) => c.trim())
  const cls = (cells[2].match(/`([^`]+)`/) ?? [])[1]
  const inst = (cells[3].match(/`([^`]+)`/) ?? [])[1]
  const states = [...(cells[6] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1])
  for (const n of [cls, inst].filter(Boolean)) {
    listed.add(n)
    if (!NAME.test(n)) bad.push(`语法不合：${n}`)
  }
  if (inst && cls && !inst.startsWith(cls + '.')) bad.push(`实例名没接在同类名之后：${cls} → ${inst}`)
  for (const s of states) if (!STATES.includes(s)) bad.push(`状态不在 Q74 之内：${inst ?? cls}:${s}`)
}
const used = new Set([...html.matchAll(/data-skin="([^"]+)"/g)].map((m) => m[1]))
for (const n of used) if (!NAME.test(n)) bad.push(`原型里语法不合：${n}`)
const unlisted = [...used].filter((n) => !listed.has(n))
console.log('清单名字数', listed.size, '原型用到', used.size)
console.log(bad.length ? bad.join('\n') : '语法、状态、实例接续：全部合格')
console.log('原型用到但清单没有：', unlisted.length ? unlisted.join(', ') : '无')
