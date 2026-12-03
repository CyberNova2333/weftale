// SPDX-License-Identifier: AGPL-3.0-only
// TBD 20：deprecated 实现位在 N-1 兼容窗口内的保留与 AUDIT_DEPRECATED_SLOT 非拒绝审计（Node 与真实 WebView 双端）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from 'cordis'
import * as kernel from '../../src/core/kernel/index'
import * as platform from '../../src/core/platform/index'
import type { KernelControl, RootModuleRef } from '../../src/core/kernel/index'
import { defineContract } from '../../src/shared/contract-decl'
import { ImplSlot, type WriteAuthorizer } from '../../src/shared/slots'
import { createRpmBody, type Rpm } from '../../src/shared/rpm'
import { sha256, type TaggedHash } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'
import { emptyStore, applyApproval, querySnapshot } from '../../src/trust/logic'
import type { TrustBinding } from '../../src/shared/trust-types'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { platformRoot, testHost } from '../helpers/kernel-harness'

let cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

describe('TBD 20：deprecated 实现位保留窗口与非拒绝审计', () => {
  it('N-1 窗口内允许向已弃用实现位正常注册、选择执行并记 AUDIT_DEPRECATED_SLOT 且不计入拒绝；卸载干净回落', async () => {
    const legacyContract = defineContract({
      id: 'legacy',
      contract: 'legacy@2',
      services: [],
      mechanismSlots: [],
      notifySlots: [],
      implSlots: [
        {
          name: 'legacy:view@1',
          policy: 'public',
          cardinality: 'single',
          onUnload: 'fallback',
          default: 'builtin',
          deprecated: true,
          replacedBy: 'legacy:view@2',
          deprecatedSince: 'legacy@2',
        },
        {
          name: 'legacy:view@2',
          policy: 'public',
          cardinality: 'single',
          onUnload: 'fallback',
          default: 'builtin',
        },
      ],
    })
    const legacyModule = {
      contract: legacyContract,
      name: 'legacy',
      inject: ['kernel:loader'],
      apply(ctx: Context) {
        const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
        const v1 = new ImplSlot<(s: string) => string>(legacyContract.implSlots[0]!, auth)
        v1.registerBuiltin('builtin', (s) => `v1:${s}`)
        const v2 = new ImplSlot<(s: string) => string>(legacyContract.implSlots[1]!, auth)
        v2.registerBuiltin('builtin', (s) => `v2:${s}`)
        ctx.provide('legacy:view@1', v1)
        ctx.provide('legacy:view@2', v2)
      },
    }

    const legacyBytes = toBytes('fixture:legacy@2')
    const platformBytes = toBytes('fixture:platform@1')
    const H = (c: string) => `sha256:${c.repeat(64).slice(0, 64)}` as TaggedHash
    const body = createRpmBody(
      [kernel.contract, platform.contract, legacyContract],
      'release',
      '2026.12.02-tbd20',
      { kernel: H('1'), platform: await sha256(platformBytes), legacy: await sha256(legacyBytes) },
    )
    const rpm: Rpm = { ...body, manifestHash: H('f') }

    let store = emptyStore()
    const trust: TrustBinding = {
      signingList: async () => ({ publishers: [], revoked: [], expired: false }),
      updateSigningList: async () => { throw new Error('unused') },
      snapshot: async (q) => querySnapshot(store, q),
      decide: async (req) => {
        store = applyApproval(store, req, Date.now())
        return 'approved'
      },
    }

    const root = new Context()
    const host = testHost()
    let control!: KernelControl
    const roots: RootModuleRef[] = [
      platformRoot(host),
      { id: 'legacy', contract: legacyContract.contract, bytes: async () => legacyBytes, load: async () => legacyModule },
    ]
    // 调整 platformRoot 的字节使之与 RPM 中记录一致
    roots[0] = { ...roots[0]!, bytes: async () => platformBytes }
    const kf = root.plugin(kernel, {
      rpm,
      channel: 'release',
      host,
      trust,
      signingList: () => trust.signingList(),
      roots,
      onControl: (c: KernelControl) => { control = c },
    })
    cleanups.push(() => kf.dispose())
    await kf

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const keys = await newKeyPair()
    const failedFiles = await makeUnit({
      ...baseManifest, id: 'demo.legacy-failed', kind: 'plugin', entry: 'code/index.js',
      targets: ['legacy@1'], budget: {}, registers: [{ slot: 'legacy:view@1', name: 'failed-ext' }],
    }, {
      'code/index.js': `
        export const inject = ['legacy:view@1']
        export function apply(ctx) {
          try {
            ctx['legacy:view@1'].register('failed-ext', {}, { get tiers() { throw new Error('选项读取失败') } })
          } catch {}
        }
      `,
    }, keys)
    expect(await control.load({ form: 'builtin', source: { files: failedFiles } }))
      .toMatchObject([{ status: 'rejected', id: 'demo.legacy-failed', code: 'LOADER_POST_CHECK_FAILED' }])
    expect(control.report().filter(r => r.code === 'AUDIT_DEPRECATED_SLOT')).toEqual([])
    expect(warnSpy).not.toHaveBeenCalled()

    const unitFiles = await makeUnit({
      ...baseManifest,
      id: 'demo.legacy-consumer',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['legacy@1'],
      budget: {},
      registers: [{ slot: 'legacy:view@1', name: 'compat-ext' }],
    }, {
      'code/index.js': `
        export const inject = ['legacy:view@1']
        export function apply(ctx) {
          ctx['legacy:view@1'].register('compat-ext', (s) => 'ext:' + s)
        }
      `,
    }, keys)

    const outcome = await control.load({ form: 'builtin', source: { files: unitFiles } })
    expect(outcome).toMatchObject([{ status: 'loaded', id: 'demo.legacy-consumer', kind: 'plugin' }])

    const v1Slot = root.get('legacy:view@1') as ImplSlot<(s: string) => string>
    expect(v1Slot.names()).toContain('compat-ext')
    // TBD 6 规则：允许用户显式选择已弃用实现位上登记的实现，卸载后回落默认内置实现
    v1Slot.select('compat-ext')
    expect(v1Slot.current()?.name).toBe('compat-ext')
    expect(v1Slot.current()?.impl('ok')).toBe('ext:ok')

    const report = control.report()
    expect(report.filter((r) => !r.code.startsWith('AUDIT_')))
      .toMatchObject([{ unitId: 'demo.legacy-failed', code: 'LOADER_POST_CHECK_FAILED' }])
    const deprecatedAudit = report.filter((r) => r.code === 'AUDIT_DEPRECATED_SLOT')
    expect(deprecatedAudit).toHaveLength(1)
    expect(deprecatedAudit[0]).toMatchObject({
      unitId: 'demo.legacy-consumer',
      code: 'AUDIT_DEPRECATED_SLOT',
      target: 'legacy:view@1',
      action: 'impl.register:legacy:view@1',
      replacedBy: 'legacy:view@2',
      deprecatedSince: 'legacy@2',
    })
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('legacy:view@2')

    // 未弃用的替代实现位不产生 AUDIT_DEPRECATED_SLOT
    const v2Files = await makeUnit({
      ...baseManifest,
      id: 'demo.v2-consumer',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['legacy@2'],
      budget: {},
      registers: [{ slot: 'legacy:view@2', name: 'modern-ext' }],
    }, {
      'code/index.js': `
        export const inject = ['legacy:view@2']
        export function apply(ctx) {
          ctx['legacy:view@2'].register('modern-ext', (s) => 'modern:' + s)
        }
      `,
    }, keys)
    expect(await control.load({ form: 'builtin', source: { files: v2Files } })).toMatchObject([{ status: 'loaded', id: 'demo.v2-consumer' }])
    expect(control.report().filter((r) => r.code === 'AUDIT_DEPRECATED_SLOT')).toHaveLength(1)

    await control.unload('demo.legacy-consumer')
    expect(v1Slot.current()?.name).toBe('builtin')
    expect(v1Slot.current()?.impl('ok')).toBe('v1:ok')
  })
})
