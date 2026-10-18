// 由放行的设计稿「九宫格切片与控件皮肤名对照规范」第 3 节的表生成 src/shared/skin-names.generated.ts（Q85 的集中皮肤名表）。
// 用法：node tools/gen-skin-names.mjs <设计稿 04 路径> src/shared/skin-names.generated.ts
// 设计稿再修订（新增控件）后重跑即可；补充的名字写在 src/shared/skin-names.ts 的 SUPPLEMENT 里，不进这份生成文件。
import { readFileSync, writeFileSync } from 'node:fs'
const [src, out] = process.argv.slice(2)
const md = readFileSync(src, 'utf8')
const section = md.slice(md.indexOf('## 3.'), md.indexOf('## 4.'))
const KIND = { '固定控件': 'control', '固定容器': 'container', '固定元素': 'element', '列表项': 'list' }
const STATES = ['hover', 'pressed', 'disabled', 'active', 'checked', 'playing']
let group = ''
const rows = []
for (const line of section.split('\n')) {
  if (!line.startsWith('|') || !line.includes('`')) continue
  const cells = line.split('|').map((c) => c.trim())
  const g = cells[1].replace(/\*\*/g, '').trim()
  if (g) group = g
  const cls = (cells[2].match(/`([^`]+)`/) ?? [])[1]
  const inst = (cells[3].match(/`([^`]+)`/) ?? [])[1]
  const kind = KIND[cells[4].replace(/\*\*/g, '').trim()]
  if (!cls || !kind) throw new Error(`读不懂这一行：${line}`)
  const states = [...cells[6].matchAll(/`([^`]+)`/g)].map((m) => m[1])
  for (const s of states) if (!STATES.includes(s)) throw new Error(`状态不在 Q74 之内：${s}`)
  const note = cells[7].replace(/\$[^$]*\$/g, '').replace(/\*\*/g, '').replace(/[（(]\s*[）)]/g, '').replace(/\s+/g, ' ').trim()
  rows.push({ name: inst ?? cls, kind, states, group, note })
}
// 同一名字在不同分组里重复列出且内容相同的，只留第一行；内容不同即报错
const seen = new Map()
const unique = []
for (const r of rows) {
  const prev = seen.get(r.name)
  if (prev) {
    if (prev.kind !== r.kind || prev.states.join() !== r.states.join()) throw new Error(`重复且不一致：${r.name}`)
    continue
  }
  seen.set(r.name, r)
  unique.push(r)
}
rows.length = 0
rows.push(...unique)
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
const body = rows.map((r) => `  ['${r.name}', { kind: '${r.kind}', states: [${r.states.map((s) => `'${s}'`).join(', ')}], group: '${esc(r.group)}' }], // ${r.note}`).join('\n')
writeFileSync(out, `// 由开发者放行的 Phase 3 设计稿（控件皮肤名对照规范第 3 节）生成，${rows.length} 个；勿手改，补充的名字写在 skin-names.ts。
// 生成：node gen-skin-names.mjs <设计稿 04> src/shared/skin-names.generated.ts
import type { SkinNameEntry } from './skin-names'

export const GENERATED_SKIN_NAMES: ReadonlyArray<readonly [string, SkinNameEntry]> = [
${body}
]
`)
console.log('写出', rows.length, '个名字 →', out)
