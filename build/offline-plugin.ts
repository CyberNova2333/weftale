// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import type { WebOrigins } from './web-origins.ts'

const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes)
type Files = Record<string, string>

/** 不可变的发布目录让正在使用旧版的窗口和准备新版的窗口都能按自己的 RPM 取文件。 */
export function offlinePlugin(origins: WebOrigins): Plugin {
  return {
    name: 'weftale-offline-release',
    writeBundle(output, bundle) {
      const root = resolve(output.dir!)
      const worker = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8')
      const file = (name: string) => readFileSync(resolve(root, name))
      const hashes = (names: Iterable<string>): Files => Object.fromEntries([...names].sort().map(name =>
        [name, 'sha256-' + digest(file(name)).digest('base64')]))
      const revision = (files: Files, extra: string) => digest(JSON.stringify([files, origins, worker, extra])).digest('hex')
      const copy = (folder: string, files: Files) => {
        for (const name of Object.keys(files)) {
          const to = resolve(root, folder, name)
          mkdirSync(dirname(to), { recursive: true })
          copyFileSync(resolve(root, name), to)
        }
      }
      const writeWorker = (path: string, origin: string, files: Files, entry?: string, extra?: Record<string, unknown>) =>
        writeFileSync(resolve(root, path), 'const release = ' + JSON.stringify({ origin, files, entry, ...(extra ?? {}) }) + '\n' + worker)
      const listDirRel = (subDir: string): string[] => {
        const start = resolve(root, subDir)
        if (!existsSync(start)) return []
        const out: string[] = []
        const walk = (dir: string) => {
          for (const item of readdirSync(dir, { withFileTypes: true })) {
            if (item.isSymbolicLink()) continue
            const full = resolve(dir, item.name)
            if (item.isDirectory()) walk(full)
            else if (item.isFile()) out.push(relative(root, full).split(sep).join('/'))
          }
        }
        walk(start)
        return out.sort()
      }

      // 信任源只部署本页及其静态依赖。CSS 的字体也是离线裁决时要用的资源。
      function dependencies(page: string, roots: string[] = []) {
        const files = new Set<string>([page])
        function collect(name: string) {
          if (files.has(name)) return
          files.add(name)
          const chunk = bundle[name]
          if (chunk?.type === 'chunk') {
            for (const dep of [...chunk.imports, ...chunk.dynamicImports,
              ...chunk.viteMetadata?.importedCss ?? [], ...chunk.viteMetadata?.importedAssets ?? []]) collect(dep)
          } else if (name.endsWith('.css')) {
            for (const match of file(name).toString().matchAll(/url\(["']?([^)'"]+)["']?\)/g)) {
              if (!match[1]!.startsWith('data:')) collect(new URL(match[1]!, 'https://build.invalid/' + name).pathname.slice(1))
            }
          }
        }
        for (const match of file(page).toString().matchAll(/(?:src|href)="\.\/([^"]+)"/g)) collect(match[1]!)
        for (const name of roots) collect(name)
        return files
      }
      const trustFiles = dependencies('trust.html')
      const trust = hashes(trustFiles)
      const trustId = revision(trust, 'trust')
      const trustDir = 'offline-trust/' + trustId
      copy(trustDir, trust)
      writeWorker(trustDir + '/worker.js', origins.trust, trust, undefined, {
        trustCachePrefix: 'weftale-offline:' + origins.trust + '/offline-trust/',
      })

      // 根插件和内置包按 RPM 读取，隔离页、图标、许可文本与离线字体也由运行时按名称读取（M-5）。
      const roots = Object.keys(bundle).filter(name => name.startsWith('core/') || name.startsWith('builtin/'))
      roots.push(
        'rpm.json',
        'ir-1.schema.json',
        'codec-sandbox.html',
        'brand/weftale.png',
        ...listDirRel('licenses'),
        ...listDirRel('fonts'),
      )
      const shell = hashes(dependencies('index.html', roots))
      const id = revision(shell, trustId)
      const folder = 'offline-app/' + id
      const html = file('index.html').toString().replace('<head>', '<head>\n    <base href="./' + folder + '/" data-offline-trust="' + trustId + '">')
      delete shell['index.html']
      copy(folder, shell)
      // 入口有稳定地址，可发现下一版；缓存回退的入口与该版文件放在同一个原子批次。
      writeFileSync(resolve(root, 'index.html'), html)
      const entries = Object.fromEntries(Object.entries(shell).map(([name, hash]) => [folder + '/' + name, hash]))
      entries['index.html'] = 'sha256-' + digest(html).digest('base64')
      writeWorker('offline-' + id + '.js', origins.shell, entries, 'index.html')
    },
  }
}
