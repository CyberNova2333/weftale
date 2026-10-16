// guard 判定：§15.8 拒绝用例矩阵中 guard 层的各条，加上 TOFU、同意、预算、分类等流程。两端各跑一遍。
import { describe, expect, it } from 'vitest'
import { judge, type CapDescriptor, type UnitInput } from '../../src/core/kernel/guard/judge'
import type { UnitManifest } from '../../src/core/kernel/manifest'
import type { Rpm } from '../../src/shared/rpm'
import type { TaggedHash } from '../../src/shared/hash'

const H = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}` as TaggedHash
const FP_A = H('a'), FP_B = H('b'), FP_OFFICIAL = H('c')

/** 夹具 RPM：含带机制插槽的样例根插件（doc-v1.3.0：Phase 0 的 Mod 以夹具演示）与未来阶段的实现位。 */
const rpm: Rpm = {
  buildId: '2026.10.15-test',
  buildChannel: 'release',
  rootPlugins: [
    { id: 'kernel', contract: 'kernel@1', entryHash: H('1') },
    { id: 'sample', contract: 'sample@2', entryHash: H('2') },
    { id: 'translate', contract: 'translate@1', entryHash: H('3') },
    { id: 'asset', contract: 'asset@1', entryHash: H('4') },
  ],
  services: [
    { owner: 'kernel', id: 'kernel:loader', policy: 'closed' },
    { owner: 'sample', id: 'sample:engine', policy: 'public' },
    { owner: 'sample', id: 'sample:secret', policy: 'trusted' },
  ],
  slots: [
    { owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' },
    { owner: 'sample', id: 'sample:renderer@1', policy: 'public', kind: 'registry' },
    { owner: 'sample', id: 'sample:locked@1', policy: 'closed', kind: 'registry' },
    { owner: 'sample', id: 'sample:resolve-value', policy: 'public', kind: 'mechanism' },
    { owner: 'sample', id: 'sample:resolve-rule', policy: 'trusted', kind: 'mechanism' },
    { owner: 'translate', id: 'translate:codec@1', policy: 'public', kind: 'registry' },
    { owner: 'asset', id: 'asset:decoder@1', policy: 'public', kind: 'registry' },
  ],
  registries: [{ owner: 'sample', id: 'sample:entries', policy: 'public' }],
  builtinPacks: [],
  manifestHash: H('f'),
}

const hostCaps: CapDescriptor[] = [
  { name: 'caps:net-fetch', sensitivity: 'T2', available: true },
  { name: 'caps:raw-bytes', sensitivity: 'T3', available: true },
]

function manifest(over: Partial<UnitManifest>): UnitManifest {
  return {
    format: 1, id: 'test.unit', version: '1.0.0', name: '测试单元', publisher: 'Tester',
    kind: 'plugin', files: {}, entry: 'code/index.js', targets: [], caps: [], budget: {}, persistence: 'none',
    registers: [], writes: { hooks: [], intercepts: [], isolateProvides: [] },
    ...over,
  }
}

function input(over: Partial<UnitInput> & { manifest?: UnitManifest } = {}): UnitInput {
  const m = over.manifest ?? manifest({})
  const isData = m.kind === 'datapack' || m.kind === 'resourcepack'
  return {
    target: 'unit', rpm, channel: 'release', manifest: m,
    content: { hasCode: !isData, hasData: m.kind === 'datapack', hasAssets: m.kind === 'resourcepack', hasSecureUiAssets: false, totalBytes: 10, fileCount: 1, largestFile: 10 },
    signature: { state: 'valid', fingerprint: FP_A },
    archiveHash: H('9'),
    isolated: false,
    runtime: { hostCaps, takenImplNames: new Map(), takenReplace: new Set() },
    signingList: { publishers: [{ name: 'Official', fingerprint: FP_OFFICIAL }], revoked: [], expired: false },
    trust: { publishers: [{ name: 'Tester', fingerprint: FP_A, recordedAt: 1 }] },
    ...over,
  }
}

const code = (v: ReturnType<typeof judge>) => (v.decision === 'reject' ? v.code : v.decision === 'pending' ? v.codes.join('+') : 'allow')

describe('§15.8 拒绝用例矩阵（guard 层）', () => {
  it('某 rootPlugin 哈希不符 → 拒绝启动', () => {
    expect(code(judge({ target: 'root', rpm, id: 'sample', contract: 'sample@2', actualEntryHash: H('2') }))).toBe('allow')
    expect(code(judge({ target: 'root', rpm, id: 'sample', contract: 'sample@2', actualEntryHash: H('e') }))).toBe('GUARD_ROOT_ENTRY_MISMATCH')
    expect(code(judge({ target: 'root', rpm, id: 'nope', contract: 'nope@1', actualEntryHash: H('2') }))).toBe('GUARD_INDETERMINATE')
  })
  it('注册到 slots 未声明的实现位 → 拒绝 + 原因码', () => {
    const m = manifest({ registers: [{ slot: 'sample:unknown@1', name: 'x' }] })
    expect(code(judge(input({ manifest: m })))).toBe('GUARD_SLOT_UNDECLARED')
  })
  it('Mod 的 targets 与 rootPlugins 不匹配 → 拒绝装载', () => {
    const hooks = [{ slot: 'sample:resolve-value', phase: 'before' as const }]
    expect(code(judge(input({ manifest: manifest({ kind: 'mod', targets: ['sample@2'], writes: { hooks, intercepts: [], isolateProvides: [] } }) })))).toBe('allow')
    expect(code(judge(input({ manifest: manifest({ kind: 'mod', targets: ['sample@1'], writes: { hooks, intercepts: [], isolateProvides: [] } }) })))).toBe('allow') // N-1 窗口
    expect(code(judge(input({ manifest: manifest({ kind: 'mod', targets: ['sample@3'], writes: { hooks, intercepts: [], isolateProvides: [] } }) })))).toBe('GUARD_CONTRACT_INCOMPATIBLE')
    expect(code(judge(input({ manifest: manifest({ kind: 'mod', targets: [], writes: { hooks, intercepts: [], isolateProvides: [] } }) })))).toBe('GUARD_CONTRACT_INCOMPATIBLE')
  })
  it('写入 closed 目标 → 拒绝', () => {
    expect(code(judge(input({ manifest: manifest({ registers: [{ slot: 'sample:locked@1', name: 'x' }] }) })))).toBe('GUARD_POLICY_CLOSED')
    const m = manifest({ kind: 'mod', targets: ['kernel@1'], writes: { hooks: [], intercepts: ['kernel:loader'], isolateProvides: [] } })
    expect(code(judge(input({ manifest: m })))).toBe('GUARD_POLICY_CLOSED')
  })
  it('缺 capability 时请求敏感能力 → 拒绝', () => {
    expect(code(judge(input({ manifest: manifest({ caps: [{ name: 'caps:fs-read', optional: false }] }) })))).toBe('GUARD_CAP_UNAVAILABLE')
  })
  it('翻译器未在隔离 realm 中运行 → 拒绝装载', () => {
    const m = manifest({ targets: ['translate@1'], registers: [{ slot: 'translate:codec@1', name: 'x' }] })
    expect(code(judge(input({ manifest: m })))).toBe('GUARD_ISOLATION_REQUIRED')
    expect(code(judge(input({ manifest: m, isolated: true })))).toBe('allow')
  })
  it('release 下装载调试类单元（声明 caps:debug-*）→ 拒绝装载', () => {
    expect(code(judge(input({ manifest: manifest({ caps: [{ name: 'caps:debug-report', optional: false }] }) })))).toBe('GUARD_CAP_UNAVAILABLE')
  })
  it('隔离翻译单元不能同时登记普通实现位；独立普通插件不受影响', () => {
    const codec = { slot: 'translate:codec@1', name: 'text' }
    const renderer = { slot: 'sample:renderer@1', name: 'card' }
    expect(code(judge(input({ manifest: manifest({ registers: [codec, renderer] }), isolated: true })))).toBe('GUARD_ISOLATION_REQUIRED')
    expect(code(judge(input({ manifest: manifest({ registers: [renderer] }) })))).toBe('allow')
    expect(code(judge(input({ manifest: manifest({ registers: [codec, { ...codec, name: 'json' }] }), isolated: true })))).toBe('allow')
  })
  it.each(['hooks', 'intercepts', 'isolateProvides'] as const)('隔离翻译单元不能混入 %s 写边，即使自报 Mod 也拒绝', (kind) => {
    const writes: UnitManifest['writes'] = { hooks: [], intercepts: [], isolateProvides: [] }
    if (kind === 'hooks') writes.hooks.push({ slot: 'sample:resolve-value', phase: 'before' })
    else writes[kind].push('sample:engine')
    const mixed = manifest({ kind: 'mod', targets: ['sample@2', 'translate@1'], registers: [{ slot: 'translate:codec@1', name: 'text' }], writes })
    expect(code(judge(input({ manifest: mixed, isolated: true })))).toBe('GUARD_ISOLATION_REQUIRED')
  })
  it('资源包试图影响解码路径 → 拒绝', () => {
    const m = manifest({ kind: 'resourcepack', ir: '^1', entry: undefined, registers: [{ slot: 'asset:decoder@1', name: 'x' }] })
    expect(code(judge(input({ manifest: m, signature: { state: 'unsigned' }, trust: { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } } })))).toBe('GUARD_DECODE_PATH_FORBIDDEN')
  })
  it('签名核验失败 → 拒绝装载', () => {
    expect(code(judge(input({ signature: { state: 'invalid' } })))).toBe('GUARD_SIGNATURE_INVALID')
  })
  it('未签名代码单元：release 拒绝；debug 经批准后允许', () => {
    expect(code(judge(input({ signature: { state: 'unsigned' } })))).toBe('GUARD_UNSIGNED_IN_RELEASE')
    const debugRpm = { ...rpm, buildChannel: 'debug' as const }
    const base = { rpm: debugRpm, channel: 'debug' as const, signature: { state: 'unsigned' as const } }
    expect(code(judge(input({ ...base, trust: { publishers: [] } })))).toBe('GUARD_UNSIGNED_UNAPPROVED')
    expect(code(judge(input({ ...base, trust: { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } } })))).toBe('allow')
    // 归档 hash 变化即须重新批准（UA1）
    const again = judge(input({ ...base, trust: { publishers: [], approval: { archiveHash: H('8'), approvedAt: 1 } } }))
    expect(code(again)).toBe('GUARD_UNSIGNED_UNAPPROVED')
    expect(again.decision === 'pending' && again.request.approval?.previousArchiveHash).toBe(H('8'))
  })
  it('同名异钥 → 挂起新来者；名单内一方标注「名单内」', () => {
    const v = judge(input({ signature: { state: 'valid', fingerprint: FP_B } }))
    expect(code(v)).toBe('GUARD_PUBLISHER_KEY_CONFLICT')
    expect(v.decision === 'pending' && v.request.conflict).toEqual({ fingerprint: FP_A, recordedAt: 1, listed: false })
    const w = judge(input({ manifest: manifest({ publisher: 'Official' }), signature: { state: 'valid', fingerprint: FP_B } }))
    expect(w.decision === 'pending' && w.request.conflict?.listed).toBe(true)
  })
  it('零宽字符／控制字符发布者名 → 拒绝', () => {
    expect(code(judge(input({ manifest: manifest({ publisher: 'Test​er' }) })))).toBe('GUARD_NAME_FORBIDDEN_CHAR')
    expect(code(judge(input({ manifest: manifest({ publisher: 'Test‮er' }) })))).toBe('GUARD_NAME_FORBIDDEN_CHAR')
  })
  it('与既有名视觉同形的发布者名 → 拒绝', () => {
    expect(code(judge(input({ manifest: manifest({ publisher: 'OfficiaI' }) })))).toBe('GUARD_NAME_CONFUSABLE') // 大写 I 与 l 同形
    expect(code(judge(input({ manifest: manifest({ publisher: '0fficial' }) })))).toBe('GUARD_NAME_CONFUSABLE') // 数字 0 与 O 同形
    expect(code(judge(input({ manifest: manifest({ publisher: 'T3ster' }) })))).not.toBe('GUARD_NAME_CONFUSABLE')
  })
  it('安全关键 UI 使用资源包字体：含保留命名空间 assets/sui/ 的单元 → 拒绝（doc-v1.15.0）', () => {
    const approved = { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } }
    const pack = (kind: 'resourcepack' | 'datapack') => manifest({ kind, ir: '^1', entry: undefined })
    const sui = { hasCode: false, hasData: false, hasAssets: true, hasSecureUiAssets: true, totalBytes: 1, fileCount: 1, largestFile: 1 }
    expect(code(judge(input({ manifest: pack('resourcepack'), signature: { state: 'unsigned' }, trust: approved, content: sui })))).toBe('GUARD_SECURE_UI_OVERRIDE')
    // 先于分类判定：数据包或代码单元夹带该目录同样以此码拒绝
    expect(code(judge(input({ manifest: pack('datapack'), signature: { state: 'unsigned' }, trust: approved, content: sui })))).toBe('GUARD_SECURE_UI_OVERRIDE')
    expect(code(judge(input({ content: { ...sui, hasCode: true } })))).toBe('GUARD_SECURE_UI_OVERRIDE')
  })
})

describe('四态与 TOFU（§16.2、§16.4）', () => {
  it('清单内 + 核验通过 → 直接装载（含 T2 能力，doc-v1.4.0 免同意）', () => {
    const m = manifest({ publisher: 'Official', caps: [{ name: 'caps:net-fetch', optional: false }] })
    const v = judge(input({ manifest: m, signature: { state: 'valid', fingerprint: FP_OFFICIAL } }))
    expect(code(v)).toBe('allow')
    expect(v.decision === 'allow' && v.grantedCaps).toEqual(['caps:net-fetch'])
  })
  it('清单外 + 首次 → 待用户裁决；已 TOFU 记录 → 允许', () => {
    expect(code(judge(input({ trust: { publishers: [] } })))).toBe('GUARD_PUBLISHER_UNLISTED')
    expect(code(judge(input({})))).toBe('allow')
  })
  it('密钥已撤销 → 拒绝', () => {
    expect(code(judge(input({ signingList: { publishers: [], revoked: [FP_A], expired: false } })))).toBe('GUARD_PUBLISHER_REVOKED')
  })
  it('清单过期：清单内发布者继续沿用并提示', () => {
    const v = judge(input({ manifest: manifest({ publisher: 'Official' }), signature: { state: 'valid', fingerprint: FP_OFFICIAL }, signingList: { publishers: [{ name: 'Official', fingerprint: FP_OFFICIAL }], revoked: [], expired: true } }))
    expect(v.decision === 'allow' && v.notices).toContainEqual({ kind: 'signing-list-expired' })
  })
})

describe('按单元的同意（TBD 10、§5 trusted、TS5）', () => {
  const t2 = manifest({ caps: [{ name: 'caps:net-fetch', optional: false }] })
  it('清单外单元申请 T2 → 需同意；同意记录覆盖且 hash 未变 → 允许', () => {
    expect(code(judge(input({ manifest: t2 })))).toBe('GUARD_CONSENT_REQUIRED')
    const consent = { archiveHash: H('9'), caps: ['caps:net-fetch'], trustedTargets: [], at: 1 }
    expect(code(judge(input({ manifest: t2, trust: { publishers: [{ name: 'Tester', fingerprint: FP_A, recordedAt: 1 }], consent } })))).toBe('allow')
    expect(code(judge(input({ manifest: t2, trust: { publishers: [{ name: 'Tester', fingerprint: FP_A, recordedAt: 1 }], consent: { ...consent, archiveHash: H('8') } } })))).toBe('GUARD_CONSENT_REQUIRED')
  })
  it('首次遇到的清单外发布者 + T2：两个待裁决码同时出现', () => {
    expect(code(judge(input({ manifest: t2, trust: { publishers: [] } })))).toBe('GUARD_PUBLISHER_UNLISTED+GUARD_CONSENT_REQUIRED')
  })
  it('写 trusted 目标：清单外需同意', () => {
    const m = manifest({ kind: 'mod', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-rule', phase: 'after' }], intercepts: [], isolateProvides: [] } })
    const v = judge(input({ manifest: m }))
    expect(code(v)).toBe('GUARD_CONSENT_REQUIRED')
    expect(v.decision === 'pending' && v.request.consent).toEqual({ caps: [], trustedTargets: ['sample:resolve-rule'] })
  })
  it('可选能力缺失 → 照常装载并提示降级（R2）', () => {
    const v = judge(input({ manifest: manifest({ caps: [{ name: 'caps:fs-read', optional: true }] }) }))
    expect(v.decision === 'allow' && v.notices).toContainEqual({ kind: 'cap-degraded', cap: 'caps:fs-read' })
  })
  it('T3 能力只发给隔离运行单元', () => {
    const m = manifest({ caps: [{ name: 'caps:raw-bytes', optional: false }] })
    expect(code(judge(input({ manifest: m })))).toBe('GUARD_CAP_UNAVAILABLE')
    expect(code(judge(input({ manifest: m, isolated: true })))).toBe('allow')
  })
})

describe('分类、版本、预算、叠加仲裁', () => {
  it('写边决定档次：自报 plugin 却声明 hook → 拒绝；空数据包、空资源包可装载', () => {
    const m = manifest({ kind: 'plugin', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-value', phase: 'before' }], intercepts: [], isolateProvides: [] } })
    expect(code(judge(input({ manifest: m })))).toBe('GUARD_CLASSIFICATION_MISMATCH')
    const approved = { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } }
    const empty = (kind: 'datapack' | 'resourcepack') => input({ manifest: manifest({ kind, ir: '^1', entry: undefined }), signature: { state: 'unsigned' }, trust: approved, content: { hasCode: false, hasData: false, hasAssets: false, hasSecureUiAssets: false, totalBytes: 0, fileCount: 0, largestFile: 0 } })
    expect(code(judge(empty('datapack')))).toBe('allow')
    expect(code(judge(empty('resourcepack')))).toBe('allow')
  })
  it('代码单元未声明 persistence → 拒绝；数据单元不要求（§20.9，doc-v1.17.0）', () => {
    const { persistence: _, ...noPersistence } = manifest({})
    expect(code(judge(input({ manifest: noPersistence as UnitManifest })))).toBe('GUARD_PERSISTENCE_UNDECLARED')
    const approved = { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } }
    const { persistence: __, ...data } = manifest({ kind: 'datapack', ir: '^1', entry: undefined })
    expect(code(judge(input({ manifest: data as UnitManifest, signature: { state: 'unsigned' }, trust: approved, content: { hasCode: false, hasData: false, hasAssets: false, hasSecureUiAssets: false, totalBytes: 0, fileCount: 0, largestFile: 0 } })))).toBe('allow')
  })
  it('数据单元含代码或数据与资源混装 → 拒绝', () => {
    const approved = { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } }
    const d = manifest({ kind: 'datapack', ir: '^1' })
    expect(code(judge(input({ manifest: d, signature: { state: 'unsigned' }, trust: approved, content: { hasCode: false, hasData: true, hasAssets: true, hasSecureUiAssets: false, totalBytes: 1, fileCount: 2, largestFile: 1 } })))).toBe('GUARD_CLASSIFICATION_MISMATCH')
  })
  it('IR 版本不在窗口内 → 拒绝', () => {
    const approved = { publishers: [], approval: { archiveHash: H('9'), approvedAt: 1 } }
    expect(code(judge(input({ manifest: manifest({ kind: 'datapack', ir: '^3' }), signature: { state: 'unsigned' }, trust: approved })))).toBe('GUARD_IR_UNSUPPORTED')
  })
  it('预算：声明超出上限或实际超出声明 → 拒绝', () => {
    expect(code(judge(input({ manifest: manifest({ budget: { fileCount: 200_000 } }) })))).toBe('GUARD_BUDGET_EXCEEDED')
    expect(code(judge(input({ manifest: manifest({ budget: { archiveBytes: 5 } }) })))).toBe('GUARD_BUDGET_EXCEEDED')
  })
  it('@replace 同时只允许一个；实现名重名 → 拒绝', () => {
    const m = manifest({ kind: 'mod', targets: ['sample@2'], writes: { hooks: [{ slot: 'sample:resolve-value', phase: 'replace' }], intercepts: [], isolateProvides: [] } })
    expect(code(judge(input({ manifest: m, runtime: { hostCaps, takenImplNames: new Map(), takenReplace: new Set(['sample:resolve-value']) } })))).toBe('GUARD_SLOT_REPLACE_TAKEN')
    const p = manifest({ registers: [{ slot: 'sample:renderer@1', name: 'image' }] })
    expect(code(judge(input({ manifest: p, runtime: { hostCaps, takenImplNames: new Map([['sample:renderer@1', new Set(['image'])]]), takenReplace: new Set() } })))).toBe('GUARD_SLOT_NAME_TAKEN')
  })
  it('判定条件不一致 → fail-closed', () => {
    expect(code(judge(input({ channel: 'debug' })))).toBe('GUARD_INDETERMINATE')
    expect(code(judge(input({ signature: { state: 'valid' } })))).toBe('GUARD_INDETERMINATE')
  })
})
