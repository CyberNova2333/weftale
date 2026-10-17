#!/usr/bin/env node
/**
 * 站内链接检查：扫描 docs-site 下的 Markdown 与 VitePress 配置，
 * 校验绝对路径链接能落到实际页面，并报告找不到目标的链接。
 *
 * 用法：node tools/check-links.mjs
 * 退出码：0 = 全部通过；1 = 存在断链或路由不合法。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const SKIP_DIRS = new Set(['node_modules', '.vitepress', 'public', 'tools', '.git'])

/** 递归收集 Markdown 文件。 */
function collectMarkdown(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      collectMarkdown(full, out)
    } else if (name.endsWith('.md')) {
      out.push(full)
    }
  }
  return out
}

/** 路由 → 可能的页面文件。 */
function routeToCandidates(route) {
  const clean = route.replace(/^\/+|\/+$/g, '')
  if (clean === '') return ['index.md']
  return [clean + '.md', join(clean, 'index.md')]
}

const files = collectMarkdown(ROOT)
const routeSet = new Set()

for (const file of files) {
  const rel = relative(ROOT, file).split(sep).join('/')
  const route = '/' + rel.replace(/\.md$/, '').replace(/(^|\/)index$/, '$1')
  routeSet.add(route === '/' ? '/' : route.replace(/\/$/, ''))
  // 同时登记带尾斜杠的索引路由，便于报告可读。
  if (rel.endsWith('index.md')) {
    const dir = rel.slice(0, -'index.md'.length)
    routeSet.add('/' + dir)
  }
}

/** 判断链接目标是否存在。 */
function resolveRoute(route) {
  const candidates = routeToCandidates(route)
  return candidates.some((candidate) => {
    try {
      return statSync(join(ROOT, candidate)).isFile()
    } catch {
      return false
    }
  })
}

const linkPattern = /\[[^\]]*\]\((\/[^)\s#]*)(#[^)]*)?\)/g
const problems = []
let checked = 0

for (const file of files) {
  const rel = relative(ROOT, file).split(sep).join('/')
  const text = readFileSync(file, 'utf8')
    .replace(/^---[\s\S]*?---/, '')
    .replace(/```[\s\S]*?```/g, '')
  let match
  while ((match = linkPattern.exec(text)) !== null) {
    checked += 1
    const route = match[1]
    if (route.startsWith('//') || route.startsWith('/brand/')) continue
    if (!resolveRoute(route)) {
      problems.push(`${rel}: 断链 ${match[0]}`)
    }
  }
}

// 配置里的 sidebar/nav 链接也要能落到页面。
const configPath = join(ROOT, '.vitepress', 'config.mts')
const config = readFileSync(configPath, 'utf8')
const configLinkPattern = /link:\s*'(\/[^']*)'/g
let configMatch
while ((configMatch = configLinkPattern.exec(config)) !== null) {
  checked += 1
  if (!resolveRoute(configMatch[1])) {
    problems.push(`.vitepress/config.mts: 导航/侧栏链接无对应页面 ${configMatch[1]}`)
  }
}

if (problems.length > 0) {
  console.error(`检查 ${checked} 条链接，发现 ${problems.length} 个问题：`)
  for (const problem of problems) console.error('  - ' + problem)
  process.exit(1)
}

console.log(`检查 ${checked} 条站内链接，全部通过（共 ${files.length} 个 Markdown 文件）。`)
