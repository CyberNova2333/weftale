#!/usr/bin/env node
/**
 * 文档内容卫生检查：扫描站点 Markdown 及实际引用的工程导读。
 * 公开页面不能通过 @include 带入内部标记、本机材料或疑似凭据。
 *
 * 用法：node docs-site/tools/check-content.mjs
 * 退出码：0 = 全部通过；1 = 存在命中或无法完整核查。
 */
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const REPO_ROOT = resolve(ROOT, '..')
const INCLUDE_ROOTS = [ROOT, join(REPO_ROOT, 'repo-docs')]
const SKIP_DIRS = new Set(['node_modules', '.vitepress', 'public', 'tools', '.git'])
// 与 VitePress processIncludes 的全文匹配规则一致，允许标记周围换行。
const INCLUDE = /<!--\s*@include:\s*(.*?)\s*-->/g

const RULES = [
  { name: '内部决策或设计版本', pattern: /\bQ\d{1,3}\b|\bTBD(?:[- ]?\d+)?\b|\bdoc-v\d/i },
  { name: '内部索引或审计材料', pattern: /rules-index|漏洞审计|old-indexes|漏洞审计报告/ },
  { name: '内部服务或仓库名', pattern: /api-server|resource-server/ },
  { name: '本机绝对路径', pattern: /\/home\/[^/\s]+\/|[A-Za-z]:\\Users\\/ },
  { name: '非中性措辞', pattern: /原游戏|还原|1:1/ },
  { name: '疑似密钥或令牌', pattern: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}/ },
  { name: '模型档位或版本', pattern: /\b(Opus|Sonnet|Haiku|GPT-\d|Claude \d)\b/ },
  { name: '未完成标记', pattern: /\bTODO\b|\bFIXME\b/ },
]

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    const stat = lstatSync(full)
    if (stat.isSymbolicLink()) {
      hits.push(label(full) + ' [符号链接] 文档扫描输入不能使用符号链接')
    } else if (stat.isDirectory()) {
      collect(full, out)
    } else if (stat.isFile() && name.endsWith('.md')) {
      out.push(full)
    }
  }
  return out
}

function inside(root, path) {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

// 在解析相对引用之前拒绝路径中的每一层符号链接，保持检查器与渲染器的路径语义一致。
function hasSymlink(file) {
  let current = REPO_ROOT
  for (const part of relative(REPO_ROOT, file).split(sep)) {
    current = join(current, part)
    if (lstatSync(current).isSymbolicLink()) return true
  }
  return false
}

const hits = []
const label = (file) => relative(ROOT, file).split(sep).join('/')
const files = collect(ROOT)
const visited = new Set()
const includedFiles = new Set()

function scan(file, ancestors = new Set()) {
  if (ancestors.has(file)) {
    hits.push(label(file) + ' [引用循环] 无法完整检查公开内容')
    return
  }
  if (visited.has(file)) return
  visited.add(file)
  const source = readFileSync(file, 'utf8')
  const nextAncestors = new Set([...ancestors, file])
  source.split(/\r?\n/).forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        hits.push(label(file) + ':' + (index + 1) + ' [' + rule.name + '] ' + line.trim().slice(0, 160))
      }
    }
  })
  for (const match of source.matchAll(INCLUDE)) {
    const includePath = match[1].trim()
    const line = source.slice(0, match.index).split(/\r?\n/).length
    const location = label(file) + ':' + line
    // 当前站点仅使用完整 Markdown 相对引用；片段与源目录别名须明确报错。
    if (!includePath.endsWith('.md') || /[{}#]/.test(includePath) || isAbsolute(includePath) || includePath.startsWith('@')) {
      hits.push(location + ' [引用语法] 仅支持完整 Markdown 相对路径')
      continue
    }
    try {
      const requested = resolve(dirname(file), includePath)
      if (!INCLUDE_ROOTS.some((root) => inside(root, requested))) {
        hits.push(location + ' [引用范围] 只允许站点与工程导读中的 Markdown 文件')
        continue
      }
      if (hasSymlink(requested)) {
        hits.push(location + ' [符号链接] Markdown 引用不能经过符号链接')
        continue
      }
      const target = realpathSync(requested)
      if (!INCLUDE_ROOTS.some((root) => inside(root, target)) || !statSync(target).isFile()) {
        hits.push(location + ' [引用范围] 只允许站点与工程导读中的 Markdown 文件')
        continue
      }
      includedFiles.add(target)
      scan(target, nextAncestors)
    } catch {
      hits.push(location + ' [引用读取] 无法完整读取被引用的 Markdown 文件')
    }
  }
}

for (const file of files) {
  if (relative(ROOT, file) === 'README.md') continue
  scan(realpathSync(file))
}

if (hits.length > 0) {
  console.error('扫描 ' + files.length + ' 个 Markdown 文件及 ' + includedFiles.size + ' 份引用源，发现 ' + hits.length + ' 处命中：')
  for (const hit of hits) console.error('  - ' + hit)
  process.exit(1)
}

console.log('扫描 ' + files.length + ' 个 Markdown 文件及 ' + includedFiles.size + ' 份引用源，内容卫生检查全部通过。')
