// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期发行配置在共享层对应的纯函数准入规则（仅依据传入布尔选项判定，不读取任何环境变量或宿主全局）。
import type { RejectCode } from './codes.ts'
import type { SignatureFacts } from './guard-types.ts'

export type ProfileShellMode = 'standalone' | 'launcher' | 'preview'
export type ProfileShopMode = 'disabled' | 'official' | 'custom'

export interface ProfileGuardOptions {
  readonly allowMods: boolean
  readonly allowSkins: boolean
  readonly allowLegacyEd25519: boolean
}

export interface ProfileGuardEvalContext {
  readonly input: {
    readonly builtinPack?: boolean
    readonly content: { readonly hasCode: boolean }
    readonly manifest: {
      readonly kind: string
      readonly registers?: ReadonlyArray<{ readonly slot: string }>
    }
    readonly signature: SignatureFacts
    readonly dataWrites?: ReadonlyArray<{ readonly registry: string }>
  }
  readonly writeTargets: readonly string[]
}

export interface ProfileGuardRule {
  readonly id: string
  readonly order: number
  evaluate(ctx: ProfileGuardEvalContext): RejectCode | void
}

/**
 * 依据构建期冻结的发行能力开关生成补充 Guard 规则：
 * - allowMods=false：非内置单元若包含代码或声明为 plugin/mod，即拒绝（GUARD_POLICY_CLOSED）；
 * - allowSkins=false：非内置单元若写入 ui:skins 注册表，即拒绝（GUARD_POLICY_CLOSED）；
 * - allowLegacyEd25519=false：拒绝历史 ed25519 签名（GUARD_SIGNATURE_INVALID）。
 */
export function createProfileGuardRules(opts: ProfileGuardOptions): readonly ProfileGuardRule[] {
  const rules: ProfileGuardRule[] = []
  if (!opts.allowMods) {
    rules.push({
      id: 'guard.profile.mods-disabled',
      order: 35,
      evaluate(ctx) {
        if (ctx.input.builtinPack) return
        const kind = ctx.input.manifest.kind
        if (kind === 'mod' || kind === 'plugin' || ctx.input.content.hasCode) {
          return 'GUARD_POLICY_CLOSED'
        }
      },
    })
  }
  if (!opts.allowSkins) {
    rules.push({
      id: 'guard.profile.skins-disabled',
      order: 36,
      evaluate(ctx) {
        if (ctx.input.builtinPack) return
        const touchesSkinOrScreen = (ctx.input.dataWrites ?? []).some(
          (w) => w.registry === 'ui:skins' || w.registry === 'ui:screen-defaults',
        )
        const registersScreen = (ctx.input.manifest.registers ?? []).some((r) => r.slot === 'ui:screen@1')
        if (
          touchesSkinOrScreen
          || registersScreen
          || ctx.writeTargets.includes('ui:skins')
          || ctx.writeTargets.includes('ui:screen-defaults')
          || ctx.writeTargets.includes('ui:screen@1')
        ) {
          return 'GUARD_POLICY_CLOSED'
        }
      },
    })
  }
  if (!opts.allowLegacyEd25519) {
    rules.push({
      id: 'guard.profile.forbid-legacy-ed25519',
      order: 75,
      evaluate(ctx) {
        const sig = ctx.input.signature
        if (sig.state === 'valid' && sig.algorithm === 'ed25519') {
          return 'GUARD_SIGNATURE_INVALID'
        }
      },
    })
  }
  return Object.freeze(rules)
}
