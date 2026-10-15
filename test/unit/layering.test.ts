// 分层守卫：把设计文稿里的几条结构约束变成机械检查（只在 node 端跑，读源码）。
// R1／R4：核心层不得 import Node 或 Tauri API，不得依赖 host／boot；L2／L3：根插件之间不得互相 import；
// D5：根插件只能以 import type 引用 cordis；src/shared 不得依赖 src/core。
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
const rel = (f: string) => relative(ROOT, f).split(sep).join('/')

interface Imp { spec: string; typeOnly: boolean }
function imports(file: string): Imp[] {
  const text = readFileSync(file, 'utf8')
  const out: Imp[] = []
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)) out.push({ spec: m[3]!, typeOnly: !!m[2] })
  for (const m of text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push({ spec: m[1]!, typeOnly: false })
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ spec: m[1]!, typeOnly: false })
  return out
}
const target = (file: string, spec: string) => (spec.startsWith('.') ? rel(resolve(file, '..', spec)) : spec)

const core = walk(resolve(ROOT, 'src/core'))
const shared = walk(resolve(ROOT, 'src/shared'))

describe('分层约束', () => {
  it('核心层不 import Node／Tauri API，不依赖 host／boot（R1、R4）', () => {
    const bad: string[] = []
    for (const f of [...core, ...shared]) for (const i of imports(f)) {
      const t = target(f, i.spec)
      if (/^node:|^@tauri-apps\//.test(t) || t.startsWith('src/host') || t.startsWith('src/boot')) bad.push(`${rel(f)} → ${i.spec}`)
    }
    expect(bad).toEqual([])
  })
  it('根插件之间不互相 import（L2、L3）', () => {
    const bad: string[] = []
    for (const f of core) {
      const own = rel(f).split('/')[2]
      for (const i of imports(f)) {
        const t = target(f, i.spec)
        if (t.startsWith('src/core/') && t.split('/')[2] !== own) bad.push(`${rel(f)} → ${i.spec}`)
      }
    }
    expect(bad).toEqual([])
  })
  it('根插件只以 import type 引用 cordis（D5）', () => {
    const bad = core.flatMap((f) => imports(f).filter((i) => i.spec === 'cordis' && !i.typeOnly).map(() => rel(f)))
    expect(bad).toEqual([])
  })
  it('核心层不引用界面专用的 DOM 工具', () => {
    const bad = core.flatMap((f) => imports(f).filter((i) => target(f, i.spec) === 'src/shared/dom').map((i) => `${rel(f)} → ${i.spec}`))
    expect(bad).toEqual([])
  })
  it('src/shared 不依赖 src/core', () => {
    const bad = shared.flatMap((f) => imports(f).filter((i) => target(f, i.spec).startsWith('src/core')).map((i) => `${rel(f)} → ${i.spec}`))
    expect(bad).toEqual([])
  })
})
