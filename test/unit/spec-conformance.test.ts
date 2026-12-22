// 对照已锁定的只读 weftale-spec 契约快照（8 套 Schema 与 87 条黄金正反例向量）运行一致性验收。
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateJsonSchema, type JsonSchemaNode } from '../../build/json-schema-lite'
import { validateDistributionProfile } from '../../build/distribution-profile'
import { verifySpecSnapshot } from '../../tools/sync-spec.mjs'
import { computeManifestHash, isRpmShape, type Rpm } from '../../src/shared/rpm'
import { evaluateDistributionProfile } from '../../spec/weftale-spec/tools/evaluators/distribution-profile.mjs'
import { classifyUnit } from '../../spec/weftale-spec/tools/evaluators/unit-classification.mjs'
import { evaluateTelemetryEvent } from '../../spec/weftale-spec/tools/evaluators/telemetry-event.mjs'
import { evaluateRpm } from '../../spec/weftale-spec/tools/evaluators/rpm.mjs'
import { evaluateScriptIr } from '../../spec/weftale-spec/tools/evaluators/script-ir.mjs'
import { evaluateGuardAdmission } from '../../spec/weftale-spec/tools/evaluators/guard-admission.mjs'
import { evaluateAssetVariants } from '../../spec/weftale-spec/tools/evaluators/asset-variants.mjs'
import { evaluateOrphanProvenance } from '../../spec/weftale-spec/tools/evaluators/orphan-provenance.mjs'

const ROOT = resolve(import.meta.dirname, '../..')
const SPEC_DIR = resolve(ROOT, 'spec/weftale-spec')

interface SpecSuite {
  name: string
  schemaFile: string
  conformanceDir: string
  schemaInvalidErrorCode: string
  evaluate: (input: unknown) => { ok: boolean; errors: string[] }
}

const SUITES: readonly SpecSuite[] = [
  {
    name: 'distribution-profile',
    schemaFile: 'schemas/distribution-profile.schema.json',
    conformanceDir: 'conformance/distribution-profile',
    schemaInvalidErrorCode: 'DIST_PROFILE_SCHEMA_INVALID',
    evaluate: evaluateDistributionProfile,
  },
  {
    name: 'unit-classification',
    schemaFile: 'schemas/unit-classification.schema.json',
    conformanceDir: 'conformance/unit-classification',
    schemaInvalidErrorCode: 'GUARD_CLASSIFICATION_MISMATCH',
    evaluate: classifyUnit,
  },
  {
    name: 'telemetry-event',
    schemaFile: 'schemas/telemetry-event.schema.json',
    conformanceDir: 'conformance/telemetry',
    schemaInvalidErrorCode: 'TELEMETRY_SCHEMA_INVALID',
    evaluate: evaluateTelemetryEvent,
  },
  {
    name: 'rpm',
    schemaFile: 'schemas/rpm.schema.json',
    conformanceDir: 'conformance/rpm',
    schemaInvalidErrorCode: 'RPM_SCHEMA_INVALID',
    evaluate: evaluateRpm,
  },
  {
    name: 'script-ir',
    schemaFile: 'schemas/script-ir.schema.json',
    conformanceDir: 'conformance/script-ir',
    schemaInvalidErrorCode: 'IR_SCHEMA_INVALID',
    evaluate: evaluateScriptIr,
  },
  {
    name: 'guard-admission',
    schemaFile: 'schemas/guard-admission.schema.json',
    conformanceDir: 'conformance/guard-admission',
    schemaInvalidErrorCode: 'GUARD_SCHEMA_INVALID',
    evaluate: evaluateGuardAdmission,
  },
  {
    name: 'asset-variants',
    schemaFile: 'schemas/asset-variants.schema.json',
    conformanceDir: 'conformance/asset-variants',
    schemaInvalidErrorCode: 'ASSET_VARIANTS_SCHEMA_INVALID',
    evaluate: evaluateAssetVariants,
  },
  {
    name: 'orphan-provenance',
    schemaFile: 'schemas/orphan-provenance.schema.json',
    conformanceDir: 'conformance/orphan-provenance',
    schemaInvalidErrorCode: 'ORPHAN_SCHEMA_INVALID',
    evaluate: evaluateOrphanProvenance,
  },
]

function loadVectors(dir: string) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({
      file: f,
      data: JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as { input: unknown; expectedErrorCode?: string },
    }))
}

describe('weftale-spec 只读契约与黄金向量一致性', () => {
  it('spec/weftale-spec.lock.json 哈希锁定完好且无未登记文件', () => {
    const info = verifySpecSnapshot()
    expect(info.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(info.fileCount).toBeGreaterThanOrEqual(104)
  })

  for (const suite of SUITES) {
    it(`${suite.name}: Schema 校验器与参考判定器 100% 匹配全部正反例黄金向量与错误码`, () => {
      const schema = JSON.parse(readFileSync(resolve(SPEC_DIR, suite.schemaFile), 'utf8')) as JsonSchemaNode & {
        'x-error-codes'?: Array<{ code: string }>
      }
      const validCases = loadVectors(resolve(SPEC_DIR, suite.conformanceDir, 'valid'))
      const invalidCases = loadVectors(resolve(SPEC_DIR, suite.conformanceDir, 'invalid'))
      expect(validCases.length).toBeGreaterThan(0)
      expect(invalidCases.length).toBeGreaterThan(0)

      for (const { file, data } of validCases) {
        const schemaRes = validateJsonSchema(schema, data.input)
        expect(schemaRes.ok, `${suite.name}/valid/${file}: ${schemaRes.errors.join('; ')}`).toBe(true)
        const evalRes = suite.evaluate(data.input)
        expect(evalRes.ok, `${suite.name}/valid/${file}: ${evalRes.errors.join('; ')}`).toBe(true)
      }

      const coveredCodes = new Set<string>()
      for (const { file, data } of invalidCases) {
        expect(data.expectedErrorCode, `${suite.name}/invalid/${file} 缺少 expectedErrorCode`).toBeTruthy()
        const schemaRes = validateJsonSchema(schema, data.input)
        const evalRes = suite.evaluate(data.input)
        const emitted = new Set(evalRes.errors)
        if (!schemaRes.ok) emitted.add(suite.schemaInvalidErrorCode)
        expect(schemaRes.ok && evalRes.ok, `${suite.name}/invalid/${file} 本应被拒绝却通过`).toBe(false)
        expect(emitted.has(data.expectedErrorCode!), `${suite.name}/invalid/${file} 期望 ${data.expectedErrorCode}，实得 ${JSON.stringify([...emitted])}`).toBe(true)
        coveredCodes.add(data.expectedErrorCode!)
      }

      for (const item of schema['x-error-codes'] ?? []) {
        expect(coveredCodes.has(item.code), `${suite.name}: 标准错误码 ${item.code} 未被反例向量覆盖`).toBe(true)
      }
    })
  }

  it('build/distribution-profile.ts 对 distribution-profile 全部正反例校验一致', () => {
    const validCases = loadVectors(resolve(SPEC_DIR, 'conformance/distribution-profile/valid'))
    const invalidCases = loadVectors(resolve(SPEC_DIR, 'conformance/distribution-profile/invalid'))
    for (const { file, data } of validCases) {
      const res = validateDistributionProfile(data.input)
      expect(res.ok, `valid/${file}: ${res.errors.join(',')}`).toBe(true)
    }
    for (const { file, data } of invalidCases) {
      const res = validateDistributionProfile(data.input)
      expect(res.ok, `invalid/${file}`).toBe(false)
      expect(res.errors, `invalid/${file}`).toContain(data.expectedErrorCode)
    }
  })

  it('src/shared/rpm.ts 对 rpm 规范正例及 manifestHash 篡改反例结果一致', async () => {
    const validCases = loadVectors(resolve(SPEC_DIR, 'conformance/rpm/valid'))
    for (const { file, data } of validCases) {
      expect(isRpmShape(data.input), `valid/${file} isRpmShape`).toBe(true)
      const rpm = data.input as Rpm
      expect(await computeManifestHash(rpm), `valid/${file} manifestHash`).toBe(rpm.manifestHash)
    }
    const invalidDir = resolve(SPEC_DIR, 'conformance/rpm/invalid')
    const hashMismatch = JSON.parse(readFileSync(resolve(invalidDir, 'manifest-hash-mismatch.json'), 'utf8')) as { input: Rpm }
    expect(isRpmShape(hashMismatch.input)).toBe(true)
    expect(await computeManifestHash(hashMismatch.input)).not.toBe(hashMismatch.input.manifestHash)
  })

  it('H-16: json-schema-lite 拒绝原型链 $ref 逃逸，distribution-profile 校验器对畸形输入零崩溃', () => {
    const schemaWithDefs: JsonSchemaNode = {
      $defs: { valid: { type: 'string' } },
      $ref: '#/$defs/toString',
    }
    const protoRefRes = validateJsonSchema(schemaWithDefs, 'hello')
    expect(protoRefRes.ok).toBe(false)
    expect(protoRefRes.errors.join(' ')).toContain('无法解析 Schema 引用')

    const ctorRefRes = validateJsonSchema({ $defs: {}, $ref: '#/$defs/constructor' }, {})
    expect(ctorRefRes.ok).toBe(false)

    for (const malformed of [null, undefined, 42, 'bad', [], {}, { capabilities: null, officialPlugins: null }]) {
      const res = validateDistributionProfile(malformed)
      expect(res.ok).toBe(false)
      expect(res.errors.length).toBeGreaterThan(0)
    }
  })
})
