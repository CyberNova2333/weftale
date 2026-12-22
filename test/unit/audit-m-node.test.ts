// SPDX-License-Identifier: AGPL-3.0-only
// 全量审计安全向 Medium（M-2 构建裁剪、M-4 原生桥／静态头、M-5 离线 Worker、M-10 sync-spec 符号链接）Node 单元测试。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { DEFAULT_RUNTIME_PROFILE } from '../../build/distribution-profile'
import { loadContracts } from '../../build/rpm-plugin'
import { syncFrom } from '../../tools/sync-spec.mjs'

const ROOT = resolve(import.meta.dirname, '../..')

describe('M-2: rpm-plugin 按 capabilities.online 与 capabilities.translation 裁剪根插件', () => {
  it('即使 officialPlugins.online/translate 为 true，只要 capabilities 禁用即从 runtime 契约集合中剔除', async () => {
    const profile = structuredClone(DEFAULT_RUNTIME_PROFILE)
    profile.capabilities.cloudSave = false
    profile.capabilities.online = false
    profile.capabilities.translation = false
    profile.officialPlugins.online = true
    profile.officialPlugins.translate = true

    const ids = (await loadContracts('runtime', profile)).map((c) => c.id)
    expect(ids).not.toContain('online')
    expect(ids).not.toContain('translate')
  })
})

describe('M-4: Android HostBridge isMainFrame 守卫与桌面响应安全头', () => {
  it('HostBridge.kt 拒绝 http://tauri.localhost 非主帧访问但保留 http://trust.localhost 独立 iframe', () => {
    const kt = readFileSync(resolve(ROOT, 'src-tauri/gen/android/app/src/main/java/io/weftale/app/HostBridge.kt'), 'utf8')
    expect(kt).toContain('origin == "http://tauri.localhost" && !isMainFrame')
    expect(kt).toContain('setOf("http://tauri.localhost", "http://trust.localhost")')
  })
})

describe('M-5: offline-worker.js 来源校验、缓存未命中 SRI+禁重定向、过期 trust 缓存回收', () => {
  function bootOfflineWorker(options: {
    origin?: string
    scope?: string
    pathname?: string
    files: Record<string, string>
    trustCachePrefix?: string
    initialCacheNames?: string[]
    clients?: Array<{ url: string }>
    cachedResponses?: Record<string, Response>
  }) {
    const origin = options.origin ?? 'https://trust.example.invalid'
    const scope = options.scope ?? `${origin}/offline-trust/${'a'.repeat(64)}/`
    const pathname = options.pathname ?? `/offline-trust/${'a'.repeat(64)}/worker.js`
    const listeners = new Map<string, Array<(ev: unknown) => void>>()
    const deletedCaches: string[] = []
    const fetchedRequests: Request[] = []
    const cacheNames = new Set(options.initialCacheNames ?? [])
    const cachedResponses = options.cachedResponses ?? {}

    const cachesMock = {
      open: async (name: string) => {
        cacheNames.add(name)
        return {
          keys: async () => Object.keys(options.files).map((p) => ({ url: new URL(p, scope).href })),
          addAll: async () => {},
        }
      },
      keys: async () => [...cacheNames],
      delete: async (name: string) => {
        deletedCaches.push(name)
        return cacheNames.delete(name)
      },
      match: async (url: string) => cachedResponses[url],
    }

    const fetchMock = async (req: Request) => {
      fetchedRequests.push(req)
      return new Response('ok', { status: 200 })
    }

    const sandbox: Record<string, unknown> = {
      URL,
      Request,
      Response,
      Map,
      Set,
      Promise,
      Object,
      Error,
      String,
      RegExp,
      release: {
        origin,
        files: options.files,
        ...(options.trustCachePrefix ? { trustCachePrefix: options.trustCachePrefix } : {}),
      },
      caches: cachesMock,
      fetch: fetchMock,
    }
    sandbox.self = {
      location: { origin, pathname },
      registration: { scope },
      clients: {
        matchAll: async () => options.clients ?? [],
      },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
    }

    const code = readFileSync(resolve(ROOT, 'build/offline-worker.js'), 'utf8')
    vm.runInNewContext(code, sandbox, { filename: 'offline-worker.js' })
    return { listeners, deletedCaches, fetchedRequests, scope }
  }

  it('message 仅接受同 scope 客户端；fetch 未命中携带 SRI 与 redirect=error；activate 回收无活跃客户端的旧 trust 缓存', async () => {
    const curVer = 'a'.repeat(64)
    const activeOldVer = 'b'.repeat(64)
    const deadOldVer = 'c'.repeat(64)
    const origin = 'https://trust.example.invalid'
    const trustPrefix = `weftale-offline:${origin}/offline-trust/`
    const sri = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

    const w = bootOfflineWorker({
      origin,
      scope: `${origin}/offline-trust/${curVer}/`,
      pathname: `/offline-trust/${curVer}/worker.js`,
      files: { 'trust.html': sri },
      trustCachePrefix: trustPrefix,
      initialCacheNames: [
        `${trustPrefix}${curVer}/:/offline-trust/${curVer}/worker.js`,
        `${trustPrefix}${activeOldVer}/:/offline-trust/${activeOldVer}/worker.js`,
        `${trustPrefix}${deadOldVer}/:/offline-trust/${deadOldVer}/worker.js`,
      ],
      clients: [{ url: `${origin}/offline-trust/${activeOldVer}/trust.html` }],
    })

    // 1. 跨 scope 客户端发 offline-ready 被忽略，同 scope 客户端正常应答 true
    const foreignReplies: unknown[] = []
    let msgWait: Promise<unknown> | undefined
    for (const fn of w.listeners.get('message') ?? []) {
      fn({
        data: 'offline-ready',
        source: { url: `${origin}/other/page.html` },
        ports: [{ postMessage: (v: unknown) => foreignReplies.push(v) }],
        waitUntil: (p: Promise<unknown>) => { msgWait = p },
      })
    }
    expect(msgWait).toBeUndefined()
    expect(foreignReplies).toEqual([])

    const localReplies: unknown[] = []
    for (const fn of w.listeners.get('message') ?? []) {
      fn({
        data: 'offline-ready',
        source: { url: `${w.scope}trust.html` },
        ports: [{ postMessage: (v: unknown) => localReplies.push(v) }],
        waitUntil: (p: Promise<unknown>) => { msgWait = p },
      })
    }
    await msgWait
    expect(localReplies).toEqual([true])

    // 2. fetch 缓存未命中强制使用带 integrity + redirect:'error' + credentials:'same-origin' 的新 Request
    let fetchPromise: Promise<Response> | undefined
    for (const fn of w.listeners.get('fetch') ?? []) {
      fn({
        request: new Request(`${w.scope}trust.html`, { method: 'GET' }),
        respondWith: (p: Promise<Response>) => { fetchPromise = p },
      })
    }
    await fetchPromise
    expect(w.fetchedRequests).toHaveLength(1)
    expect(w.fetchedRequests[0]!.integrity).toBe(sri)
    expect(w.fetchedRequests[0]!.redirect).toBe('error')
    expect(w.fetchedRequests[0]!.credentials).toBe('same-origin')

    // 3. activate 回收无客户端引用的 deadOldVer 缓存，保留 activeOldVer 与 curVer
    let activateWait: Promise<unknown> | undefined
    for (const fn of w.listeners.get('activate') ?? []) {
      fn({ waitUntil: (p: Promise<unknown>) => { activateWait = p } })
    }
    await activateWait
    expect(w.deletedCaches).toEqual([`${trustPrefix}${deadOldVer}/:/offline-trust/${deadOldVer}/worker.js`])
  })

  it('offline-plugin.ts 将 licenses/、fonts/ 纳入离线清单并为信任源注入 trustCachePrefix', () => {
    const src = readFileSync(resolve(ROOT, 'build/offline-plugin.ts'), 'utf8')
    expect(src).toContain("listDirRel('licenses')")
    expect(src).toContain("listDirRel('fonts')")
    expect(src).toContain('trustCachePrefix')
  })
})

describe('M-10: tools/sync-spec.mjs 拒绝符号链接而不是静默跳过', () => {
  it('上游目录含符号链接时 syncFrom 立即抛错中止', () => {
    const dir = mkdtempSync(join(tmpdir(), 'weftale-sync-symlink-'))
    try {
      mkdirSync(join(dir, 'schemas'), { recursive: true })
      mkdirSync(join(dir, 'conformance'), { recursive: true })
      mkdirSync(join(dir, 'tools/evaluators'), { recursive: true })
      mkdirSync(join(dir, 'LICENSES'), { recursive: true })
      writeFileSync(join(dir, 'LICENSES/Apache-2.0.txt'), 'Apache-2.0\n')
      writeFileSync(join(dir, 'schemas/real.schema.json'), '{}')
      symlinkSync(join(dir, 'schemas/real.schema.json'), join(dir, 'schemas/link.schema.json'))
      execFileSync('git', ['init', '-q'], { cwd: dir })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
      execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir })
      execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir })
      execFileSync('git', ['add', '.'], { cwd: dir })
      execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

      expect(() => syncFrom(dir)).toThrow('符号链接')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
