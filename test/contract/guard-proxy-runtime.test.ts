// Guard Proxy 运行时集成测试：在真实 Cordis 内核 + Kernel + Platform + Trust 存储上验证
// AOP 同步拦截、阶段/方法细粒度门禁、Hybrid Option 2 异步 ask-on-use 按需提权、并发合并与卸载竞态。
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from 'cordis'
import * as kernel from '../../src/core/kernel/index'
import * as platform from '../../src/core/platform/index'
import type { KernelControl, RootModuleRef } from '../../src/core/kernel/index'
import type { GuardRule } from '../../src/core/kernel/guard/judge'
import { defineContract, type ContractDecl } from '../../src/shared/contract-decl'
import { sha256, type TaggedHash } from '../../src/shared/hash'
import { toBase64 } from '../../src/shared/bytes'
import type { HostBackend } from '../../src/shared/host-types'
import { computeManifestHash, createRpmBody, type BuildChannel, type Rpm } from '../../src/shared/rpm'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../src/shared/slots'
import { callableService } from '../../src/shared/callable'
import type { DecisionRequest, TrustBinding } from '../../src/shared/trust-types'
import { applyApproval, emptyStore, querySnapshot, type TrustStoreData } from '../../src/trust/logic'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'

const enc = new TextEncoder()

const demoContract = defineContract({
  id: 'demo',
  contract: 'demo@1',
  services: [
    {
      name: 'demo:vault',
      policy: 'trusted',
      writePolicies: { intercept: 'trusted', 'isolate-provide': 'closed' },
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'save', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'load', mode: 'write', policy: 'ask-on-use', async: true },
        { name: 'remove', mode: 'admin', policy: 'trusted', async: true },
        { name: 'dangerSync', mode: 'admin', policy: 'closed' },
      ],
    },
    {
      name: 'demo:fn',
      policy: 'trusted',
      invokePolicy: 'public',
      methods: [{ name: '$', mode: 'write', policy: 'ask-on-use', async: true }],
    },
  ],
  mechanismSlots: [
    {
      name: 'demo:resolve-style',
      policy: 'public',
      phasePolicies: { before: 'public', after: 'public', replace: 'trusted' },
    },
  ],
  notifySlots: [],
  implSlots: [
    { name: 'demo:codec@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant', selectPolicy: 'never' },
  ],
})

function createDemoPlugin(stateLog: { ops: string[]; calls: number }) {
  return {
    contract: demoContract,
    name: 'demo',
    inject: ['kernel:loader'],
    apply(ctx: Context) {
      const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
      const styleSlot = new MechanismSlot<{ base: number }, number>(demoContract.mechanismSlots[0]!, auth)
      const codecSlot = new ImplSlot<{ run(x: number): number }>(demoContract.implSlots[0]!, auth)
      ctx.provide('demo:resolve-style', styleSlot)
      ctx.provide('demo:codec@1', codecSlot)

      ctx.provide('demo:vault', {
        async list() {
          stateLog.ops.push('list')
          return ['slot-0']
        },
        async save(slot: string) {
          stateLog.calls += 1
          stateLog.ops.push(`save:${slot}`)
          return { slot, saved: true }
        },
        async load(slot: string) {
          stateLog.calls += 1
          stateLog.ops.push(`load:${slot}`)
          return { slot, loaded: true }
        },
        async remove(slot: string) {
          stateLog.ops.push(`remove:${slot}`)
        },
        dangerSync() {
          stateLog.ops.push('dangerSync')
          return 'never'
        },
      })
      ctx.provide('demo:fn', callableService(async (_caller, arg: string) => {
        stateLog.ops.push(`fn:${arg}`)
        return `ok:${arg}`
      }))
      ctx.provide('demo:eval-style' as never, ((x: number) => styleSlot.run({ base: x }, (q) => q.base)) as never)
    },
  }
}

function nodeTestHost(): HostBackend {
  return {
    name: 'builtin',
    tier: 'web',
    language: () => 'zh-CN',
    capabilities: () => [{ name: 'caps:net-fetch', sensitivity: 'T2', available: true }],
    createCap: (name) => ({ name }),
    async importModule(bytes) {
      return import(/* @vite-ignore */ `data:text/javascript;base64,${toBase64(bytes)}`)
    },
  }
}

async function buildRpmFromContracts(
  contracts: readonly ContractDecl[],
  channel: BuildChannel,
  buildId: string,
  entryHashes: Record<string, TaggedHash>,
): Promise<Rpm> {
  const body = createRpmBody(contracts, channel, buildId, entryHashes)
  return { ...body, manifestHash: await computeManifestHash(body) }
}

async function bootTestKernel(options: {
  guardRules?: readonly GuardRule[]
  store?: TrustStoreData
  decideHandler?: (req: DecisionRequest, defaultApply: () => 'approved' | 'declined') => Promise<'approved' | 'declined'>
} = {}) {
  const root = new Context()
  const stateLog = { ops: [] as string[], calls: 0 }
  const demoPlugin = createDemoPlugin(stateLog)
  const kernelBytes = enc.encode('fixture:kernel@1')
  const platformBytes = enc.encode('fixture:platform@1')
  const demoBytes = enc.encode('fixture:demo@1')

  const rpm = await buildRpmFromContracts(
    [kernel.contract, platform.contract, demoContract],
    'release',
    '2026.11.17-test',
    {
      kernel: await sha256(kernelBytes),
      platform: await sha256(platformBytes),
      demo: await sha256(demoBytes),
    },
  )

  let store = options.store ?? emptyStore()
  const decisions: DecisionRequest[] = []
  let nextAnswer: 'approved' | 'declined' = 'approved'
  const trust: TrustBinding = {
    signingList: async () => ({ publishers: [], revoked: [], expired: false }),
    updateSigningList: async () => false,
    snapshot: async (q) => querySnapshot(store, q),
    decide: async (req) => {
      decisions.push(req)
      const apply = () => {
        if (nextAnswer === 'approved') store = applyApproval(store, req, Date.now())
        return nextAnswer
      }
      if (options.decideHandler) return options.decideHandler(req, apply)
      return apply()
    },
  }

  let control: KernelControl | undefined
  const host = nodeTestHost()
  const roots: RootModuleRef[] = [
    { id: 'platform', contract: platform.contract.contract, bytes: async () => platformBytes, load: async () => platform as unknown as Record<string, unknown>, config: { host, surface: { width: 1280, height: 720 } } },
    { id: 'demo', contract: demoContract.contract, bytes: async () => demoBytes, load: async () => demoPlugin as unknown as Record<string, unknown> },
  ]
  const kf = root.plugin(kernel, {
    rpm,
    channel: 'release',
    host,
    trust,
    signingList: () => trust.signingList(),
    roots,
    ...(options.guardRules ? { guardRules: options.guardRules } : {}),
    onControl: (c: KernelControl) => { control = c },
  })
  await kf
  if (!control) throw new Error('KernelControl 未就绪')
  return {
    root,
    control,
    decisions,
    stateLog,
    setAnswer: (a: 'approved' | 'declined') => { nextAnswer = a },
    applyStoreDecision: (req: DecisionRequest) => { store = applyApproval(store, req, Date.now()) },
    getStore: () => store,
    dispose: () => kf.dispose(),
  }
}

async function signedCodeUnit(
  id: string,
  code: string,
  extraManifest: Record<string, unknown> = {},
  keysPromise = newKeyPair(),
) {
  const keys = await keysPromise
  const files = await makeUnit(
    {
      ...baseManifest,
      id,
      entry: 'code/index.js',
      targets: ['demo@1', 'platform@1'],
      caps: [],
      budget: { archiveBytes: 65536, fileBytes: 32768, fileCount: 4, ratio: 10 },
      registers: [],
      writes: { hooks: [], intercepts: [], isolateProvides: [] },
      ...extraManifest,
    },
    { 'code/index.js': code },
    keys,
  )
  return { files, keys }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!
    await fn()
  }
})

describe('Guard Cordis Proxy 运行时拦截与混合按需提权', () => {
  it('同步写边细粒度门禁：@before 免同意且不记 trusted 审计，越权 @replace 与 select 立即抛出 SlotError', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const modBefore = await signedCodeUnit(
      'demo.before-only',
      `export const inject = ['demo:resolve-style']
       export function apply(ctx) {
         ctx['demo:resolve-style'].hook('before', (input) => ({ base: input.base + 1 }))
         try {
           ctx['demo:resolve-style'].hook('replace', () => 999)
         } catch (e) {
           globalThis.__beforeBlockedReplace = e instanceof Error ? e.message : String(e)
         }
       }`,
      { kind: 'mod', writes: { hooks: [{ slot: 'demo:resolve-style', phase: 'before' }], intercepts: [], isolateProvides: [] } },
      Promise.resolve(keys),
    )
    const r1 = await k.control.load({ form: 'builtin', source: { files: modBefore.files } })
    expect(r1).toMatchObject([{ status: 'loaded', id: 'demo.before-only' }])
    expect((globalThis as Record<string, unknown>).__beforeBlockedReplace).toContain('未在清单中声明该写边：hook:demo:resolve-style@replace')
    expect(k.decisions.at(-1)?.codes).toEqual(['GUARD_PUBLISHER_UNLISTED'])
    expect(k.control.report().filter((e) => e.unitId === 'demo.before-only' && e.code.startsWith('AUDIT_'))).toEqual([])

    const evalStyle = k.root.get('demo:eval-style' as never) as unknown as (x: number) => number
    expect(evalStyle(10)).toBe(11)

    const picker = await signedCodeUnit(
      'demo.picker-runtime',
      `export const inject = ['platform:host']
       export function apply(ctx) {
         globalThis.__surfaceSeen = ctx.get('platform:host').surface()
         try {
           ctx['platform:host'].select('other')
         } catch (e) {
           globalThis.__selectBlocked = e instanceof Error ? e.message : String(e)
         }
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )
    const r2 = await k.control.load({ form: 'builtin', source: { files: picker.files } })
    expect(r2).toMatchObject([{ status: 'loaded', id: 'demo.picker-runtime' }])
    expect((globalThis as Record<string, unknown>).__surfaceSeen).toEqual({ width: 1280, height: 720 })
    expect(String((globalThis as Record<string, unknown>).__selectBlocked)).toContain('不得代用户选择实现位')

    const modReplace = await signedCodeUnit(
      'demo.replace-ok',
      `export const inject = ['demo:resolve-style']
       export function apply(ctx) {
         ctx['demo:resolve-style'].hook('replace', () => 777)
       }`,
      { kind: 'mod', writes: { hooks: [{ slot: 'demo:resolve-style', phase: 'replace' }], intercepts: [], isolateProvides: [] } },
      Promise.resolve(keys),
    )
    const r3 = await k.control.load({ form: 'builtin', source: { files: modReplace.files } })
    expect(r3).toMatchObject([{ status: 'loaded', id: 'demo.replace-ok' }])
    expect(k.decisions.at(-1)?.codes).toEqual(['GUARD_CONSENT_REQUIRED'])
    expect(evalStyle(10)).toBe(777)
    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.replace-ok',
      code: 'AUDIT_TRUSTED_WRITE_ON',
      target: 'demo:resolve-style',
      action: 'mechanism.replace:demo:resolve-style',
    }))
    await k.control.unload('demo.replace-ok')
    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.replace-ok',
      code: 'AUDIT_TRUSTED_WRITE_OFF',
      target: 'demo:resolve-style',
      action: 'mechanism.replace:demo:resolve-style',
    }))
  })

  it('Hybrid Option 2 运行期按需提权：允许、拒绝、重装复用、callableService 与子上下文继承', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const warmup = await signedCodeUnit('demo.warmup', 'export function apply() {}', { kind: 'plugin' }, Promise.resolve(keys))
    await k.control.load({ form: 'builtin', source: { files: warmup.files } })

    const apiHandle: {
      list?: () => Promise<unknown>
      save?: (s: string) => Promise<unknown>
      load?: (s: string) => Promise<unknown>
      remove?: (s: string) => Promise<unknown>
      dangerSync?: () => unknown
      fn?: (a: string) => Promise<unknown>
    } = {}
    ;(globalThis as Record<string, unknown>).__vaultTestApi = apiHandle

    const unit = await signedCodeUnit(
      'demo.saver-plugin',
      `export const inject = ['demo:vault', 'demo:fn']
       export function apply(ctx) {
         const child = ctx.extend({})
         const vaultByProp = child['demo:vault']
         const vaultByGet = ctx.get('demo:vault')
         const fn = ctx.get('demo:fn')
         globalThis.__vaultTestApi.list = () => vaultByGet.list()
         globalThis.__vaultTestApi.save = (s) => vaultByProp.save(s)
         globalThis.__vaultTestApi.load = (s) => vaultByGet.load(s)
         globalThis.__vaultTestApi.remove = (s) => vaultByGet.remove(s)
         globalThis.__vaultTestApi.dangerSync = () => vaultByProp.dangerSync()
         globalThis.__vaultTestApi.fn = (a) => fn(a)
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    const beforeDecisions = k.decisions.length
    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded' }])
    expect(k.decisions.length).toBe(beforeDecisions)

    expect(await apiHandle.list!()).toEqual(['slot-0'])
    expect(k.decisions.length).toBe(beforeDecisions)

    await expect(apiHandle.remove!('s1')).rejects.toThrow(/无权调用/)
    expect(() => apiHandle.dangerSync!()).toThrow(/无权调用/)
    expect(k.decisions.length).toBe(beforeDecisions)

    expect(await apiHandle.save!('slot-1')).toEqual({ slot: 'slot-1', saved: true })
    expect(k.decisions.length).toBe(beforeDecisions + 1)
    const runtimeReq = k.decisions.at(-1)!
    expect(runtimeReq.request.consent?.runtime).toBe(true)
    expect(runtimeReq.request.consent?.actions?.[0]).toMatchObject({
      node: 'service.invoke.write:demo:vault#save',
      target: 'demo:vault',
      method: 'save',
      mode: 'write',
    })
    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.saver-plugin',
      code: 'AUDIT_TRUSTED_WRITE_ON',
      target: 'demo:vault',
      action: 'service.invoke.write:demo:vault#save',
    }))

    expect(await apiHandle.save!('slot-2')).toEqual({ slot: 'slot-2', saved: true })
    expect(k.decisions.length).toBe(beforeDecisions + 1)

    expect(await apiHandle.fn!('hello')).toBe('ok:hello')
    expect(k.decisions.length).toBe(beforeDecisions + 2)
    expect(k.decisions.at(-1)?.request.consent?.actions?.[0]?.node).toBe('service.invoke.write:demo:fn#$')

    k.setAnswer('declined')
    await expect(apiHandle.load!('slot-1')).rejects.toThrow(/用户拒绝了单元/)
    expect(k.decisions.length).toBe(beforeDecisions + 3)

    await k.control.unload('demo.saver-plugin')
    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.saver-plugin',
      code: 'AUDIT_TRUSTED_WRITE_OFF',
      target: 'demo:vault',
      action: 'service.invoke.write:demo:vault#save',
    }))

    k.setAnswer('approved')
    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded' }])
    const afterReloadDecisions = k.decisions.length
    expect(await apiHandle.save!('slot-3')).toEqual({ slot: 'slot-3', saved: true })
    expect(await apiHandle.fn!('world')).toBe('ok:world')
    expect(k.decisions.length).toBe(afterReloadDecisions)
  })

  it('并发提权请求去重合并（coalescing）与等待裁决期间 unload() 安全中止', async () => {
    let releaseDecision!: (ans: 'approved' | 'declined') => void
    const decisionGate = () => new Promise<'approved' | 'declined'>((resolve) => {
      releaseDecision = resolve
    })
    let pendingApply: (() => 'approved' | 'declined') | undefined

    const k = await bootTestKernel({
      decideHandler: async (req, apply) => {
        if (req.request.consent?.runtime) {
          pendingApply = apply
          return decisionGate()
        }
        return apply()
      },
    })
    cleanups.push(k.dispose)
    const keys = await newKeyPair()
    const warmup = await signedCodeUnit('demo.warmup2', 'export function apply() {}', { kind: 'plugin' }, Promise.resolve(keys))
    await k.control.load({ form: 'builtin', source: { files: warmup.files } })

    const api: { save?: (s: string) => Promise<unknown>; load?: (s: string) => Promise<unknown> } = {}
    ;(globalThis as Record<string, unknown>).__raceVaultApi = api
    const unit = await signedCodeUnit(
      'demo.race-plugin',
      `export const inject = ['demo:vault']
       export function apply(ctx) {
         const v = ctx.get('demo:vault')
         globalThis.__raceVaultApi.save = (s) => v.save(s)
         globalThis.__raceVaultApi.load = (s) => v.load(s)
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )
    await k.control.load({ form: 'builtin', source: { files: unit.files } })

    const beforeCount = k.decisions.length
    const p1 = api.save!('a')
    const p2 = api.save!('b')
    await new Promise((r) => setTimeout(r, 15))
    expect(k.decisions.length).toBe(beforeCount + 1)
    pendingApply?.()
    releaseDecision('approved')
    expect(await Promise.all([p1, p2])).toEqual([
      { slot: 'a', saved: true },
      { slot: 'b', saved: true },
    ])

    const callsBeforeUnload = k.stateLog.calls
    const pLoad = api.load!('x')
    await new Promise((r) => setTimeout(r, 15))
    await k.control.unload('demo.race-plugin')
    pendingApply?.()
    releaseDecision('approved')
    await expect(pLoad).rejects.toThrow(/已卸载/)
    expect(k.stateLog.calls).toBe(callsBeforeUnload)
  })

  it('KernelConfig.guardRules 支持向真实装载器注入可插拔守卫规则', async () => {
    const customRule: GuardRule = {
      id: 'test.forbid-evil-publisher',
      order: 25,
      evaluate: (ctx) => {
        if (ctx.input.manifest.publisher === 'BlockedPub') return 'GUARD_POLICY_CLOSED'
      },
    }
    const k = await bootTestKernel({ guardRules: [customRule] })
    cleanups.push(k.dispose)
    const keys = await newKeyPair()
    const bad = await signedCodeUnit('demo.custom-rule-unit', 'export function apply() {}', { kind: 'plugin', publisher: 'BlockedPub' }, Promise.resolve(keys))
    const res = await k.control.load({ form: 'builtin', source: { files: bad.files } })
    expect(res).toEqual([{ status: 'rejected', id: 'demo.custom-rule-unit', code: 'GUARD_POLICY_CLOSED' }])
  })

  it('TrustStore.applyApproval 运行期增补同意不覆盖既有 caps 与 trustedTargets；isolate-provide 与 host:backend@1.select 受控', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    let comboSave: ((s: string) => Promise<unknown>) | undefined
    ;(globalThis as Record<string, unknown>).__setComboSave = (fn: (s: string) => Promise<unknown>) => { comboSave = fn }

    const combo = await signedCodeUnit(
      'demo.combo',
      `export const inject = ['demo:resolve-style', 'demo:vault', 'host:backend@1']
       export function apply(ctx) {
         ctx['demo:resolve-style'].hook('replace', () => 555)
         try { ctx['host:backend@1'].select('other') } catch (e) { globalThis.__backendSelectErr = e instanceof Error ? e.message : String(e) }
         try { ctx.intercept('demo:vault', (x) => x) } catch (e) { globalThis.__undeclaredInterceptErr = e instanceof Error ? e.message : String(e) }
         try { ctx.provide('demo:extra-svc', {}) } catch (e) { globalThis.__outsideIsolateErr = e instanceof Error ? e.message : String(e) }
         const v = ctx.get('demo:vault')
         globalThis.__setComboSave((s) => v.save(s))
       }`,
      {
        kind: 'mod',
        caps: [{ name: 'caps:net-fetch', optional: false }],
        writes: { hooks: [{ slot: 'demo:resolve-style', phase: 'replace' }], intercepts: [], isolateProvides: [] },
      },
      Promise.resolve(keys),
    )
    expect(await k.control.load({ form: 'builtin', source: { files: combo.files } })).toMatchObject([{ status: 'loaded', id: 'demo.combo' }])
    expect(String((globalThis as Record<string, unknown>).__backendSelectErr)).toContain('不得代用户选择实现位')
    expect(String((globalThis as Record<string, unknown>).__undeclaredInterceptErr)).toContain('未在清单中声明该写边：intercept:demo:vault')
    expect(String((globalThis as Record<string, unknown>).__outsideIsolateErr)).toContain('isolate 域之外 provide')

    expect(await comboSave!('slot-combo')).toEqual({ slot: 'slot-combo', saved: true })
    const savedConsent = k.getStore().consents['demo.combo']!
    expect(savedConsent.caps).toEqual(['caps:net-fetch'])
    expect(savedConsent.trustedTargets).toEqual(expect.arrayContaining(['demo:resolve-style', 'demo:vault']))
    expect(savedConsent.approvedActions).toEqual(['service.invoke.write:demo:vault#save'])
  })
})
