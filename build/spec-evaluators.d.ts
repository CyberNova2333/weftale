// SPDX-License-Identifier: AGPL-3.0-only
// 为 TypeScript 构建与单元测试提供只读规范快照与判定器（Apache-2.0）的模块类型声明。
declare module '*tools/sync-spec.mjs' {
  export function syncFrom(srcRootRaw: string): { commit: string; fileCount: number }
  export function verifySpecSnapshot(): { commit: string; fileCount: number }
}

declare module '*spec/weftale-spec/tools/evaluators/distribution-profile.mjs' {
  export interface DistributionProfileEvalResult {
    ok: boolean
    errors: string[]
    activeModules: string[]
    prunedModules: string[]
  }
  export function evaluateDistributionProfile(profile: unknown): DistributionProfileEvalResult
}

declare module '*spec/weftale-spec/tools/evaluators/unit-classification.mjs' {
  export function classifyUnit(input: unknown): { ok: boolean; kind?: string; errors: string[] }
}

declare module '*spec/weftale-spec/tools/evaluators/telemetry-event.mjs' {
  export function evaluateTelemetryEvent(input: unknown): { ok: boolean; errors: string[] }
}

declare module '*spec/weftale-spec/tools/evaluators/rpm.mjs' {
  export function evaluateRpm(input: unknown): { ok: boolean; errors: string[]; computedHash?: string }
}

declare module '*spec/weftale-spec/tools/evaluators/script-ir.mjs' {
  export function evaluateScriptIr(input: unknown): { ok: boolean; errors: string[] }
}

declare module '*spec/weftale-spec/tools/evaluators/guard-admission.mjs' {
  export function evaluateGuardAdmission(input: unknown): { ok: boolean; decision?: string; errors: string[] }
}

declare module '*spec/weftale-spec/tools/evaluators/asset-variants.mjs' {
  export function evaluateAssetVariants(input: unknown): { ok: boolean; errors: string[] }
}

declare module '*spec/weftale-spec/tools/evaluators/orphan-provenance.mjs' {
  export function evaluateOrphanProvenance(input: unknown): { ok: boolean; errors: string[] }
}
