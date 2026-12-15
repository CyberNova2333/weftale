// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期发行配置（Distribution Profile v1）解析、Schema 与不变量校验以及静态裁剪驱动模块。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateDistributionProfile } from '../spec/weftale-spec/tools/evaluators/distribution-profile.mjs'
import type { BuildChannel } from '../src/shared/rpm.ts'
import type { BuildTarget } from './rpm-plugin.ts'
import { validateJsonSchema, type JsonSchemaNode } from './json-schema-lite.ts'

export const OPTIONAL_OFFICIAL_PLUGINS = ['battle', 'growth', 'collection', 'explore', 'translate', 'online'] as const
export type OptionalOfficialPluginId = (typeof OPTIONAL_OFFICIAL_PLUGINS)[number]

export interface DistributionProfile {
  schemaVersion: '1.0.0'
  appId: string
  buildMode: 'release' | 'debug'
  targetPlatforms: Array<'web' | 'tauri-desktop' | 'tauri-mobile'>
  shellMode: 'standalone' | 'launcher' | 'preview'
  capabilities: {
    mods: boolean
    extensionShop: {
      mode: 'disabled' | 'official' | 'custom'
      registryOrigin?: string
      trustOrigin?: string
    }
    skins: boolean
    translation: boolean
    online: boolean
    cloudSave: boolean
    telemetry: {
      enabled: boolean
      endpoint?: string
      requireExplicitConsent: boolean
    }
    devTools: boolean
  }
  officialPlugins: {
    battle: boolean
    growth: boolean
    collection: boolean
    explore: boolean
    translate: boolean
    online: boolean
    telemetry: boolean
  }
  signing: {
    requirePostQuantum: boolean
    allowLegacyEd25519VerifyOnly: boolean
  }
}

export interface DistributionEvaluation {
  ok: boolean
  errors: string[]
  schemaErrors: string[]
  activeModules: string[]
  prunedModules: string[]
}

export interface ResolvedBuildProfile {
  explicit: boolean
  sourcePath?: string
  profile: DistributionProfile
  evaluation: DistributionEvaluation
}

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PROFILE_SCHEMA = JSON.parse(
  readFileSync(resolve(ROOT, 'spec/weftale-spec/schemas/distribution-profile.schema.json'), 'utf8'),
) as JsonSchemaNode

export function defaultDistributionProfile(channel: BuildChannel, pages = false): DistributionProfile {
  return {
    schemaVersion: '1.0.0',
    appId: pages ? 'weftale-preview' : 'weftale-default',
    buildMode: channel,
    targetPlatforms: ['web', 'tauri-desktop', 'tauri-mobile'],
    shellMode: pages ? 'preview' : 'launcher',
    capabilities: {
      mods: true,
      extensionShop: { mode: 'official' },
      skins: true,
      translation: true,
      online: true,
      cloudSave: true,
      telemetry: {
        enabled: false,
        requireExplicitConsent: true,
      },
      devTools: channel === 'debug',
    },
    officialPlugins: {
      battle: true,
      growth: true,
      collection: true,
      explore: true,
      translate: true,
      online: true,
      telemetry: false,
    },
    signing: {
      requirePostQuantum: true,
      allowLegacyEd25519VerifyOnly: true,
    },
  }
}

export const DEFAULT_RUNTIME_PROFILE: DistributionProfile = defaultDistributionProfile('release', false)
export const DEFAULT_DEBUG_PROFILE: DistributionProfile = defaultDistributionProfile('debug', false)

/**
 * 依据 weftale-spec 的 JSON Schema 与 9 条分布不变量（INV-DIST-001..009）联合校验发行配置。
 */
export function validateDistributionProfile(input: unknown): DistributionEvaluation {
  const schemaResult = validateJsonSchema(PROFILE_SCHEMA, input)
  const evalResult = evaluateDistributionProfile(input)
  const errors = new Set(evalResult.errors)
  if (!schemaResult.ok) errors.add('DIST_PROFILE_SCHEMA_INVALID')
  return {
    ok: errors.size === 0,
    errors: [...errors],
    schemaErrors: schemaResult.errors,
    activeModules: evalResult.activeModules,
    prunedModules: evalResult.prunedModules,
  }
}

/**
 * 载入或生成构建期使用的发行配置，并在越权、渠道冲突或未实现能力（telemetry）上 fail-closed。
 */
export function loadDistributionProfile(
  profilePath: string | undefined,
  channel: BuildChannel,
  target: BuildTarget,
  pages: boolean,
): ResolvedBuildProfile {
  if (!profilePath) {
    const profile = defaultDistributionProfile(channel, pages)
    const evaluation = validateDistributionProfile(profile)
    if (!evaluation.ok) {
      throw new Error(`内部默认发行配置自检失败：${evaluation.errors.join(', ')}`)
    }
    return { explicit: false, profile, evaluation }
  }

  if (target === 'editor') {
    throw new Error('INV-DIST-009：发行配置禁止用于 editor 构建目标（编辑器不得进入玩家分发产物）')
  }

  const absPath = resolve(ROOT, profilePath)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(absPath, 'utf8'))
  } catch (e) {
    throw new Error(`读取发行配置失败（${absPath}）：${e instanceof Error ? e.message : String(e)}`)
  }

  const evaluation = validateDistributionProfile(raw)
  if (!evaluation.ok) {
    const detail = evaluation.schemaErrors.length ? `（${evaluation.schemaErrors.slice(0, 3).join('；')}）` : ''
    throw new Error(`发行配置校验失败：${evaluation.errors.join(', ')}${detail}`)
  }

  const profile = raw as DistributionProfile
  if (profile.buildMode !== channel) {
    throw new Error(`发行配置 buildMode (${profile.buildMode}) 与当前构建模式 (${channel}) 不一致，拒绝静默降级`)
  }
  if (profile.capabilities.telemetry.enabled || profile.officialPlugins.telemetry) {
    throw new Error('当前版本尚未内置 telemetry 上报客户端实现，无法构建开启遥测的发行包')
  }
  return { explicit: true, sourcePath: absPath, profile, evaluation }
}
