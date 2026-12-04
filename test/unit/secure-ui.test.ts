// 安全关键 UI 的结构保证（设计文稿 §15.8、SUI1–SUI3，doc-v1.15.0 附录 D Q30）：
// 信任页只用随产物内置的字体与样式、不经资源管线取任何资源。与 assets/sui/ 保留命名空间的拒绝（guard）互为两层。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const rel = (f: string) => relative(ROOT, f).split(sep).join('/')

/** 信任页入口的完整静态与动态引入闭包（只跟仓库内相对路径）。 */
function closure(entry: string): { files: string[]; external: string[] } {
  const seen = new Set<string>()
  const external = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    const specs = [
      ...[...text.matchAll(/^\s*(?:import|export)\s+(?:type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!),
      ...[...text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]!),
      ...[...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]!),
    ]
    for (const spec of specs) {
      if (!spec.startsWith('.')) {
        external.add(spec)
        continue
      }
      const base = resolve(file, '..', spec)
      const hit = [`${base}.ts`, join(base, 'index.ts'), base].find((p) => existsSync(p) && p.endsWith('.ts'))
      if (hit) visit(hit)
      else external.add(rel(base))
    }
  }
  visit(resolve(ROOT, 'src/boot/trust.ts'))
  return { files: [...seen].map(rel).sort(), external: [...external].sort() }
}

describe('安全关键 UI 不经资源管线（SUI1–SUI3）', () => {
  const { files, external } = closure(resolve(ROOT, 'src/boot/trust.ts'))

  it('信任页引入闭包不含内核、资源管线、外部包来源与外壳', () => {
    const bad = files.filter((f) => f.startsWith('src/core/') || f.startsWith('src/shell/') || /pack-(source|picker)/.test(f))
    expect(bad).toEqual([])
    // 仓库外只允许固定版本的兼容验签实现与构建期内嵌常量；样式只允许信任页自带的内置样式表
    expect(external).toEqual(['@noble/ed25519', '@noble/post-quantum/ml-dsa.js', '@noble/post-quantum/slh-dsa.js', 'src/trust/trust.css', 'virtual:adv-build'])
  })

  it('信任页样式表只引用登记过哈希的内置字体，不引用外部资源', () => {
    const css = readFileSync(resolve(ROOT, 'src/trust/trust.css'), 'utf8')
    const readme = readFileSync(resolve(ROOT, 'src/trust/fonts/README.md'), 'utf8')
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1]!)
    expect(urls.length).toBeGreaterThan(0)
    for (const u of urls) {
      expect(u, u).toMatch(/^\.\/fonts\/[A-Za-z-]+\.otf$/)
      expect(readme, u).toContain(`\`${u.slice('./fonts/'.length)}\``)
    }
    expect(css).not.toMatch(/@import/)
  })

  it('信任页源码不引用 VPath 或包内路径', () => {
    const bad = files.filter((f) => /['"`]assets\//.test(readFileSync(resolve(ROOT, f), 'utf8')))
    expect(bad).toEqual([])
  })

  it('内置字体与 README 登记的 sha256 一致（Q28）', () => {
    const readme = readFileSync(resolve(ROOT, 'src/trust/fonts/README.md'), 'utf8')
    const rows = [...readme.matchAll(/^\| `([^`]+)` \|[^|]*\| `([0-9a-f]{64})` \|$/gm)]
    expect(rows.map((r) => r[1])).toEqual([
      'SourceHanSansSC-Regular.otf', 'SourceHanSansSC-Bold.otf', 'LICENSE.OFL.txt',
      'SourceCodePro-Regular.otf', 'SourceCodePro-Medium.otf', 'LICENSE.SourceCodePro.txt',
    ])
    for (const [, name, hex] of rows) {
      const actual = createHash('sha256').update(readFileSync(resolve(ROOT, 'src/trust/fonts', name!))).digest('hex')
      expect(actual, name).toBe(hex)
    }
  })

  it('两端信任页 CSP 只允许同源字体', () => {
    // Tauri：trust 协议响应头由 Rust 下发，未单列 font-src 时回落到 default-src 'self'
    const rust = readFileSync(resolve(ROOT, 'src-tauri/src/lib.rs'), 'utf8')
    const tauri = rust.match(/let csp = format!\("([^"]+)"/)?.[1]
    expect(tauri).toBeDefined()
    expect(tauri).toMatch(/(^|; )default-src 'self'(;|$)/)
    expect(tauri).not.toMatch(/font-src/)
    // 网页：开发与预览服务器下发的 CSP
    const vite = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8')
    expect(vite).toMatch(/"font-src 'self'"/)
    expect(vite).toMatch(/"default-src 'self'"/)
  })
})
