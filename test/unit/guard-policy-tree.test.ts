// Guard 策略树、规则管线、契约校验与细粒度 RPM/清单单元测试。
import { describe, expect, it } from 'vitest'
import { finishRpm, rpmBody } from '../../build/rpm-plugin'
import { defineContract, validateContractDecl } from '../../src/shared/contract-decl'
import { computeManifestHash, isRpmShape, type Rpm } from '../../src/shared/rpm'
import type { TaggedHash } from '../../src/shared/hash'
import {
  buildPermissionSubject,
  compileUnitGrant,
  createGuardPipeline,
  evaluateGuard,
  evaluatePermissionTree,
  formatActionNode,
  matchPermissionNode,
  type GuardRule,
  type UnitInput,
} from '../../src/core/kernel/guard/judge'
import { parseManifest, type UnitManifest } from '../../src/core/kernel/manifest'

const H = (ch: string): TaggedHash => `sha256:${ch.repeat(64)}` as TaggedHash
const FP_A = H('a')
const FP_PUB = H('p')

function makeRpm(extra: Partial<Rpm> = {}): Rpm {
  return {
    buildId: '2026.11.17-test',
    buildChannel: 'release',
    rootPlugins: [
      { id: 'kernel', contract: 'kernel@1', entryHash: H('1') },
      { id: 'text', contract: 'text@1', entryHash: H('2') },
      { id: 'save', contract: 'save@1', entryHash: H('3') },
      { id: 'custom', contract: 'custom@1', entryHash: H('4') },
    ],
    services: [
      {
        owner: 'save',
        id: 'save:slots',
        policy: 'trusted',
        writePolicies: { intercept: 'trusted', 'isolate-provide': 'closed' },
        invokePolicy: 'public',
        methods: [
          { name: 'list', mode: 'read', policy: 'public', async: true },
          { name: 'save', mode: 'write', policy: 'ask-on-use', async: true },
          { name: 'remove', mode: 'admin', policy: 'trusted', async: true },
          { name: 'dangerousSync', mode: 'admin', policy: 'closed' },
        ],
      },
      {
        owner: 'custom',
        id: 'custom:codec-svc',
        policy: 'public',
      },
    ],
    slots: [
      {
        owner: 'text',
        id: 'text:resolve-style',
        policy: 'public',
        kind: 'mechanism',
        phasePolicies: { before: 'public', after: 'public', replace: 'trusted' },
      },
      {
        owner: 'custom',
        id: 'custom:resolve-locked',
        policy: 'public',
        kind: 'mechanism',
        phasePolicies: { before: 'public', after: 'trusted', replace: 'closed' },
      },
      {
        owner: 'custom',
        id: 'custom:decoder@1',
        policy: 'public',
        kind: 'registry',
        decodePath: true,
      },
      {
        owner: 'custom',
        id: 'custom:worker@1',
        policy: 'public',
        kind: 'registry',
        isolatedOnly: true,
        exclusiveUnit: true,
        selectPolicy: 'never',
      },
    ],
    registries: [
      {
        owner: 'custom',
        id: 'custom:items',
        policy: 'public',
        overridePolicy: 'closed',
        protectedNamespaces: ['core', 'sui', 'reserved'],
      },
    ],
    builtinPacks: [],
    manifestHash: H('f'),
    ...extra,
  }
}

function makeManifest(over: Partial<UnitManifest> = {}): UnitManifest {
  const kind = over.kind ?? 'plugin'
  return {
    format: 1,
    id: 'demo.unit',
    version: '1.0.0',
    name: 'Demo Unit',
    publisher: 'Tester',
    kind,
    ...(kind === 'datapack' || kind === 'resourcepack'
      ? { ir: '^1', files: { 'data/a.json': H('1') } }
      : { entry: 'code/index.js', files: { 'code/index.js': H('1') }, budget: { archiveBytes: 1024, fileBytes: 512, fileCount: 4, ratio: 5 }, persistence: 'none' }),
    targets: ['text@1', 'save@1', 'custom@1'],
    caps: [],
    registers: [],
    writes: { hooks: [], intercepts: [], isolateProvides: [] },
    ...over,
  }
}

function makeInput(over: Partial<UnitInput> = {}): UnitInput {
  return {
    target: 'unit',
    rpm: makeRpm(),
    channel: 'release',
    manifest: makeManifest(),
    content: { hasCode: true, hasData: false, hasAssets: false, hasSecureUiAssets: false, totalBytes: 128, fileCount: 1, largestFile: 128, largestRatio: 1 },
    signature: { state: 'valid', fingerprint: FP_PUB },
    archiveHash: H('9'),
    isolated: false,
    runtime: { hostCaps: [], takenImplNames: new Map(), takenReplace: new Set(), takenFlagNamespaces: new Set() },
    signingList: { publishers: [], revoked: [], expired: false },
    trust: { publishers: [{ name: 'Tester', fingerprint: FP_PUB, recordedAt: 1 }] },
    ...over,
  }
}

describe('策略节点树与契约细粒度约束', () => {
  it('节点通配符匹配遵循最高精确度优先，同精确度遵循 deny > escalate > allow', () => {
    const req = { kind: 'service.invoke.write' as const, target: 'save:slots', method: 'save', async: true }
    const node = formatActionNode(req)
    expect(node).toBe('service.invoke.write:save:slots#save')

    expect(matchPermissionNode('service.invoke.write:save:slots#save', node))
      .toBeGreaterThan(matchPermissionNode('service.invoke.write:save:slots#*', node))
    expect(matchPermissionNode('service.invoke.write:save:slots#*', node))
      .toBeGreaterThan(matchPermissionNode('service.invoke.*:save:slots#*', node))
    expect(matchPermissionNode('service.invoke.*:save:slots#*', node))
      .toBeGreaterThan(matchPermissionNode('*', node))

    const subject = buildPermissionSubject(makeManifest(), 'valid', false, true, false)
    const tree = [
      { node: '*', effect: 'deny' as const },
      { node: 'service.invoke.*:save:slots#*', effect: 'allow' as const },
      { node: 'service.invoke.write:save:slots#save', effect: 'escalate' as const, condition: { asyncOnly: true } },
    ]
    expect(evaluatePermissionTree(tree, subject, req).effect).toBe('escalate')

    // 同精确度下 deny 胜过 allow
    const tieTree = [
      { node: 'service.invoke.write:save:slots#save', effect: 'allow' as const },
      { node: 'service.invoke.write:save:slots#save', effect: 'deny' as const },
    ]
    expect(evaluatePermissionTree(tieTree, subject, req).effect).toBe('deny')
  })

  it('契约校验强制：非 async 方法禁止 ask-on-use，服务级 invokePolicy 禁止 ask-on-use', () => {
    const syncAsk = defineContract({
      id: 'demo',
      contract: 'demo@1',
      services: [
        { name: 'demo:svc', policy: 'public', methods: [{ name: 'syncOp', mode: 'write', policy: 'ask-on-use' }] },
      ],
      mechanismSlots: [],
      notifySlots: [],
      implSlots: [],
    })
    expect(validateContractDecl(syncAsk).some((e) => e.includes('async: true'))).toBe(true)

    const svcLevelAsk = defineContract({
      id: 'demo',
      contract: 'demo@1',
      services: [
        { name: 'demo:svc', policy: 'public', invokePolicy: 'ask-on-use' },
      ],
      mechanismSlots: [],
      notifySlots: [],
      implSlots: [],
    })
    expect(validateContractDecl(svcLevelAsk).some((e) => e.includes('invokePolicy'))).toBe(true)

    const valid = defineContract({
      id: 'demo',
      contract: 'demo@1',
      services: [
        {
          name: 'demo:svc',
          policy: 'public',
          writePolicies: { intercept: 'trusted', 'isolate-provide': 'closed' },
          invokePolicy: 'public',
          methods: [
            { name: 'readInfo', mode: 'read', policy: 'public' },
            { name: 'mutate', mode: 'write', policy: 'ask-on-use', async: true },
          ],
        },
      ],
      mechanismSlots: [
        { name: 'demo:resolve-x', policy: 'public', phasePolicies: { before: 'public', replace: 'trusted' }, decodePath: true },
      ],
      notifySlots: [],
      implSlots: [
        { name: 'demo:codec@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant', isolatedOnly: true, exclusiveUnit: true, selectPolicy: 'never' },
      ],
      registries: [
        { name: 'demo:entries', policy: 'public', overridePolicy: 'closed', protectedNamespaces: ['core'] },
      ],
    })
    expect(validateContractDecl(valid)).toEqual([])
  })

  it('RPM 序列化与 isRpmShape 严格接纳扩展字段并拒绝未知字段或非 async ask-on-use', async () => {
    const decl = defineContract({
      id: 'save',
      contract: 'save@1',
      services: [
        {
          name: 'save:slots',
          policy: 'trusted',
          writePolicies: { intercept: 'trusted', 'isolate-provide': 'closed' },
          invokePolicy: 'public',
          methods: [{ name: 'save', mode: 'write', policy: 'ask-on-use', async: true }],
        },
      ],
      mechanismSlots: [{ name: 'save:resolve-x', policy: 'public', phasePolicies: { before: 'public', replace: 'trusted' } }],
      notifySlots: [],
      implSlots: [],
      registries: [{ name: 'save:items', policy: 'public', overridePolicy: 'closed', protectedNamespaces: ['core'] }],
    })
    const rpm = finishRpm(rpmBody([decl], 'debug', '2026.11.17-test', { save: H('1') }))
    expect(isRpmShape(rpm)).toBe(true)
    expect(await computeManifestHash(rpm)).toBe(rpm.manifestHash)

    const badUnknown = structuredClone(rpm) as unknown as { services: Array<Record<string, unknown>> }
    badUnknown.services[0]!.unexpected = true
    expect(isRpmShape(badUnknown)).toBe(false)

    const badSyncAsk = structuredClone(rpm) as unknown as { services: Array<{ methods?: Array<{ async?: boolean }> }> }
    delete badSyncAsk.services[0]!.methods![0]!.async
    expect(isRpmShape(badSyncAsk)).toBe(false)
  })

  it('机制插槽按阶段细分策略：text:resolve-style 的 @before 免同意，@replace 才触发 trusted 同意与替换独占', () => {
    const modBefore = makeManifest({ kind: 'mod', writes: { hooks: [{ slot: 'text:resolve-style', phase: 'before' }], intercepts: [], isolateProvides: [] } })
    const resBefore = evaluateGuard(makeInput({ manifest: modBefore }))
    expect(resBefore.verdict.decision).toBe('allow')
    expect(resBefore.grant?.trustedTargets).toEqual([])
    expect(resBefore.grant?.targetActions['text:resolve-style']).toEqual(['mechanism.hook.before'])

    const modReplace = makeManifest({ kind: 'mod', writes: { hooks: [{ slot: 'text:resolve-style', phase: 'replace' }], intercepts: [], isolateProvides: [] } })
    const resReplace = evaluateGuard(makeInput({ manifest: modReplace }))
    expect(resReplace.verdict.decision).toBe('pending')
    if (resReplace.verdict.decision === 'pending') {
      expect(resReplace.verdict.codes).toContain('GUARD_CONSENT_REQUIRED')
      expect(resReplace.verdict.request.consent?.trustedTargets).toEqual(['text:resolve-style'])
    }
    expect(resReplace.consentActions?.map((a) => a.node)).toEqual(['mechanism.replace:text:resolve-style'])

    // phasePolicies.replace === 'closed' 时直接拒绝 @replace
    const modLockedReplace = makeManifest({ kind: 'mod', writes: { hooks: [{ slot: 'custom:resolve-locked', phase: 'replace' }], intercepts: [], isolateProvides: [] } })
    expect(evaluateGuard(makeInput({ manifest: modLockedReplace })).verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })
  })

  it('服务 writePolicies 细分 intercept 与 isolate-provide；writes.invokes 预声明受控方法', () => {
    const interceptMod = makeManifest({ kind: 'mod', writes: { hooks: [], intercepts: ['save:slots'], isolateProvides: [] } })
    const interceptRes = evaluateGuard(makeInput({ manifest: interceptMod }))
    expect(interceptRes.verdict.decision).toBe('pending')
    if (interceptRes.verdict.decision === 'pending') {
      expect(interceptRes.verdict.request.consent?.trustedTargets).toEqual(['save:slots'])
    }

    const isolateMod = makeManifest({ kind: 'mod', writes: { hooks: [], intercepts: [], isolateProvides: ['save:slots'] } })
    expect(evaluateGuard(makeInput({ manifest: isolateMod })).verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    // pack.json 解析 writes.invokes，并由 guard 对 trusted 方法索取 Phase A 同意后写入 grant
    const parsed = parseManifest({
      format: 1,
      id: 'demo.admin-caller',
      version: '1.0.0',
      name: 'Admin Caller',
      publisher: 'Tester',
      kind: 'plugin',
      persistence: 'none',
      targets: ['save@1'],
      files: { 'code/index.js': H('1') },
      entry: 'code/index.js',
      caps: [],
      budget: { archiveBytes: 1024, fileBytes: 512, fileCount: 4, ratio: 5 },
      registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: ['save:slots#remove'] },
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok || parsed.manifest.kind !== 'plugin') throw new Error('expected valid manifest')

    const pendingRemove = evaluateGuard(makeInput({ manifest: parsed.manifest }))
    expect(pendingRemove.verdict.decision).toBe('pending')
    expect(pendingRemove.consentActions?.map((a) => a.node)).toEqual(['service.invoke.admin:save:slots#remove'])

    const approvedRemove = evaluateGuard(makeInput({
      manifest: parsed.manifest,
      trust: {
        publishers: [{ name: 'Tester', fingerprint: FP_PUB, recordedAt: 1 }],
        consent: { archiveHash: H('9'), caps: [], trustedTargets: ['save:slots'], at: 10 },
      },
    }))
    expect(approvedRemove.verdict.decision).toBe('allow')
    expect(approvedRemove.grant?.approvedActions).toContain('service.invoke.admin:save:slots#remove')
  })

  it('RPM 驱动 decodePath / isolatedOnly / exclusiveUnit / protectedNamespaces / overridePolicy 与自定义 GuardRule 拓展', () => {
    const dp = makeManifest({ kind: 'datapack', ir: '^1', targets: ['custom@1'] })
    const dataWriteDecode = makeManifest({
      kind: 'datapack',
      ir: '^1',
      targets: ['custom@1'],
      registers: [{ slot: 'custom:decoder@1', name: 'x' }],
    })
    expect(evaluateGuard(makeInput({
      manifest: dataWriteDecode,
      content: { hasCode: false, hasData: true, hasAssets: false, hasSecureUiAssets: false, totalBytes: 10, fileCount: 1, largestFile: 10 },
    })).verdict).toEqual({ decision: 'reject', code: 'GUARD_DECODE_PATH_FORBIDDEN' })

    const protectedNsInput = makeInput({
      manifest: dp,
      signature: { state: 'unsigned' },
      trust: { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } },
      content: { hasCode: false, hasData: true, hasAssets: false, hasSecureUiAssets: false, totalBytes: 10, fileCount: 1, largestFile: 10 },
      dataWrites: [{ registry: 'custom:items', id: 'reserved:sword', reservedNs: false, namespace: 'reserved' }],
    })
    expect(evaluateGuard(protectedNsInput).verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    const overrideExistingInput = makeInput({
      manifest: dp,
      signature: { state: 'unsigned' },
      trust: { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } },
      content: { hasCode: false, hasData: true, hasAssets: false, hasSecureUiAssets: false, totalBytes: 10, fileCount: 1, largestFile: 10 },
      runtime: {
        hostCaps: [],
        takenImplNames: new Map(),
        takenReplace: new Set(),
        takenFlagNamespaces: new Set(),
        registryPolicies: new Map([['custom:items#demo:existing', 'public']]),
      },
      dataWrites: [{ registry: 'custom:items', id: 'demo:existing', reservedNs: false, namespace: 'demo' }],
    })
    expect(evaluateGuard(overrideExistingInput).verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })

    const customWorkerNonIsolated = makeManifest({
      id: 'demo.worker-plugin',
      kind: 'plugin',
      registers: [{ slot: 'custom:worker@1', name: 'w' }],
    })
    expect(evaluateGuard(makeInput({ manifest: customWorkerNonIsolated, isolated: false })).verdict)
      .toEqual({ decision: 'reject', code: 'GUARD_ISOLATION_REQUIRED' })
    expect(evaluateGuard(makeInput({ manifest: customWorkerNonIsolated, isolated: true })).verdict.decision)
      .toBe('allow')

    // 可拓展 GuardRule 管线
    const blockSpecificPublisher: GuardRule = {
      id: 'custom.block-blocked-unit',
      order: 95,
      evaluate: (ctx) => {
        if (ctx.input.manifest.id === 'demo.blocked-by-rule') return 'GUARD_POLICY_CLOSED'
      },
    }
    const pipeline = createGuardPipeline([blockSpecificPublisher])
    const res = evaluateGuard(makeInput({ manifest: makeManifest({ id: 'demo.blocked-by-rule' }) }), { pipeline })
    expect(res.verdict).toEqual({ decision: 'reject', code: 'GUARD_POLICY_CLOSED' })
    const allowed = evaluateGuard(makeInput({ manifest: makeManifest({ id: 'demo.other' }) }), { pipeline })
    expect(allowed.verdict.decision).toBe('allow')
  })

  it('compileUnitGrant 在官方与已同意动作上编译服务方法表并封禁未授权受控方法', () => {
    const manifest = makeManifest()
    const subject = buildPermissionSubject(manifest, 'valid', false, true, false)
    const grant = compileUnitGrant(subject, manifest, makeRpm(), {
      approvedActions: ['service.invoke.write:save:slots#save'],
    })
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.read', target: 'save:slots', method: 'list', async: true }).effect).toBe('allow')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.write', target: 'save:slots', method: 'save', async: true }).effect).toBe('allow')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.admin', target: 'save:slots', method: 'remove', async: true }).effect).toBe('deny')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.admin', target: 'save:slots', method: 'dangerousSync' }).effect).toBe('deny')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'impl.select', target: 'custom:worker@1' }).effect).toBe('deny')
  })

  it('H-1：未显式声明 invokePolicy/methods 的 closed 服务在 compileUnitGrant 中默认按 * 全方法封堵', () => {
    const manifest = makeManifest()
    const subject = buildPermissionSubject(manifest, 'valid', false, true, false)
    const baseRpm = makeRpm()
    const rpmWithClosedOnly: Rpm = {
      ...baseRpm,
      services: [
        ...baseRpm.services,
        { owner: 'custom', id: 'custom:closed-only', policy: 'closed' },
      ],
    }
    const grant = compileUnitGrant(subject, manifest, rpmWithClosedOnly)
    expect(grant.serviceMethods['custom:closed-only']?.['*']).toEqual({ policy: 'closed', mode: 'admin' })
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.read', target: 'custom:closed-only', method: 'reveal' }).effect).toBe('deny')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.write', target: 'custom:closed-only', method: 'apply' }).effect).toBe('deny')
    expect(evaluatePermissionTree(grant.tree, subject, { kind: 'service.invoke.admin', target: 'custom:closed-only', method: 'restore' }).effect).toBe('deny')
  })

  it('H-13：datapack 声明 writes.invokes 触发 GUARD_CLASSIFICATION_MISMATCH，plugin 合法 invokes 放行', () => {
    const dpWithInvokes = makeManifest({
      kind: 'datapack',
      ir: '^1',
      targets: ['save@1'],
      writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: ['save:slots#list'] },
    })
    expect(evaluateGuard(makeInput({
      manifest: dpWithInvokes,
      content: { hasCode: false, hasData: true, hasAssets: false, hasSecureUiAssets: false, totalBytes: 10, fileCount: 1, largestFile: 10 },
    })).verdict).toEqual({ decision: 'reject', code: 'GUARD_CLASSIFICATION_MISMATCH' })
  })
})
