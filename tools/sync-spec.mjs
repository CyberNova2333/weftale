// SPDX-License-Identifier: Apache-2.0
// 从上游独立规范仓（weftale-spec）以只读锁版本方式同步 Schema、黄金向量与判定器。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')
const SPEC_DIR = resolve(ROOT, 'spec/weftale-spec')
const LOCK_FILE = resolve(ROOT, 'spec/weftale-spec.lock.json')

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const toPosix = (p) => p.split(sep).join('/')

function assertWithin(baseDir, targetPath, label) {
  const base = resolve(baseDir)
  const target = resolve(targetPath)
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error(`${label} 越出允许目录边界：${targetPath}`)
  }
  return target
}

function walkFiles(dir) {
  if (!existsSync(dir)) return []
  if (lstatSync(dir).isSymbolicLink()) {
    throw new Error(`规范同步目录禁止符号链接：${dir}`)
  }
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`规范快照禁止符号链接：${full}`)
    }
    if (entry.isDirectory()) out.push(...walkFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out.sort()
}

function collectSourceFiles(srcRoot) {
  const candidates = []
  const pushTree = (subDir, ext) => {
    const abs = resolve(srcRoot, subDir)
    if (!existsSync(abs)) throw new Error(`上游规范仓缺少目录：${abs}`)
    for (const file of walkFiles(abs)) {
      if (!ext || file.endsWith(ext)) candidates.push({ src: file, rel: toPosix(relative(srcRoot, file)) })
    }
  }
  pushTree('schemas', '.schema.json')
  pushTree('conformance', '.json')
  pushTree('tools/evaluators', '.mjs')
  const apache = assertWithin(srcRoot, resolve(srcRoot, 'LICENSES/Apache-2.0.txt'), '上游许可文件')
  if (!existsSync(apache)) throw new Error(`上游规范仓缺少 Apache-2.0 许可文件：${apache}`)
  if (lstatSync(apache).isSymbolicLink()) throw new Error(`上游许可文件禁止为符号链接：${apache}`)
  candidates.push({ src: apache, rel: 'LICENSES/Apache-2.0.txt' })
  candidates.sort((a, b) => a.rel.localeCompare(b.rel))
  return candidates
}

export function syncFrom(srcRootRaw) {
  const srcRoot = resolve(srcRootRaw)
  const commit = execFileSync('git', ['-C', srcRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`无效的 git 提交哈希：${commit}`)
  const dirty = execFileSync('git', ['-C', srcRoot, 'status', '--porcelain'], { encoding: 'utf8' }).trim()
  if (dirty) throw new Error(`上游规范仓工作区不干净，拒绝写入锁文件：\n${dirty}`)

  const sources = collectSourceFiles(srcRoot)
  rmSync(SPEC_DIR, { recursive: true, force: true })
  mkdirSync(SPEC_DIR, { recursive: true })

  const files = {}
  for (const item of sources) {
    assertWithin(srcRoot, item.src, '上游源文件')
    const dst = assertWithin(SPEC_DIR, resolve(SPEC_DIR, item.rel), '目标快照文件')
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(item.src, dst)
    files[item.rel] = sha256(readFileSync(dst))
  }

  const lock = {
    schemaVersion: 1,
    repository: 'CyberNova2333/weftale-spec',
    commit,
    license: 'Apache-2.0',
    files,
  }
  writeFileSync(LOCK_FILE, JSON.stringify(lock, null, 2) + '\n', 'utf8')
  return { commit, fileCount: sources.length }
}

export function verifySpecSnapshot() {
  if (!existsSync(LOCK_FILE)) throw new Error(`缺少规范锁文件：${LOCK_FILE}`)
  const lock = JSON.parse(readFileSync(LOCK_FILE, 'utf8'))
  if (lock.schemaVersion !== 1 || !/^[0-9a-f]{40}$/.test(String(lock.commit ?? ''))) {
    throw new Error('spec/weftale-spec.lock.json 格式无效')
  }
  const expectedEntries = Object.entries(lock.files ?? {})
  if (expectedEntries.length === 0) throw new Error('spec/weftale-spec.lock.json 未登记任何文件')

  const actualFiles = walkFiles(SPEC_DIR).map((f) => toPosix(relative(SPEC_DIR, f)))
  const actualSet = new Set(actualFiles)
  const expectedSet = new Set(expectedEntries.map(([rel]) => rel))

  for (const rel of actualFiles) {
    if (!expectedSet.has(rel)) throw new Error(`spec/weftale-spec/ 存在未登记文件：${rel}`)
  }
  for (const [rel, expectedHash] of expectedEntries) {
    if (!actualSet.has(rel)) throw new Error(`spec/weftale-spec/ 缺少锁定文件：${rel}`)
    const dst = assertWithin(SPEC_DIR, resolve(SPEC_DIR, rel), '锁定规范文件')
    const st = lstatSync(dst)
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`非普通文件或含符号链接：${rel}`)
    const actualHash = sha256(readFileSync(dst))
    if (actualHash !== expectedHash) {
      throw new Error(`规范快照哈希不一致：${rel}（期望 ${expectedHash}，实际 ${actualHash}）`)
    }
  }
  return { commit: lock.commit, fileCount: expectedEntries.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const fromIdx = args.indexOf('--from')
  if (fromIdx !== -1) {
    const src = args[fromIdx + 1]
    if (!src) {
      console.error('用法：node tools/sync-spec.mjs --from <weftale-spec 路径> | --check')
      process.exit(2)
    }
    const res = syncFrom(src)
    console.log(`[sync-spec] 已同步 weftale-spec@${res.commit.slice(0, 12)}（${res.fileCount} 份文件）`)
  } else if (args.includes('--check') || args.length === 0) {
    const res = verifySpecSnapshot()
    console.log(`[spec:check] OK: weftale-spec@${res.commit.slice(0, 12)}（${res.fileCount} 份文件哈希全一致）`)
  } else {
    console.error('用法：node tools/sync-spec.mjs --from <weftale-spec 路径> | --check')
    process.exit(2)
  }
}
