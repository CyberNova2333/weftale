#!/usr/bin/env node
/**
 * 文档内容卫生检查：扫描所有 Markdown，报告不应出现在公开文档站的内部标记、
 * 具体外部内容名称、非中性措辞与疑似凭据。
 *
 * 用法：node tools/check-content.mjs
 * 退出码：0 = 全部通过；1 = 存在命中。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const SKIP_DIRS = new Set(['node_modules', '.vitepress', 'public', 'tools', '.git'])

const RULES = [
  { name: '内部决策编号', pattern: /\bQ\d{1,3}\b|\bTBD-\d+\b/ },
  { name: '内部索引或审计材料', pattern: /rules-index|漏洞审计|old-indexes|漏洞审计报告/ },
  { name: '内部服务或仓库名', pattern: /api-server|resource-server/ },
  { name: '具体外部内容名称', pattern: /外部作品|外部作品|external|external work|avatar|装备/ },
  { name: '非中性措辞', pattern: /原游戏|还原|1:1/ },
  { name: '疑似密钥或令牌', pattern: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}/ },
  { name: '模型档位或版本', pattern: /\b(Opus|Sonnet|Haiku|GPT-\d|Claude \d)\b/ },
  { name: '未完成标记', pattern: /\bTODO\b|\bFIXME\b/ },
]

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      collect(full, out)
    } else if (name.endsWith('.md')) {
      out.push(full)
    }
  }
  return out
}

const files = collect(ROOT)
const hits = []

for (const file of files) {
  const rel = relative(ROOT, file).split(sep).join('/')
  if (rel === 'README.md') continue
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        hits.push(`${rel}:${index + 1} [${rule.name}] ${line.trim().slice(0, 160)}`)
      }
    }
  })
}

if (hits.length > 0) {
  console.error(`扫描 ${files.length} 个 Markdown 文件，发现 ${hits.length} 处命中：`)
  for (const hit of hits) console.error('  - ' + hit)
  process.exit(1)
}

console.log(`扫描 ${files.length} 个 Markdown 文件，内容卫生检查全部通过。`)
