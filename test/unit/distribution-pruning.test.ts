// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期 Distribution Profile 校验、静态裁剪、运行时 Guard 降级与真实 Vite 产物验证（weftale-spec v1）。
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { readBuiltinPacks } from '../../build/builtin-packs'
import {
  DEFAULT_RUNTIME_PROFILE,
  OPTIONAL_OFFICIAL_PLUGINS,
  loadDistributionProfile,
  type DistributionProfile,
} from '../../build/distribution-profile'
import { filterBuiltinPacks, loadContracts } from '../../build/rpm-plugin'
import { createGuardPipeline, evaluateGuard, type UnitInput } from '../../src/core/kernel/guard/judge'
import type { UnitManifest } from '../../src/core/kernel/manifest'
import { createProfileGuardRules } from '../../src/shared/build-profile'
import type { TaggedHash } from '../../src/shared/hash'
import type { Rpm } from '../../src/shared/rpm'

const ROOT = resolve(import.meta.dirname, '../..')
const CLOSED_VECTOR_PATH = resolve(ROOT, 'spec/weftale-spec/conformance/distribution-profile/valid/standalone-closed.json')
const CLOSED_PROFILE = (JSON.parse(readFileSync(CLOSED_VECTOR_PATH, 'utf8')) as { input: DistributionProfile }).input

const H = (ch: string): TaggedHash => `sha256:${ch.repeat(64)}` as TaggedHash

function makeMinimalRpm(): Rpm {
  return {
    buildId: '2026.12.15-disttest',
    buildChannel: 'release',
    rootPlugins: [
      { id: 'kernel', contract: 'kernel@1', entryHash: H('1') },
      { id: 'platform', contract: 'platform@1', entryHash: H('2') },
    ],
    services: [],
    slots: [],
    registries: [{ owner: 'platform', id: 'ui:skins', policy: 'public' }],
    builtinPacks: [],
    manifestHash: H('f'),
  }
}

function makeUnitInput(over: Partial<UnitInput> = {}): UnitInput {
  const manifest: UnitManifest = {
    format: 1,
    id: 'demo.unit',
    version: '1.0.0',
    name: 'Demo Unit',
    publisher: 'Tester',
    kind: 'datapack',
    ir: '^1',
    files: { 'data/a.json': H('1') },
    targets: ['platform@1'],
    caps: [],
    registers: [],
    writes: { hooks: [], intercepts: [], isolateProvides: [] },
  }
  return {
    target: 'unit',
    rpm: makeMinimalRpm(),
    channel: 'release',
    manifest,
    content: {
      hasCode: false,
      hasData: true,
      hasAssets: false,
      hasSecureUiAssets: false,
      totalBytes: 64,
      fileCount: 1,
      largestFile: 64,
      largestRatio: 1,
    },
    signature: { state: 'valid', algorithm: 'ml-dsa-65', fingerprint: H('a') },
    archiveHash: H('9'),
    isolated: false,
    dataWrites: [],
    runtime: { hostCaps: [], takenImplNames: new Map(), takenReplace: new Set(), takenFlagNamespaces: new Set() },
    signingList: { publishers: [{ name: 'Tester', fingerprint: H('a') }], revoked: [], expired: false },
    trust: { publishers: [{ name: 'Tester', fingerprint: H('a'), recordedAt: 1 }] },
    ...over,
  }
}

function listFilesRec(dir: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listFilesRec(join(dir, entry.name), rel))
    else out.push(rel)
  }
  return out
}

describe('Distribution Profile 构建裁剪与准入规则', () => {
  it('默认全功能 runtime 配置保留全部 15 个核心根插件，CLOSED 配置仅保留 9 个必选核心根插件', async () => {
    const fullIds = (await loadContracts('runtime', DEFAULT_RUNTIME_PROFILE)).map((c) => c.id)
    expect(fullIds).toHaveLength(15)
    for (const opt of OPTIONAL_OFFICIAL_PLUGINS) expect(fullIds).toContain(opt)

    const closedIds = (await loadContracts('runtime', CLOSED_PROFILE)).map((c) => c.id)
    expect(closedIds).toEqual(['asset', 'audio', 'extra', 'kernel', 'platform', 'save', 'scriptplay', 'stage', 'text'])
    expect(closedIds).not.toContain('author')
    for (const opt of OPTIONAL_OFFICIAL_PLUGINS) expect(closedIds).not.toContain(opt)
  })

  it('builtin 包按 officialPlugins.battle 与 capabilities.skins 静态裁剪', () => {
    const allPacks = readBuiltinPacks(resolve(ROOT, 'builtin'))
    expect(allPacks.map((p) => p.id).sort()).toEqual(['framework.battle', 'framework.sample', 'framework.skins'])

    const pruned = filterBuiltinPacks(allPacks, CLOSED_PROFILE)
    expect(pruned.map((p) => p.id)).toEqual(['framework.sample'])
  })

  it('loadDistributionProfile 拒绝 editor 目标（INV-DIST-009）、buildMode 冲突与未实现的遥测上报', () => {
    expect(() => loadDistributionProfile(CLOSED_VECTOR_PATH, 'release', 'editor', false)).toThrow(/INV-DIST-009/)
    const work = mkdtempSync(join(tmpdir(), 'weftale-profile-check-'))
    try {
      const releaseFile = join(work, 'release.json')
      writeFileSync(releaseFile, JSON.stringify(CLOSED_PROFILE, null, 2))
      expect(() => loadDistributionProfile(releaseFile, 'debug', 'runtime', false)).toThrow(/buildMode/)

      const telemProfile = structuredClone(CLOSED_PROFILE)
      telemProfile.buildMode = 'release'
      telemProfile.capabilities.telemetry = {
        enabled: true,
        endpoint: 'https://telemetry.example.invalid/v1/ingest',
        requireExplicitConsent: true,
      }
      telemProfile.officialPlugins.telemetry = true
      const telemFile = join(work, 'telemetry.json')
      writeFileSync(telemFile, JSON.stringify(telemProfile, null, 2))
      expect(() => loadDistributionProfile(telemFile, 'release', 'runtime', false)).toThrow(/telemetry/)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('standalone-closed 提取出来的 raw JSON 是独立合法 profile 载体', () => {
    const work = mkdtempSync(join(tmpdir(), 'weftale-profile-load-'))
    try {
      const profilePath = join(work, 'standalone-closed.json')
      writeFileSync(profilePath, JSON.stringify(CLOSED_PROFILE, null, 2))
      const resolved = loadDistributionProfile(profilePath, 'release', 'runtime', false)
      expect(resolved.explicit).toBe(true)
      expect(resolved.evaluation.ok).toBe(true)
      expect(resolved.evaluation.prunedModules).toContain('runtime-shop-client')
      expect(resolved.evaluation.prunedModules).toContain('official-plugin-online')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('Profile Guard 规则拒绝被关闭的 Mod／皮肤写入／历史 Ed25519 签名，放行后量子签名数据包', () => {
    const pipeline = createGuardPipeline(createProfileGuardRules({
      allowMods: false,
      allowSkins: false,
      allowLegacyEd25519: false,
    }))

    // 1. 允许 ml-dsa-65 签名且未写 ui:skins 的普通数据包
    const okRes = evaluateGuard(makeUnitInput(), { pipeline })
    expect(okRes.verdict.decision).toBe('allow')

    // 2. allowMods=false 时拒绝非内置代码包（plugin / mod）
    const pluginManifest: UnitManifest = {
      format: 1,
      id: 'demo.plugin',
      version: '1.0.0',
      name: 'Demo Plugin',
      publisher: 'Tester',
      kind: 'plugin',
      persistence: 'none',
      entry: 'code/index.js',
      files: { 'code/index.js': H('2') },
      targets: ['platform@1'],
      caps: [],
      budget: { archiveBytes: 1024, fileBytes: 512, fileCount: 4, ratio: 5 },
      registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
    }
    const pluginRes = evaluateGuard(makeUnitInput({
      manifest: pluginManifest,
      content: {
        hasCode: true,
        hasData: false,
        hasAssets: false,
        hasSecureUiAssets: false,
        totalBytes: 128,
        fileCount: 1,
        largestFile: 128,
        largestRatio: 1,
      },
    }), { pipeline })
    expect(pluginRes.verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    // 3. allowSkins=false 时拒绝写入 ui:skins
    const skinRes = evaluateGuard(makeUnitInput({
      dataWrites: [{ registry: 'ui:skins', id: 'demo:dark', reservedNs: false }],
    }), { pipeline })
    expect(skinRes.verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    // 4. allowLegacyEd25519=false 时拒绝 ed25519 签名
    const edRes = evaluateGuard(makeUnitInput({
      signature: { state: 'valid', algorithm: 'ed25519', fingerprint: H('a') },
    }), { pipeline })
    expect(edRes.verdict).toEqual({ decision: 'reject', code: 'GUARD_SIGNATURE_INVALID' })
  })

  it('真实 Vite 静态裁剪构建：按 standalone-closed 排除可选根插件、builtin 包与商店/联机前端代码', async () => {
    const work = mkdtempSync(join(tmpdir(), 'weftale-vite-closed-'))
    const profileFile = join(work, 'profile.json')
    const outDir = join(work, 'out')

    // rpmPlugin 在 release 模式下要求 Git 工作区干净，因此测试使用 buildMode: 'debug' 且其余关闭开关保持与 standalone-closed 完全一致
    const closedDebug: DistributionProfile = structuredClone(CLOSED_PROFILE)
    closedDebug.buildMode = 'debug'
    closedDebug.capabilities.devTools = false
    writeFileSync(profileFile, JSON.stringify(closedDebug, null, 2))

    const prevEnv = {
      ADV_DISTRIBUTION_PROFILE: process.env.ADV_DISTRIBUTION_PROFILE,
      ADV_BUILD_TARGET: process.env.ADV_BUILD_TARGET,
      ADV_BUILD_HOST: process.env.ADV_BUILD_HOST,
      ADV_WEB_PAGES: process.env.ADV_WEB_PAGES,
    }

    try {
      process.env.ADV_DISTRIBUTION_PROFILE = profileFile
      process.env.ADV_BUILD_TARGET = 'runtime'
      delete process.env.ADV_BUILD_HOST
      delete process.env.ADV_WEB_PAGES

      await build({
        mode: 'debug',
        configLoader: 'bundle',
        logLevel: 'silent',
        build: { outDir },
      })

      expect(existsSync(join(outDir, 'rpm.json'))).toBe(true)
      expect(existsSync(join(outDir, 'distribution-report.json'))).toBe(true)
      expect(existsSync(join(outDir, 'core/author.js'))).toBe(false)
      for (const opt of OPTIONAL_OFFICIAL_PLUGINS) {
        expect(existsSync(join(outDir, `core/${opt}.js`))).toBe(false)
      }
      expect(existsSync(join(outDir, 'builtin/framework.battle.json'))).toBe(false)
      expect(existsSync(join(outDir, 'builtin/framework.skins.json'))).toBe(false)
      expect(existsSync(join(outDir, 'builtin/framework.sample.json'))).toBe(true)

      const report = JSON.parse(readFileSync(join(outDir, 'distribution-report.json'), 'utf8')) as {
        ok: boolean
        appId: string
        shellMode: string
        prunedModules: string[]
      }
      expect(report.ok).toBe(true)
      expect(report.appId).toBe('example-standalone-vn')
      expect(report.shellMode).toBe('standalone')
      expect(report.prunedModules).toContain('editor-ide')
      expect(report.prunedModules).toContain('runtime-shop-client')
      expect(report.prunedModules).toContain('official-plugin-online')

      const rpm = JSON.parse(readFileSync(join(outDir, 'rpm.json'), 'utf8')) as Rpm
      expect(rpm.rootPlugins.map((p) => p.id)).toEqual([
        'asset', 'audio', 'extra', 'kernel', 'platform', 'save', 'scriptplay', 'stage', 'text',
      ])
      expect(rpm.builtinPacks.map((p) => p.id)).toEqual(['framework.sample'])

      const jsFiles = listFilesRec(outDir).filter((f) => f.endsWith('.js'))
      expect(jsFiles.length).toBeGreaterThan(0)
      for (const rel of jsFiles) {
        const code = readFileSync(join(outDir, rel), 'utf8')
        expect(code).not.toContain('weftale-registry-coordinator')
        expect(code).not.toContain('online-hub-dialog')
        expect(code).not.toContain('online-hub-modal')
      }
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(work, { recursive: true, force: true })
    }
  }, 30_000)

  it('build/web.mjs 强制锁定 ADV_BUILD_TARGET=runtime，不受外层环境变量污染（H-12）', () => {
    const source = readFileSync(resolve(ROOT, 'build/web.mjs'), 'utf8')
    expect(source).toMatch(/process\.env\.ADV_BUILD_TARGET\s*=\s*['"]runtime['"]/)
  })
})
