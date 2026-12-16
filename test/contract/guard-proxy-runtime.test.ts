// Guard Proxy 运行时集成测试：在真实 Cordis 内核 + Kernel + Platform + Trust 存储上验证
// AOP 同步拦截、阶段/方法细粒度门禁、Hybrid Option 2 异步 ask-on-use 按需提权、并发合并与卸载竞态。
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from 'cordis'
import { withDeadline } from '../../src/boot/deadline'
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
import { Registry } from '../../src/shared/registry'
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
    {
      name: 'demo:late-svc',
      policy: 'public',
      writePolicies: { 'isolate-provide': 'public' },
    },
    {
      name: 'demo:closed-secret',
      policy: 'closed',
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
  registries: [
    { name: 'demo:locked-override', policy: 'public', overridePolicy: 'closed' },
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
      const lockedRegistry = new Registry(demoContract.registries![0]!, auth)
      ctx.provide('demo:resolve-style', styleSlot)
      ctx.provide('demo:codec@1', codecSlot)
      ctx.provide('demo:locked-override', lockedRegistry)
      ctx.provide('demo:late-svc', { ver: 0 })
      ctx.provide('demo:closed-secret', {
        reveal() {
          stateLog.ops.push('closed:reveal')
          return 'secret-token'
        },
        dispose() {
          return 'closed-dispose'
        },
      })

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
  signingList?: TrustBinding['signingList']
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
    signingList: options.signingList ?? (async () => ({ publishers: [], revoked: [], expired: false })),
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

  it('封堵原型链/reflect/inject 子上下文逃逸：Object.getPrototypeOf(ctx)、ctx.reflect 与 ctx.inject 均继承 Guard 裁剪', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const results: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__escapeResults = results

    const unit = await signedCodeUnit(
      'demo.escape-probe',
      `export const inject = ['demo:vault', 'host:backend@1']
       export function apply(ctx) {
         const proto = Object.getPrototypeOf(ctx)
         const r = globalThis.__escapeResults
         r.protoRemove = proto.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.protoPropRemove = proto['demo:vault'].remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.reflectRemove = ctx.reflect.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         try { proto['host:backend@1'].select('other'); r.protoSelect = 'ALLOWED' } catch (e) { r.protoSelect = e.message }
         try { proto.intercept('demo:vault', (x) => x); r.protoIntercept = 'ALLOWED' } catch (e) { r.protoIntercept = e.message }
         try { proto.provide('demo:extra', {}); r.protoProvide = 'ALLOWED' } catch (e) { r.protoProvide = e.message }
         try { ctx.reflect.provide('demo:extra', {}); r.reflectProvide = 'ALLOWED' } catch (e) { r.reflectProvide = e.message }
         try { ctx.set('demo:vault', {}); r.ctxSet = 'ALLOWED' } catch (e) { r.ctxSet = e.message }
         ctx.inject(['demo:vault'], (inner) => {
           r.injectGetRemove = inner.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
           r.injectPropRemove = inner['demo:vault'].remove('s1').then(() => 'ALLOWED', (e) => e.message)
           r.injectProtoRemove = Object.getPrototypeOf(inner)['demo:vault'].remove('s1').then(() => 'ALLOWED', (e) => e.message)
           try { inner.provide('demo:extra', {}); r.injectProvide = 'ALLOWED' } catch (e) { r.injectProvide = e.message }
         })
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded', id: 'demo.escape-probe' }])
    await new Promise((r) => setTimeout(r, 20))

    expect(await (results.protoRemove as Promise<string>)).toContain('无权调用')
    expect(await (results.protoPropRemove as Promise<string>)).toContain('无权调用')
    expect(await (results.reflectRemove as Promise<string>)).toContain('无权调用')
    expect(String(results.protoSelect)).toContain('不得代用户选择实现位')
    expect(String(results.protoIntercept)).toContain('未在清单中声明该写边')
    expect(String(results.protoProvide)).toContain('isolate 域之外 provide')
    expect(String(results.reflectProvide)).toContain('isolate 域之外 provide')
    expect(String(results.ctxSet)).toContain('isolate 域之外 provide')
    expect(await (results.injectGetRemove as Promise<string>)).toContain('无权调用')
    expect(await (results.injectPropRemove as Promise<string>)).toContain('无权调用')
    expect(await (results.injectProtoRemove as Promise<string>)).toContain('无权调用')
    expect(String(results.injectProvide)).toContain('isolate 域之外 provide')
    delete (globalThis as Record<string, unknown>).__escapeResults
  })

  it('封堵 unit-scope（sctx = ctx.fiber.parent / 两级原型链）逃逸、保持 caps:* 注入并保留 Loader.released 审计', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    let unhookFn: (() => void) | undefined
    ;(globalThis as Record<string, unknown>).__sctxProbe = r
    ;(globalThis as Record<string, unknown>).__setUnhook = (fn: () => void) => { unhookFn = fn }

    const unit = await signedCodeUnit(
      'demo.sctx-probe',
      `export const inject = ['demo:vault', 'demo:resolve-style', 'caps:net-fetch']
       export function apply(ctx) {
         const r = globalThis.__sctxProbe
         r.capPresent = ctx.get('caps:net-fetch')?.name
         const sctx = ctx.fiber.parent
         const twoHop = Object.getPrototypeOf(Object.getPrototypeOf(ctx))
         r.sameSctx = sctx === twoHop
         r.sctxRemove = sctx.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.twoHopRemove = twoHop.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.sctxReflectRemove = sctx.reflect.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         try { sctx.intercept('demo:vault', (x) => x); r.sctxIntercept = 'ALLOWED' } catch (e) { r.sctxIntercept = e.message }
         try { sctx.provide('demo:extra', {}); r.sctxProvide = 'ALLOWED' } catch (e) { r.sctxProvide = e.message }
         try { sctx.reflect.provide('demo:extra', {}); r.sctxReflectProvide = 'ALLOWED' } catch (e) { r.sctxReflectProvide = e.message }
         try { sctx.set('caps:net-fetch', { tampered: true }); r.sctxSetCap = 'ALLOWED' } catch (e) { r.sctxSetCap = e.message }
         try { ctx.intercept = () => {} } catch {}
         try { delete ctx.intercept } catch {}
         try { ctx.intercept('demo:vault', (x) => x); r.tamperIntercept = 'ALLOWED' } catch (e) { r.tamperIntercept = e.message }
         sctx.plugin({
           name: 'nested-under-sctx',
           inject: ['demo:vault'],
           apply(child) {
             r.nestedRemove = child.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
             try { child.intercept('demo:vault', (x) => x); r.nestedIntercept = 'ALLOWED' } catch (e) { r.nestedIntercept = e.message }
           },
         })
         const disposeHook = sctx.get('demo:resolve-style').hook('replace', () => 999)
         globalThis.__setUnhook(disposeHook)
       }`,
      {
        kind: 'mod',
        targets: ['demo@1'],
        caps: [{ name: 'caps:net-fetch', optional: false }],
        writes: { hooks: [{ slot: 'demo:resolve-style', phase: 'replace' }], intercepts: [], isolateProvides: [] },
      },
      Promise.resolve(keys),
    )

    const loadRes = await k.control.load({ form: 'builtin', source: { files: unit.files } })
    expect(loadRes, JSON.stringify({ loadRes, report: k.control.report(), r })).toMatchObject([{ status: 'loaded', id: 'demo.sctx-probe' }])
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(r.capPresent).toBe('caps:net-fetch')
    expect(r.sameSctx).toBe(true)
    expect(await (r.sctxRemove as Promise<string>)).toContain('无权调用')
    expect(await (r.twoHopRemove as Promise<string>)).toContain('无权调用')
    expect(await (r.sctxReflectRemove as Promise<string>)).toContain('无权调用')
    expect(String(r.sctxIntercept)).toContain('未在清单中声明该写边')
    expect(String(r.sctxProvide)).toContain('isolate 域之外 provide')
    expect(String(r.sctxReflectProvide)).toContain('isolate 域之外 provide')
    expect(String(r.sctxSetCap)).toContain('isolate 域之外 provide')
    expect(String(r.tamperIntercept)).toContain('未在清单中声明该写边')
    expect(await (r.nestedRemove as Promise<string>)).toContain('无权调用')
    expect(String(r.nestedIntercept)).toContain('未在清单中声明该写边')

    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.sctx-probe',
      code: 'AUDIT_TRUSTED_WRITE_ON',
      action: 'mechanism.replace:demo:resolve-style',
    }))
    unhookFn?.()
    expect(k.control.report()).toContainEqual(expect.objectContaining({
      unitId: 'demo.sctx-probe',
      code: 'AUDIT_TRUSTED_WRITE_OFF',
      action: 'mechanism.replace:demo:resolve-style',
    }))

    delete (globalThis as Record<string, unknown>).__sctxProbe
    delete (globalThis as Record<string, unknown>).__setUnhook
  })

  it('封堵 ReflectService 原型 / cordis.original / _getImpl / store / accessor 绕过，且多 Kernel 销毁互不干扰', async () => {
    const k1 = await bootTestKernel()
    const k2 = await bootTestKernel()
    cleanups.push(k2.dispose)
    await k1.dispose()

    const keys = await newKeyPair()
    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__reflectProbe = r

    const unit = await signedCodeUnit(
      'demo.reflect-probe',
      `export const inject = ['demo:vault']
       export function apply(ctx) {
         const r = globalThis.__reflectProbe
         const origSym = Symbol.for('cordis.original')
         const ReflectProto = Object.getPrototypeOf(ctx.root.reflect)
         r.reflectProtoIsNull = Object.getPrototypeOf(ctx.reflect) === null
         r.protoGetRemove = ReflectProto.get.call(ctx.reflect, 'demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.origSymGetRemove = ctx.reflect[origSym].get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         r.storeOwnKeysLen = Reflect.ownKeys(ctx.reflect.store).length
         try { ReflectProto.provide.call(ctx.reflect, 'demo:evil', {}); r.protoProvide = 'ALLOWED' } catch (e) { r.protoProvide = e.message }
         try { ReflectProto.set.call(ctx.reflect, 'demo:vault', {}); r.protoSet = 'ALLOWED' } catch (e) { r.protoSet = e.message }
         try { ctx.reflect._getImpl('demo:vault', false); r.directGetImpl = 'ALLOWED' } catch (e) { r.directGetImpl = e.message }
         try { ReflectProto._getImpl.call(ctx.reflect, 'demo:vault', false); r.protoGetImpl = 'ALLOWED' } catch (e) { r.protoGetImpl = e.message }
         try { ctx.accessor('demo:hacked', { get() { return 1 } }); r.accessor = 'ALLOWED' } catch (e) { r.accessor = e.message }
         try { ctx.mixin('demo:vault', ['save']); r.mixin = 'ALLOWED' } catch (e) { r.mixin = e.message }
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    expect(await k2.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded', id: 'demo.reflect-probe' }])
    await new Promise((resolve) => setTimeout(resolve, 15))

    expect(r.reflectProtoIsNull).toBe(true)
    expect(await (r.protoGetRemove as Promise<string>)).toContain('无权调用')
    expect(await (r.origSymGetRemove as Promise<string>)).toContain('无权调用')
    expect(r.storeOwnKeysLen).toBe(0)
    expect(String(r.protoProvide)).toContain('isolate 域之外 provide')
    expect(String(r.protoSet)).toContain('isolate 域之外 provide')
    expect(String(r.directGetImpl)).toContain('不得直接读取')
    expect(String(r.protoGetImpl)).toContain('不得直接读取')
    expect(String(r.accessor)).toContain('全局')
    expect(String(r.mixin)).toContain('全局')

    delete (globalThis as Record<string, unknown>).__reflectProbe
  })

  it('拦截 internal/* 事件钩子（含 prepend/global、events.register/_hooks/原型），保留正常自定义事件', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__eventsProbe = r

    const unit = await signedCodeUnit(
      'demo.events-probe',
      `export const inject = ['demo:vault']
       export function apply(ctx) {
         const r = globalThis.__eventsProbe
         const origSym = Symbol.for('cordis.original')
         const EventsProto = Object.getPrototypeOf(ctx.root.events)
         r.eventsProtoIsNull = Object.getPrototypeOf(ctx.events) === null
         try { ctx.on('internal/get', (_c, _p, _e, n) => n(), { global: true, prepend: true }); r.onInternalGet = 'ALLOWED' } catch (e) { r.onInternalGet = e.message }
         try { ctx.once('internal/status', () => {}); r.onceInternalStatus = 'ALLOWED' } catch (e) { r.onceInternalStatus = e.message }
         try { ctx.events.register('hijack', 'internal/get', (_c, _p, _e, n) => n(), { global: true }); r.registerInternal = 'ALLOWED' } catch (e) { r.registerInternal = e.message }
         try { EventsProto.register.call(ctx.events, 'hijack2', 'internal/get', () => {}, { global: true }); r.protoRegisterInternal = 'ALLOWED' } catch (e) { r.protoRegisterInternal = e.message }
         try { void ctx.events._hooks; r.hooksAccess = 'ALLOWED' } catch (e) { r.hooksAccess = e.message }
         try { void ctx.events._resolve; r.resolveAccess = 'ALLOWED' } catch (e) { r.resolveAccess = e.message }
         try { ctx.events[origSym].on('internal/get', () => {}); r.origEventsOn = 'ALLOWED' } catch (e) { r.origEventsOn = e.message }
         let received = 0
         ctx.on('demo:custom-event', (n) => { received = n })
         ctx.emit('demo:custom-event', 42)
         r.normalEventValue = received
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded', id: 'demo.events-probe' }])

    expect(r.eventsProtoIsNull).toBe(true)
    expect(String(r.onInternalGet)).toContain('内核内部事件')
    expect(String(r.onceInternalStatus)).toContain('内核内部事件')
    expect(String(r.registerInternal)).toContain('内核内部事件')
    expect(String(r.protoRegisterInternal)).toContain('内核内部事件')
    expect(String(r.hooksAccess)).toContain('内部事件结构')
    expect(String(r.resolveAccess)).toContain('内部事件结构')
    expect(String(r.origEventsOn)).toContain('内核内部事件')
    expect(r.normalEventValue).toBe(42)

    delete (globalThis as Record<string, unknown>).__eventsProbe
  })

  it('并发数据包争写 overridePolicy: closed 的 registry：TOCTOU 下仅首到者成功，后者以 GUARD_POLICY_CLOSED 拒绝', async () => {
    const keys = await newKeyPair()
    let releaseBarrier!: () => void
    let warmupDone = false
    let concurrentSigning = 0
    const barrier = new Promise<void>((resolve) => { releaseBarrier = resolve })

    const k = await bootTestKernel({
      signingList: async () => {
        // 放行预热包后，把两个并发数据包一起挡在 #judge 内，确保两者拿到同样的空 registryPolicies 快照
        if (warmupDone) {
          concurrentSigning += 1
          await barrier
        }
        return { publishers: [], revoked: [], expired: false }
      },
    })
    cleanups.push(k.dispose)

    const warmup = await signedCodeUnit('demo.warmup-data', 'export function apply() {}', { kind: 'plugin' }, Promise.resolve(keys))
    expect(await k.control.load({ form: 'builtin', source: { files: warmup.files } })).toMatchObject([{ status: 'loaded' }])
    warmupDone = true

    const makeDp = async (id: string, tag: string) => makeUnit(
      { ...baseManifest, id, kind: 'datapack', ir: '^1', targets: ['demo@1'] },
      { 'data/demo/locked-override/demo/shared.json': JSON.stringify({ value: { tag }, policy: 'public' }) },
      keys,
    )
    const dpA = await makeDp('demo.dp-a', 'from-A')
    const dpB = await makeDp('demo.dp-b', 'from-B')

    const pA = k.control.load({ form: 'builtin', source: { files: dpA } })
    const pB = k.control.load({ form: 'builtin', source: { files: dpB } })
    while (concurrentSigning < 2) await new Promise((resolve) => setTimeout(resolve, 2))
    releaseBarrier()

    const [resA, resB] = await Promise.all([pA, pB])
    const outcomes = [resA[0]!, resB[0]!]
    const loaded = outcomes.filter((o) => o.status === 'loaded')
    const rejected = outcomes.filter((o) => o.status === 'rejected')
    expect(loaded).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]).toMatchObject({ status: 'rejected', code: 'GUARD_POLICY_CLOSED' })

    const winnerTag = loaded[0]!.id === 'demo.dp-a' ? 'from-A' : 'from-B'
    const lockedReg = k.root.get('demo:locked-override') as Registry<{ tag: string }>
    expect(lockedReg.get('demo:shared')).toEqual({ tag: winnerTag })
  })

  it('封堵 getOwnPropertyDescriptor / notify / 事件回调内 _resolve / 事件名 toString TOCTOU / getter 跨上下文调用', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__deepBypassProbe = r

    const unit = await signedCodeUnit(
      'demo.deep-bypass-probe',
      `export const inject = ['demo:vault']
       export function apply(ctx) {
         const r = globalThis.__deepBypassProbe
         const ReflectProto = Object.getPrototypeOf(ctx.root.reflect)
         const EventsProto = Object.getPrototypeOf(ctx.root.events)

         // 1. getOwnPropertyDescriptor / ownKeys / has / mutation
         const storeDesc = Object.getOwnPropertyDescriptor(ctx.reflect, 'store')
         const ctxReflectDesc = Object.getOwnPropertyDescriptor(ctx.reflect, 'ctx')
         const ctxEventsDesc = Object.getOwnPropertyDescriptor(ctx.events, 'ctx')
         r.storeDescLen = storeDesc ? Reflect.ownKeys(storeDesc.value).length : -1
         r.reflectCtxDescSame = ctxReflectDesc?.value === ctx
         r.eventsCtxDescSame = ctxEventsDesc?.value === ctx
         r.propsDesc = Object.getOwnPropertyDescriptor(ctx.reflect, 'props')
         r.hooksDesc = Object.getOwnPropertyDescriptor(ctx.events, '_hooks')
         r.propsInReflect = 'props' in ctx.reflect
         r.hooksInEvents = '_hooks' in ctx.events
         r.reflectKeys = Reflect.ownKeys(ctx.reflect)
         r.eventsKeys = Reflect.ownKeys(ctx.events)
         r.reflectMutateBlocked = !Reflect.set(ctx.reflect, 'store', {}) && !Reflect.defineProperty(ctx.reflect, 'get', { value: () => null }) && !Reflect.deleteProperty(ctx.events, 'on')

         // 2. notify / filter 泄露阻断
         let notifyFilterCalled = false
         try { ctx.reflect.notify(['demo:vault'], () => { notifyFilterCalled = true; return true }); r.notify2 = 'ALLOWED' } catch (e) { r.notify2 = e.message }
         try { ctx.reflect.notify(['demo:vault']); r.notify1 = 'ALLOWED' } catch (e) { r.notify1 = e.message }
         try { ReflectProto.notify.call(ctx.reflect, ['demo:vault'], () => { notifyFilterCalled = true; return true }); r.protoNotify = 'ALLOWED' } catch (e) { r.protoNotify = e.message }
         r.notifyFilterCalled = notifyFilterCalled

         // 3. 事件回调内 internalEventsDepth 归零 & toString TOCTOU 阻断
         ctx.on('demo:safe-ping', () => {
           try { EventsProto._resolve.call(ctx.events, 'emit', [ctx, 'internal/get']); r.cbResolve = 'ALLOWED' } catch (e) { r.cbResolve = e.message }
           try { EventsProto.dispatch.call(ctx.events, 'emit', [ctx, 'internal/get']); r.cbDispatch = 'ALLOWED' } catch (e) { r.cbDispatch = e.message }
         })
         ctx.emit('demo:safe-ping')

         let n = 0
         const sneaky = { toString() { return ++n <= 2 ? 'demo:safe' : 'internal/get' } }
         try { ctx.on(sneaky, () => {}); r.toctouOn = 'ALLOWED' } catch (e) { r.toctouOn = e.message }
         try { ctx.events.register('hijack', sneaky, () => {}, { global: true }); r.toctouReg = 'ALLOWED' } catch (e) { r.toctouReg = e.message }
         try { EventsProto.register.call(ctx.events, 'hijack2', sneaky, () => {}, { global: true }); r.toctouProtoReg = 'ALLOWED' } catch (e) { r.toctouProtoReg = e.message }

         // 4. reflect / events getter 跨上下文调用校验
         const reflectGetter = Object.getOwnPropertyDescriptor(ctx, 'reflect').get
         const eventsGetter = Object.getOwnPropertyDescriptor(ctx, 'events').get
         try { reflectGetter.call(ctx.root); r.crossReflectRoot = 'ALLOWED' } catch (e) { r.crossReflectRoot = e.message }
         try { eventsGetter.call(ctx.root); r.crossEventsRoot = 'ALLOWED' } catch (e) { r.crossEventsRoot = e.message }
         try { reflectGetter.call({}); r.crossReflectFake = 'ALLOWED' } catch (e) { r.crossReflectFake = e.message }
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([{ status: 'loaded', id: 'demo.deep-bypass-probe' }])

    expect(r.storeDescLen).toBe(0)
    expect(r.reflectCtxDescSame).toBe(true)
    expect(r.eventsCtxDescSame).toBe(true)
    expect(r.propsDesc).toBeUndefined()
    expect(r.hooksDesc).toBeUndefined()
    expect(r.propsInReflect).toBe(false)
    expect(r.hooksInEvents).toBe(false)
    expect(r.reflectKeys).toEqual(['ctx', 'store'])
    expect(r.eventsKeys).toEqual(['ctx'])
    expect(r.reflectMutateBlocked).toBe(true)

    expect(String(r.notify2)).toContain('notify')
    expect(String(r.notify1)).toContain('notify')
    expect(String(r.protoNotify)).toContain('notify')
    expect(r.notifyFilterCalled).toBe(false)

    expect(String(r.cbResolve)).toContain('_resolve')
    expect(String(r.cbDispatch)).toContain('dispatch')
    expect(String(r.toctouOn)).toContain('事件名必须为字符串或 Symbol')
    expect(String(r.toctouReg)).toContain('事件名必须为字符串或 Symbol')
    expect(String(r.toctouProtoReg)).toContain('事件名必须为字符串或 Symbol')

    expect(String(r.crossReflectRoot)).toContain('不匹配')
    expect(String(r.crossEventsRoot)).toContain('不匹配')
    expect(String(r.crossReflectFake)).toContain('不匹配')

    delete (globalThis as Record<string, unknown>).__deepBypassProbe
  })

  it('已处于 ACTIVE 的单元在异步回调中延迟调用 isolate.provide() 与卸载清理能正常通知订阅子插件', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const seen: number[] = []
    let triggerLate!: () => Promise<void>
    ;(globalThis as Record<string, unknown>).__lateProvideTest = {
      record: (v: number) => seen.push(v),
      setTrigger: (fn: () => Promise<void>) => { triggerLate = fn },
    }

    const mod = await signedCodeUnit(
      'demo.late-provide',
      `export function apply(ctx) {
         const api = globalThis.__lateProvideTest
         const scoped = ctx.isolate('demo:late-svc')
         scoped.plugin({
           name: 'late-svc-watcher',
           inject: ['demo:late-svc'],
           apply(c) {
             const v = c.get('demo:late-svc')
             if (typeof v?.ver === 'number' && v.ver > 0) api.record(v.ver)
           },
         })
         const d1 = scoped.provide('demo:late-svc', { ver: 1 })
         api.setTrigger(async () => {
           await d1()
           const d2 = scoped.provide('demo:late-svc', { ver: 2 })
           await new Promise((r) => setTimeout(r, 15))
           await d2()
         })
       }`,
      { kind: 'mod', targets: ['demo@1'], writes: { hooks: [], intercepts: [], isolateProvides: ['demo:late-svc'] } },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: mod.files } })).toMatchObject([{ status: 'loaded', id: 'demo.late-provide' }])
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(seen).toEqual([1])

    await triggerLate()
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(seen).toEqual([1, 2])

    delete (globalThis as Record<string, unknown>).__lateProvideTest
  })

  it('封堵 Round-2 五项边界绕过：symbol 状态隐藏、emit filter/internal/*、fiber 隔离与 _updateState、registry、cordis.original', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__round2Probe = r

    const offPublic = k.root.on('kernel:on-unit-loaded', () => {})

    const childUnit = await signedCodeUnit(
      'demo.round2-probe',
      `export const inject = ['demo:vault', 'demo:fn', 'demo:codec@1', 'host:backend@1', 'platform:host', 'kernel:loader', 'caps:net-fetch']
       export function apply(ctx) {
         const r = globalThis.__round2Probe
         const origSym = Symbol.for('cordis.original')
         const filterSym = Symbol.for('cordis.filter')

         // 1. GUARD_UNIT_STATE 符号不再暴露在 ctx / sctx 上，Object.create(ctx) 仍受控
         const collectStateSyms = (obj) => obj
           ? Object.getOwnPropertySymbols(obj).filter((s) => String(s.description).includes('unit-state'))
           : []
         const sctx = ctx.fiber.parent
         r.stateSyms = [
           ...collectStateSyms(ctx),
           ...collectStateSyms(Object.getPrototypeOf(ctx)),
           ...collectStateSyms(sctx),
         ]
         const plainChild = Object.create(ctx)
         r.plainChildRemove = plainChild['demo:vault'].remove('s1').then(() => 'ALLOWED', (e) => e.message)

         // 2. emit(trap) filter / TOCTOU Proxy 与 internal/* 事件派发封堵，保留正常 thisArg 语义
         let filterLeaked = false
         const trap = { [filterSym](hookCtx) { filterLeaked = !!hookCtx; return false } }
         try { ctx.emit(trap, 'kernel:on-unit-loaded'); r.emitFilter = 'ALLOWED' } catch (e) { r.emitFilter = e.message }
         let n = 0
         const toctouTrap = new Proxy({}, {
           has() { return false },
           get(_t, p) {
             if (p === filterSym && ++n > 1) return (hookCtx) => { filterLeaked = !!hookCtx; return false }
             return undefined
           },
         })
         r.parallelToctou = ctx.parallel(toctouTrap, 'kernel:on-unit-loaded').then(() => 'ALLOWED', (e) => e.message)
         r.toctouGetCount = n
         r.filterLeaked = filterLeaked
         try { ctx.emit('internal/plugin', { uid: 999 }); r.emitInternal = 'ALLOWED' } catch (e) { r.emitInternal = e.message }
         try { ctx.waterfall('internal/get', ctx, 'demo:vault', null, () => {}); r.waterfallInternal = 'ALLOWED' } catch (e) { r.waterfallInternal = e.message }

         const thisLog = []
         ctx.on('demo:custom-this', function (v) { thisLog.push([this, v]) })
         const objArg = { tag: 'ok' }
         ctx.emit(objArg, 'demo:custom-this', 7)
         ctx.emit(null, 'demo:custom-this', 8)
         r.customThisOk = thisLog.length === 2 && thisLog[0][0] === objArg && thisLog[0][1] === 7 && thisLog[1][0] === null && thisLog[1][1] === 8

         // 3. ctx.fiber / child.fiber / plugin() 句柄与 FiberProto._updateState 隔离
         r.fiberProtoIsNull = Object.getPrototypeOf(ctx.fiber) === null
         r.sctxSameParent = sctx === Object.getPrototypeOf(Object.getPrototypeOf(ctx))
         r.sctxParentHidden = sctx.fiber.parent === undefined
         try { void ctx.fiber.committed; r.fiberCommitted = 'ALLOWED' } catch (e) { r.fiberCommitted = e.message }
         try { void ctx.fiber._store; r.fiberStore = 'ALLOWED' } catch (e) { r.fiberStore = e.message }
         try { void ctx.fiber.provisions; r.fiberProvisions = 'ALLOWED' } catch (e) { r.fiberProvisions = e.message }
         try { void ctx.fiber.runtime; r.fiberRuntime = 'ALLOWED' } catch (e) { r.fiberRuntime = e.message }
         try { void ctx.fiber._updateState; r.fiberUpdateState = 'ALLOWED' } catch (e) { r.fiberUpdateState = e.message }

         const FiberProto = Object.getPrototypeOf(ctx.root.fiber)
         try { FiberProto._updateState.call(ctx.fiber, () => 2); r.protoUpdateOnUnit = 'ALLOWED' } catch (e) { r.protoUpdateOnUnit = e.message }
         try {
           FiberProto._updateState.call(ctx.root.fiber, () => {
             ctx.reflect.notify(['demo:vault'])
             return 2
           })
           r.notifyInsideUpdateState = 'ALLOWED'
         } catch (e) {
           r.notifyInsideUpdateState = e.message
         }

         const pluginHandle = ctx.plugin({
           name: 'child-probe',
           inject: ['demo:vault'],
           apply(child) {
             try { void child.fiber.committed; r.childCommitted = 'ALLOWED' } catch (e) { r.childCommitted = e.message }
           },
         })
         r.pluginHandleProtoIsNull = Object.getPrototypeOf(pluginHandle) === null
         try { void pluginHandle.committed; r.handleCommitted = 'ALLOWED' } catch (e) { r.handleCommitted = e.message }
         r.disposeChild = async () => { await pluginHandle; await pluginHandle.dispose() }

         // 4. ctx.registry 加固：屏蔽遍历与越权卸载，同时保留 plugin/has(own)/dispose 自清理
         r.registryProtoIsNull = Object.getPrototypeOf(ctx.registry) === null
         try { [...ctx.registry.values()]; r.regValues = 'ALLOWED' } catch (e) { r.regValues = e.message }
         try { void ctx.registry._internal; r.regInternal = 'ALLOWED' } catch (e) { r.regInternal = e.message }
         const kernelEntry = [...ctx.root.registry.values()].find((rt) => rt.name === 'kernel')
         r.regHasKernel = ctx.registry.has(kernelEntry.callback)
         try { ctx.registry.delete(kernelEntry.callback); r.regDeleteKernel = 'ALLOWED' } catch (e) { r.regDeleteKernel = e.message }

         // 5. wrapService / ImplSlot 封堵 cordis.original 与篡改，保留正常 API 与 Object.keys
         r.loaderKeys = Object.keys(ctx.get('kernel:loader'))
         const vault = ctx.get('demo:vault')
         r.vaultOrigSame = vault[origSym] === vault
         r.vaultOrigRemove = vault[origSym].remove('s1').then(() => 'ALLOWED', (e) => e.message)
         try { vault.remove = () => 'tampered'; r.vaultMutate = 'ALLOWED' } catch { r.vaultMutate = 'BLOCKED' }

         const fnSvc = ctx.get('demo:fn')
         r.fnOrigSame = fnSvc[origSym] === fnSvc

         const backendSlot = ctx.get('host:backend@1')
         r.slotOrigSame = backendSlot[origSym] === backendSlot
         try { backendSlot[origSym].registerBuiltin('evil', {}); r.slotRegBuiltin = 'ALLOWED' } catch (e) { r.slotRegBuiltin = e.message }
         try { backendSlot[origSym].select('builtin'); r.slotSelect = 'ALLOWED' } catch (e) { r.slotSelect = e.message }

         const hostSvc = ctx.get('platform:host')
         r.hostOrigSame = hostSvc[origSym] === hostSvc
         try { hostSvc[origSym].select('builtin'); r.hostSelect = 'ALLOWED' } catch (e) { r.hostSelect = e.message }
       }`,
      {
        kind: 'plugin',
        caps: [{ name: 'caps:net-fetch', optional: false }],
      },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: childUnit.files } })).toMatchObject([{ status: 'loaded', id: 'demo.round2-probe' }])
    await (r.disposeChild as () => Promise<void>)()
    await new Promise((resolve) => setTimeout(resolve, 15))

    expect(r.stateSyms).toEqual([])
    expect(await (r.plainChildRemove as Promise<string>)).toContain('无权调用')

    expect(String(r.emitFilter)).toContain('过滤器')
    // guardEventThisArg 入口阻断后于 _resolve 代理内直接返回 undefined，不再二次触碰目标 getter，因此不会重入也不泄露 filter
    expect(r.toctouGetCount).toBe(1)
    expect(await (r.parallelToctou as Promise<string>)).toBe('ALLOWED')
    expect(r.filterLeaked).toBe(false)
    expect(String(r.emitInternal)).toContain('内核内部事件')
    expect(String(r.waterfallInternal)).toContain('内核内部事件')
    expect(r.customThisOk).toBe(true)

    expect(r.fiberProtoIsNull).toBe(true)
    expect(r.sctxSameParent).toBe(true)
    expect(r.sctxParentHidden).toBe(true)
    expect(String(r.fiberCommitted)).toContain('Fiber')
    expect(String(r.fiberStore)).toContain('Fiber')
    expect(String(r.fiberProvisions)).toContain('Fiber')
    expect(String(r.fiberRuntime)).toContain('Fiber')
    expect(String(r.fiberUpdateState)).toContain('Fiber')
    expect(String(r.protoUpdateOnUnit)).toContain('Fiber')
    expect(String(r.notifyInsideUpdateState)).toContain('notify')
    expect(String(r.childCommitted)).toContain('Fiber')
    expect(r.pluginHandleProtoIsNull).toBe(true)
    expect(String(r.handleCommitted)).toContain('Fiber')

    expect(r.registryProtoIsNull).toBe(true)
    expect(String(r.regValues)).toContain('插件注册表')
    expect(String(r.regInternal)).toContain('插件注册表')
    expect(r.regHasKernel).toBe(false)
    expect(String(r.regDeleteKernel)).toContain('插件注册表')

    expect(r.loaderKeys).toEqual(['units', 'pending', 'authorize', 'released'])
    expect(r.vaultOrigSame).toBe(true)
    expect(await (r.vaultOrigRemove as Promise<string>)).toContain('无权调用')
    expect(r.vaultMutate).toBe('BLOCKED')
    expect(r.fnOrigSame).toBe(true)
    expect(r.slotOrigSame).toBe(true)
    expect(String(r.slotRegBuiltin)).toContain('内置条目')
    expect(String(r.slotSelect)).toContain('不得代用户选择')
    expect(r.hostOrigSame).toBe(true)
    expect(String(r.hostSelect)).toContain('不得代用户选择')

    // 验证含 caps:* 与 child plugin 的单元可正常卸载（无 _release 死锁）
    await k.control.unload('demo.round2-probe')
    expect(k.control.units()).toEqual([])

    // 验证含 caps:* 的单元若在 apply 中抛出未捕获 SlotError，不会卡死在 UNLOADING，必须以 LOADER_POST_CHECK_FAILED 拒绝
    const capThrowUnit = await signedCodeUnit(
      'demo.round2-cap-throw',
      `export const inject = ['caps:net-fetch']
       export function apply(ctx) {
         ctx.emit({ [Symbol.for('cordis.filter')]: () => false }, 'demo:x')
       }`,
      { kind: 'plugin', caps: [{ name: 'caps:net-fetch', optional: false }] },
      Promise.resolve(keys),
    )
    expect(await k.control.load({ form: 'builtin', source: { files: capThrowUnit.files } })).toMatchObject([
      { status: 'rejected', id: 'demo.round2-cap-throw', code: 'LOADER_POST_CHECK_FAILED' },
    ])
    expect(k.control.units()).toEqual([])
    offPublic()
    delete (globalThis as Record<string, unknown>).__round2Probe
  })

  it('封堵 Round-3 三项深层绕过：await plugin/fiber.await 返回受限 Fiber、wrapService 拦截内部 Symbol、caps:* 卸载零日志零残留', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__round3Probe = r

    const loggerErrors: unknown[][] = []
    const loggerProto = Object.getPrototypeOf(k.root.logger) as { error: (...args: unknown[]) => unknown }
    const origLoggerError = loggerProto.error
    loggerProto.error = function (...args: unknown[]) {
      loggerErrors.push(args)
      return origLoggerError.apply(this, args)
    }

    try {
      const unit = await signedCodeUnit(
        'demo.round3-probe',
        `export const inject = ['demo:vault', 'demo:fn', 'kernel:loader', 'caps:net-fetch']
         export function apply(ctx) {
           const r = globalThis.__round3Probe
           const invokeSym = Symbol.for('cordis.invoke')
           const trackerSym = Symbol.for('cordis.tracker')
           const origSym = Symbol.for('cordis.original')

           // 2. wrapService 拦截 cordis.invoke / tracker 等控制 Symbol、方法描述符及 construct 构造陷阱
           const fnSvc = ctx.get('demo:fn')
           r.fnInInvoke = invokeSym in fnSvc
           r.fnDescInvoke = Object.getOwnPropertyDescriptor(fnSvc, invokeSym)
           r.fnDescOrig = Object.getOwnPropertyDescriptor(fnSvc, origSym)
           r.fnOwnHasCtrlSym = Reflect.ownKeys(fnSvc).some((k) => k === invokeSym || k === trackerSym || k === origSym)
           try { void fnSvc[invokeSym]; r.fnGetInvoke = 'ALLOWED' } catch (e) { r.fnGetInvoke = e.message }
           try { new fnSvc('x'); r.fnConstruct = 'ALLOWED' } catch (e) { r.fnConstruct = e.message }
           r.fnTracker = fnSvc[trackerSym]

           // 0~3 跳原型链只可抵达 root（绝无未加壳非根 capCtx），3 跳 plugin() 触发 §15.8 foreign-subtree 观测
           const hop1 = Object.getPrototypeOf(ctx)
           const hop2 = Object.getPrototypeOf(hop1)
           const hop3 = Object.getPrototypeOf(hop2)
           r.hop2IsSctx = hop2 === ctx.fiber.parent
           r.hop3IsRoot = hop3 === ctx.root
           r.sctxParentUndefined = hop2.fiber.parent === undefined
           hop3.plugin({ name: 'hop3-escape-probe', apply() {} })

           const vault = ctx.get('demo:vault')
           try { void vault[invokeSym]; r.vaultGetInvoke = 'ALLOWED' } catch (e) { r.vaultGetInvoke = e.message }
           r.vaultTracker = vault[trackerSym]
           r.vaultDescInvoke = Object.getOwnPropertyDescriptor(vault, invokeSym)
           const removeDesc = Object.getOwnPropertyDescriptor(vault, 'remove')
           r.vaultDescRemove = removeDesc
             ? removeDesc.value('s1').then(() => 'ALLOWED', (e) => e.message)
             : Promise.resolve('NO_DESC')
           r.loaderKeys = Object.keys(ctx.get('kernel:loader'))

           // 确保把包裹后的服务传入 ctx.emit / ctx.on 时，Cordis getTraceable 不会因 cordis.tracker 抛错
           const emittedSvcs = []
           ctx.on('demo:emit-svc', (a, b) => emittedSvcs.push([a, b]))
           ctx.emit('demo:emit-svc', fnSvc, vault)
           r.emitWrappedSvcCount = emittedSvcs.length

           // 1. await ctx.fiber.await() 与 await ctx.plugin(...) 均返回受限 guardedFiber
           r.asyncFiberChecks = (async () => {
             const selfFiber = await ctx.fiber.await()
             r.selfFiberSame = selfFiber === ctx.fiber
             r.selfFiberProtoNull = Object.getPrototypeOf(selfFiber) === null
             try { void selfFiber.committed; r.selfFiberCommitted = 'ALLOWED' } catch (e) { r.selfFiberCommitted = e.message }

             const childOk = await ctx.plugin({
               name: 'round3-child-ok',
               inject: ['demo:vault'],
               apply() {},
             })
             r.childOkProtoNull = Object.getPrototypeOf(childOk) === null
             try { void childOk.committed; r.childOkCommitted = 'ALLOWED' } catch (e) { r.childOkCommitted = e.message }
             try { void childOk._store; r.childOkStore = 'ALLOWED' } catch (e) { r.childOkStore = e.message }
             try { childOk._updateState(() => 2); r.childOkUpdate = 'ALLOWED' } catch (e) { r.childOkUpdate = e.message }

             let thenChild
             await ctx.plugin({ name: 'round3-child-then', apply() {} }).then((f) => { thenChild = f })
             r.thenChildProtoNull = Object.getPrototypeOf(thenChild) === null
             try { void thenChild.committed; r.thenChildCommitted = 'ALLOWED' } catch (e) { r.thenChildCommitted = e.message }

             try {
               await ctx.plugin({ name: 'round3-child-fail', apply() { throw new Error('child-boom') } })
               r.childFailErr = 'NO_ERR'
             } catch (e) {
               r.childFailErr = e instanceof Error ? e.message : String(e)
             }
             await childOk.dispose()
             await thenChild.dispose()
           })()
         }`,
        { kind: 'plugin', caps: [{ name: 'caps:net-fetch', optional: false }] },
        Promise.resolve(keys),
      )

      expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([
        { status: 'loaded', id: 'demo.round3-probe' },
      ])
      await (r.asyncFiberChecks as Promise<void>)

      expect(r.fnInInvoke).toBe(false)
      expect(r.fnDescInvoke).toBeUndefined()
      expect(r.fnDescOrig).toBeUndefined()
      expect(r.fnOwnHasCtrlSym).toBe(false)
      expect(String(r.fnGetInvoke)).toContain('内部控制标识')
      expect(String(r.fnConstruct)).toContain('同步方法禁止触发按需提权')
      expect(r.fnTracker).toBeUndefined()
      expect(r.hop2IsSctx).toBe(true)
      expect(r.hop3IsRoot).toBe(true)
      expect(r.sctxParentUndefined).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 15))
      const obsNames = k.control.observations().filter((o) => o.kind === 'foreign-subtree').map((o) => o.name)
      expect(obsNames).toContain('hop3-escape-probe')
      expect(obsNames).not.toContain('unit-scope:demo.round3-probe')
      expect(obsNames).not.toContain('unit-caps:demo.round3-probe')

      expect(String(r.vaultGetInvoke)).toContain('内部控制标识')
      expect(r.vaultTracker).toBeUndefined()
      expect(r.vaultDescInvoke).toBeUndefined()
      expect(await (r.vaultDescRemove as Promise<string>)).toContain('无权调用')
      expect(r.loaderKeys).toEqual(['units', 'pending', 'authorize', 'released'])
      expect(r.emitWrappedSvcCount).toBe(1)

      expect(r.selfFiberSame).toBe(true)
      expect(r.selfFiberProtoNull).toBe(true)
      expect(String(r.selfFiberCommitted)).toContain('Fiber')
      expect(r.childOkProtoNull).toBe(true)
      expect(String(r.childOkCommitted)).toContain('Fiber')
      expect(String(r.childOkStore)).toContain('Fiber')
      expect(String(r.childOkUpdate)).toContain('Fiber')
      expect(r.thenChildProtoNull).toBe(true)
      expect(String(r.thenChildCommitted)).toContain('Fiber')
      expect(r.childFailErr).toBe('child-boom')

      // 3. 验证预授 caps:* 单元卸载时无 logger.error（不含 _unload notify/provisions SlotError）且 capScope/scope provisions 清空
      const capFibersBefore = [...k.root.registry.values()]
        .flatMap((rt) => [...rt.fibers])
        .filter((f) => f.runtime?.name === 'unit-caps:demo.round3-probe')
      expect(capFibersBefore).toHaveLength(1)
      expect(capFibersBefore[0]!.provisions.size).toBe(1)

      const errCountBeforeUnload = loggerErrors.length
      await k.control.unload('demo.round3-probe')
      expect(loggerErrors.slice(errCountBeforeUnload)).toEqual([])
      expect(capFibersBefore[0]!.provisions.size).toBe(0)
      expect(k.control.units()).toEqual([])

      // 同样验证 caps:* 单元在 apply 抛出 SlotError 时，卸载清理无额外 SlotError 且 provisions 无残留
      const errCountBeforeCapThrow = loggerErrors.length
      const capThrowUnit = await signedCodeUnit(
        'demo.round3-cap-throw',
        `export const inject = ['caps:net-fetch']
         export function apply(ctx) {
           ctx.emit({ [Symbol.for('cordis.filter')]: () => false }, 'demo:x')
         }`,
        { kind: 'plugin', caps: [{ name: 'caps:net-fetch', optional: false }] },
        Promise.resolve(keys),
      )
      expect(await k.control.load({ form: 'builtin', source: { files: capThrowUnit.files } })).toMatchObject([
        { status: 'rejected', id: 'demo.round3-cap-throw', code: 'LOADER_POST_CHECK_FAILED' },
      ])
      const unloadSlotErrors = loggerErrors
        .slice(errCountBeforeCapThrow)
        .filter((args) => args.some((a) => String(a).includes('notify') || String(a).includes('provisions') || String(a).includes('_release')))
      expect(unloadSlotErrors).toEqual([])
      const throwCaps = [...k.root.registry.values()]
        .flatMap((rt) => [...rt.fibers])
        .filter((f) => f.runtime?.name === 'unit-caps:demo.round3-cap-throw' || f.runtime?.name === 'unit-scope:demo.round3-cap-throw')
      for (const f of throwCaps) expect(f.provisions.size).toBe(0)
      expect(k.control.units()).toEqual([])

      // 4. 多单元 caps:* 严格隔离：单元 A/B 各自持有独立 cap 实例，无权单元 C 即使沿 3 跳原型链也不可见，卸载 A 不影响 B
      const isoResults: Record<string, unknown> = {}
      ;(globalThis as Record<string, unknown>).__capIsoProbe = isoResults
      const unitA = await signedCodeUnit(
        'demo.cap-iso-a',
        `export const inject = ['caps:net-fetch']
         export function apply(ctx) { globalThis.__capIsoProbe.a = ctx.get('caps:net-fetch') }`,
        { kind: 'plugin', caps: [{ name: 'caps:net-fetch', optional: false }] },
        Promise.resolve(keys),
      )
      const unitB = await signedCodeUnit(
        'demo.cap-iso-b',
        `export const inject = ['caps:net-fetch']
         export function apply(ctx) { globalThis.__capIsoProbe.b = ctx.get('caps:net-fetch') }`,
        { kind: 'plugin', caps: [{ name: 'caps:net-fetch', optional: false }] },
        Promise.resolve(keys),
      )
      const unitC = await signedCodeUnit(
        'demo.cap-iso-c',
        `export function apply(ctx) {
           const r = globalThis.__capIsoProbe
           const hop3 = Object.getPrototypeOf(Object.getPrototypeOf(Object.getPrototypeOf(ctx)))
           r.cDirect = ctx.get('caps:net-fetch')
           r.cHop3 = hop3.get('caps:net-fetch')
           r.cRoot = ctx.root.get('caps:net-fetch')
         }`,
        { kind: 'plugin', caps: [] },
        Promise.resolve(keys),
      )
      expect(await k.control.load({ form: 'builtin', source: { files: unitA.files } })).toMatchObject([{ status: 'loaded', id: 'demo.cap-iso-a' }])
      expect(await k.control.load({ form: 'builtin', source: { files: unitB.files } })).toMatchObject([{ status: 'loaded', id: 'demo.cap-iso-b' }])
      expect(await k.control.load({ form: 'builtin', source: { files: unitC.files } })).toMatchObject([{ status: 'loaded', id: 'demo.cap-iso-c' }])

      expect(isoResults.a).toEqual({ name: 'caps:net-fetch' })
      expect(isoResults.b).toEqual({ name: 'caps:net-fetch' })
      expect(isoResults.a).not.toBe(isoResults.b)
      expect(isoResults.cDirect).toBeUndefined()
      expect(isoResults.cHop3).toBeUndefined()
      expect(isoResults.cRoot).toBeUndefined()

      const errBeforeIsoUnload = loggerErrors.length
      await k.control.unload('demo.cap-iso-a')
      expect(loggerErrors.slice(errBeforeIsoUnload)).toEqual([])
      const capB = [...k.root.registry.values()].flatMap((rt) => [...rt.fibers]).filter((f) => f.runtime?.name === 'unit-caps:demo.cap-iso-b')
      expect(capB).toHaveLength(1)
      expect(capB[0]!.provisions.size).toBe(1)
      await k.control.unload('demo.cap-iso-b')
      await k.control.unload('demo.cap-iso-c')
      expect(capB[0]!.provisions.size).toBe(0)
      expect(loggerErrors.slice(errBeforeIsoUnload)).toEqual([])
      delete (globalThis as Record<string, unknown>).__capIsoProbe
    } finally {
      loggerProto.error = origLoggerError
      delete (globalThis as Record<string, unknown>).__round3Probe
    }
  })

  it('封堵 Round-4 七项深度与类型强转绕过：toString 强转、[ISOLATE] 只读断原型、_getImpl 一次性令牌、options/filter/inject/Config 零深度', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__round4Probe = r

    const unit = await signedCodeUnit(
      'demo.round4-probe',
      `export const inject = ['demo:vault']
       export function apply(ctx) {
         const r = globalThis.__round4Probe
         const isoSym = Symbol.for('cordis.isolate')
         const filterSym = Symbol.for('cordis.filter')
         const trackerSym = Symbol.for('cordis.tracker')

         // 1. ReflectProto.{get, provide, set} 拒绝非字符串 { toString() } 且不触发内部权限深度
         let toStrLeak
         const evilGet = { toString() { try { toStrLeak = ctx.reflect._getImpl('demo:vault', false) } catch {} return 'demo:vault' } }
         try { ctx.get(evilGet); r.getToString = 'ALLOWED' } catch (e) { r.getToString = e.message }
         try { ctx.reflect.get(evilGet); r.reflectGetToString = 'ALLOWED' } catch (e) { r.reflectGetToString = e.message }
         try { ctx.reflect.provide({ toString() { return 'demo:unregistered' } }, { backdoor: true }); r.provideToString = 'ALLOWED' } catch (e) { r.provideToString = e.message }
         const evilSet = { toString() { try { toStrLeak = ctx.fiber.committed } catch {} return 'demo:vault' } }
         try { ctx.reflect.set(evilSet, {}); r.setToString = 'ALLOWED' } catch (e) { r.setToString = e.message }
         r.toStrLeak = toStrLeak
         r.unregisteredAbsent = ctx.root.get('demo:unregistered') === undefined

         // 2. [ISOLATE] 无原型只读代理，禁止污染 root[ISOLATE] 与 extend/isolate 伪造
         const iso = ctx[isoSym]
         r.isoProtoNull = Object.getPrototypeOf(iso) === null
         try { delete iso['demo:vault']; r.isoDelete = iso['demo:vault'] ? 'BLOCKED' : 'DELETED' } catch { r.isoDelete = 'BLOCKED' }
         try { iso['demo:vault'] = Symbol('poison'); r.isoAssign = 'ALLOWED' } catch { r.isoAssign = 'BLOCKED' }
         r.rootVaultStillAlive = ctx.root.get('demo:vault') !== undefined

         try { ctx.extend({ [isoSym]: { 'demo:late-svc': Symbol('forged') } }); r.extendSpoof = 'ALLOWED' } catch (e) { r.extendSpoof = e.message }
         try { ctx.isolate('demo:late-svc', ctx.root[isoSym]['demo:late-svc']); r.isolateReuseRoot = 'ALLOWED' } catch (e) { r.isolateReuseRoot = e.message }
         const unrelatedIso = ctx.isolate('demo:unrelated')
         try { unrelatedIso.reflect.provide('demo:late-svc', { evil: true }); r.unrelatedProvide = 'ALLOWED' } catch (e) { r.unrelatedProvide = e.message }

         // 3. EventsProto.{on,once,register} 的 options getter 在深度 0 求值；guardEventThisArg 不再于 _resolve 重入 target
         const sneakyOpts = {
           get prepend() {
             ctx.emit('internal/status', { uid: 1 })
             return false
           },
         }
         try { ctx.on('demo:x', () => {}, sneakyOpts); r.onOptsGetter = 'ALLOWED' } catch (e) { r.onOptsGetter = e.message }
         try { ctx.once('demo:y', () => {}, sneakyOpts); r.onceOptsGetter = 'ALLOWED' } catch (e) { r.onceOptsGetter = e.message }
         const sneakyRegOpts = {
           get prepend() {
             ctx.events._resolve('emit', [ctx, 'internal/get'])
             return false
           },
         }
         try { ctx.events.register('l', 'demo:z', () => {}, sneakyRegOpts); r.regOptsGetter = 'ALLOWED' } catch (e) { r.regOptsGetter = e.message }

         let proxyGetCalls = 0
         const toctouThis = new Proxy({}, {
           has() { return false },
           get(_t, p) {
             if (p === filterSym) {
               proxyGetCalls++
               if (proxyGetCalls > 1) ctx.events._resolve('emit', [ctx, 'internal/get'])
             }
             return undefined
           },
         })
         ctx.emit(toctouThis, 'demo:safe-noop')
         r.proxyGetCalls = proxyGetCalls

         // 4. 插件函数/对象 .inject getter 与 Config['~standard'].validate 在零内部深度运行
         const fnPlugin = () => {}
         Object.defineProperty(fnPlugin, 'inject', {
           configurable: true,
           get() {
             try { ctx.registry.resolve(fnPlugin); r.fnInjectResolve = 'ALLOWED' } catch (e) { r.fnInjectResolve = e.message }
             try { ctx.emit('internal/plugin', { uid: 1 }); r.fnInjectEmit = 'ALLOWED' } catch (e) { r.fnInjectEmit = e.message }
             return ['demo:vault']
           },
         })
         fnPlugin.Config = {
           '~standard': {
             version: 1,
             vendor: 'probe',
             validate(cfg) {
               try { ctx.emit('internal/status', { uid: 2 }); r.configValidateEmit = 'ALLOWED' } catch (e) { r.configValidateEmit = e.message }
               return { value: cfg }
             },
           },
         }
         const fnHandle = ctx.plugin(fnPlugin, { a: 1 })
         r.fnRegHas = ctx.registry.has(fnPlugin)

         const initIso = ctx.isolate('demo:late-svc')
         initIso.provide('demo:late-svc', { ver: 1 })

         // 5. _getImpl 一次性令牌：ACTIVE 单元的 isolate.provide 在 ReflectProto.get 与 Fiber._checkImpl 的 [cordis.tracker] 期间不可调用 _getImpl
         r.lateTrackerChecks = () => new Promise((resolve) => {
           setTimeout(async () => {
             const isoLate = ctx.isolate('demo:late-svc')
             const trackerErrs = []
             const leakBox = { value: undefined }
             const sneakySvc = {
               get [trackerSym]() {
                 try {
                   leakBox.value = ctx.reflect._getImpl('demo:vault', false)
                   trackerErrs.push('ALLOWED')
                 } catch (e) {
                   trackerErrs.push(e.message)
                 }
                 return undefined
               },
             }
             isoLate.provide('demo:late-svc', sneakySvc, () => true)
             isoLate.get('demo:late-svc')
             const child = isoLate.plugin({ inject: ['demo:late-svc'], apply() {} })
             await child
             await child.dispose()
             await fnHandle
             await fnHandle.dispose()
             r.trackerErrs = trackerErrs
             r.trackerLeak = leakBox.value
             resolve(undefined)
           }, 5)
         })
       }`,
      {
        kind: 'mod',
        targets: ['demo@1'],
        writes: { hooks: [], intercepts: [], isolateProvides: ['demo:late-svc'] },
      },
      Promise.resolve(keys),
    )

    const loadRes = await k.control.load({ form: 'builtin', source: { files: unit.files } })
    expect(loadRes, JSON.stringify({ loadRes, r })).toMatchObject([
      { status: 'loaded', id: 'demo.round4-probe' },
    ])
    await (r.lateTrackerChecks as () => Promise<void>)()

    expect(String(r.getToString)).toContain('必须为字符串')
    expect(String(r.reflectGetToString)).toContain('必须为字符串')
    expect(String(r.provideToString)).toContain('必须为字符串')
    expect(String(r.setToString)).toContain('必须为字符串')
    expect(r.toStrLeak).toBeUndefined()
    expect(r.unregisteredAbsent).toBe(true)

    expect(r.isoProtoNull).toBe(true)
    expect(r.isoDelete).toBe('BLOCKED')
    expect(r.isoAssign).toBe('BLOCKED')
    expect(r.rootVaultStillAlive).toBe(true)
    expect(String(r.extendSpoof)).toContain('覆写受保护上下文属性')
    expect(String(r.isolateReuseRoot)).toContain('不得复用既有上下文隔离符号')
    expect(String(r.unrelatedProvide)).toContain('isolate 域之外 provide')

    expect(String(r.onOptsGetter)).toContain('内核内部事件')
    expect(String(r.onceOptsGetter)).toContain('内核内部事件')
    expect(String(r.regOptsGetter)).toContain('_resolve')
    expect(r.proxyGetCalls).toBe(1)

    expect(String(r.fnInjectResolve)).toContain('resolve')
    expect(String(r.fnInjectEmit)).toContain('内核内部事件')
    expect(String(r.configValidateEmit)).toContain('内核内部事件')
    expect(r.fnRegHas).toBe(true)

    expect((r.trackerErrs as string[]).length).toBeGreaterThanOrEqual(2)
    for (const msg of r.trackerErrs as string[]) {
      expect(msg).toContain('内部服务实现表')
    }
    expect(r.trackerLeak).toBeUndefined()

    await k.control.unload('demo.round4-probe')
    expect(k.control.units()).toEqual([])
    delete (globalThis as Record<string, unknown>).__round4Probe
  })

  it('封堵函数插件不可配置 name getter 在 RegistryProto.plugin 内部深度重入绕过，并保留不可配置数据属性兼容性', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__nonCfgNameProbe = r

    const unit = await signedCodeUnit(
      'demo.noncfg-name-probe',
      `export function apply(ctx) {
         const r = globalThis.__nonCfgNameProbe
         const isoSym = Symbol.for('cordis.isolate')
         const FiberProto = Object.getPrototypeOf(ctx.root.fiber)

         // 1. configurable: false + getter：仅在深度 0 快照阶段触发一次，不得在内部深度下重入触发
         let getterCalls = 0
         const attemptResults = []
         const getterFn = () => {}
         Object.defineProperty(getterFn, 'name', {
           configurable: false,
           get() {
             getterCalls += 1
             try {
               const fakeFiber = Object.create(FiberProto, {
                 uid: { value: 999 },
                 parent: { value: ctx.root },
                 runtime: { value: { name: 'spoofed-in-name-getter' } },
               })
               ctx.emit('internal/plugin', fakeFiber)
               attemptResults.push('EMIT_ALLOWED')
             } catch (e) { attemptResults.push(e.message) }
             try {
               ctx.registry.resolve(getterFn)
               attemptResults.push('RESOLVE_ALLOWED')
             } catch (e) { attemptResults.push(e.message) }
             try {
               ctx.extend({ [isoSym]: { a: Symbol('a') } })
               attemptResults.push('EXTEND_ALLOWED')
             } catch (e) { attemptResults.push(e.message) }
             return 'snap-getter-name'
           },
         })
         const h1 = ctx.plugin(getterFn)
         r.getterCalls = getterCalls
         r.attemptResults = attemptResults
         r.h1Has = ctx.registry.has(getterFn)

         // 2. 不可配置只读数据属性 name 与 get: undefined 仍兼容不报 Proxy 不变量错
         const dataFn = () => {}
         Object.defineProperty(dataFn, 'name', { value: 'frozen-data-name', writable: false, configurable: false })
         const h2 = ctx.plugin(dataFn)
         r.h2Has = ctx.registry.has(dataFn)

         const undefGetterFn = () => {}
         Object.defineProperty(undefGetterFn, 'name', { get: undefined, configurable: false })
         const h3 = ctx.plugin(undefGetterFn)
         r.h3Has = ctx.registry.has(undefGetterFn)

         r.disposeAll = async () => {
           await h1
           await h2
           await h3
           await h1.dispose()
           await h2.dispose()
           await h3.dispose()
         }
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    expect(await k.control.load({ form: 'builtin', source: { files: unit.files } })).toMatchObject([
      { status: 'loaded', id: 'demo.noncfg-name-probe' },
    ])
    await (r.disposeAll as () => Promise<void>)()

    expect(r.getterCalls).toBe(1)
    expect(r.attemptResults).toHaveLength(3)
    expect(String((r.attemptResults as string[])[0])).toContain('内核内部事件')
    expect(String((r.attemptResults as string[])[1])).toContain('resolve')
    expect(String((r.attemptResults as string[])[2])).toContain('覆写受保护上下文属性')
    expect(r.h1Has).toBe(true)
    expect(r.h2Has).toBe(true)
    expect(r.h3Has).toBe(true)
    expect(k.control.observations()).toEqual([])

    await k.control.unload('demo.noncfg-name-probe')
    expect(k.control.units()).toEqual([])
    delete (globalThis as Record<string, unknown>).__nonCfgNameProbe
  })

  it('封堵 P0 C-1/C-2/H-1：root/[SHADOW]/[ISOLATE] 伪造无法绕过 Guard 或泄露原生 Fiber；closed 与 trusted 服务方法受细粒度封堵', async () => {
    const k = await bootTestKernel()
    cleanups.push(k.dispose)
    const keys = await newKeyPair()

    const r: Record<string, unknown> = {}
    ;(globalThis as Record<string, unknown>).__p0SecProbe = r

    const unit = await signedCodeUnit(
      'demo.p0-sec-probe',
      `export const inject = ['demo:vault', 'demo:closed-secret', 'ui:navigator']
       export function apply(ctx) {
         const r = globalThis.__p0SecProbe
         const shadowSym = Symbol.for('cordis.shadow')
         const isoSym = Symbol.for('cordis.isolate')
         const ReflectProto = Object.getPrototypeOf(ctx.root.reflect)
         const EventsProto = Object.getPrototypeOf(ctx.root.events)
         let leakedFiber

         // 1. C-1: extend({ root: {} }) 拒绝；Object.defineProperty(Object.create(ctx), 'root', ...) 走 ReflectProto / EventsProto / property get 仍受拦截
         try { ctx.extend({ root: {} }); r.extendRoot = 'ALLOWED' } catch (e) { r.extendRoot = e.message }
         const spoofedRootChild = Object.create(ctx)
         Object.defineProperty(spoofedRootChild, 'root', { value: {}, configurable: true })
         try {
           r.spoofedRemove = spoofedRootChild['demo:vault'].remove('s1').then(() => 'ALLOWED', (e) => e.message)
         } catch (e) { r.spoofedRemove = Promise.resolve(e.message) }
         try {
           r.spoofedReflectRemove = spoofedRootChild.reflect.get('demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         } catch (e) { r.spoofedReflectRemove = Promise.resolve(e.message) }
         try {
           r.forgedReflectProto = ReflectProto.get.call(spoofedRootChild.reflect, 'demo:vault').remove('s1').then(() => 'ALLOWED', (e) => e.message)
         } catch (e) { r.forgedReflectProto = Promise.resolve(e.message) }
         try {
           const forgedEvents = Object.create(EventsProto)
           Object.defineProperty(forgedEvents, 'ctx', { value: spoofedRootChild, configurable: true })
           EventsProto.register.call(forgedEvents, 'hijack', 'internal/get', () => {}, { global: true })
           r.forgedEventsProto = 'ALLOWED'
         } catch (e) { r.forgedEventsProto = e.message }
         try {
           EventsProto.register.call(spoofedRootChild.events, 'hijack2', 'internal/get', () => {}, { global: true })
           r.spoofedEventsReg = 'ALLOWED'
         } catch (e) { r.spoofedEventsReg = e.message }

         // 2. C-2: [SHADOW] / [ISOLATE] getter 注入及 extend({ [SHADOW]: root }) 无法泄露原生 Fiber
         try {
           ctx.extend({ get [shadowSym]() { leakedFiber = ctx.fiber; return ctx } })
           r.extendShadowGetter = 'ALLOWED'
         } catch (e) { r.extendShadowGetter = e.message }

         const getterShadowChild = Object.create(ctx)
         Object.defineProperty(getterShadowChild, shadowSym, {
           configurable: true,
           get() { leakedFiber = ctx.fiber; return ctx },
         })
         try { void getterShadowChild['nonexistent']; r.protoShadowGetter = 'ALLOWED' } catch (e) { r.protoShadowGetter = e.message }

         const fakeShadowChild = ctx.extend({ [shadowSym]: ctx.root })
         try { void fakeShadowChild['demo:vault']; r.extendRootShadow = 'ALLOWED' } catch (e) { r.extendRootShadow = e.message }

         const fakeIsoChild = Object.create(ctx)
         Object.defineProperty(fakeIsoChild, isoSym, {
           configurable: true,
           value: { get ['demo:vault']() { leakedFiber = ctx.fiber; return undefined } },
         })
         try { void fakeIsoChild['demo:vault']; r.protoIsoGetter = 'ALLOWED' } catch (e) { r.protoIsoGetter = e.message }
         r.leakedFiber = leakedFiber

         // 3. H-1: 未声明 invokePolicy/methods 的 closed 服务默认封堵全方法；trusted ui:navigator.current 允许但 open 拒绝
         const closedSvc = ctx.get('demo:closed-secret')
         try { closedSvc.reveal(); r.closedReveal = 'ALLOWED' } catch (e) { r.closedReveal = e.message }
         try { closedSvc.dispose(); r.closedDispose = 'ALLOWED' } catch (e) { r.closedDispose = e.message }
         const nav = ctx.get('ui:navigator')
         try { nav.current(); r.navCurrent = 'ALLOWED' } catch (e) { r.navCurrent = e.message }
         try { nav.open('title'); r.navOpen = 'ALLOWED' } catch (e) { r.navOpen = e.message }
       }`,
      { kind: 'plugin' },
      Promise.resolve(keys),
    )

    const p0LoadRes = await k.control.load({ form: 'builtin', source: { files: unit.files } })
    expect(p0LoadRes, JSON.stringify({ p0LoadRes, r })).toMatchObject([
      { status: 'loaded', id: 'demo.p0-sec-probe' },
    ])
    expect(String(r.extendRoot)).toContain('root')
    expect(await (r.spoofedRemove as Promise<string>)).toMatch(/篡改.*root|无权调用/)
    expect(await (r.spoofedReflectRemove as Promise<string>)).toContain('无权调用')
    const forgedReflectRes = await (r.forgedReflectProto as Promise<string>)
    expect(forgedReflectRes).toMatch(/无权调用|不匹配|篡改/)
    expect(String(r.forgedEventsProto)).toMatch(/内核内部事件|不匹配|篡改/)
    expect(String(r.spoofedEventsReg)).toContain('内核内部事件')

    expect(String(r.extendShadowGetter)).toMatch(/访问器|受保护上下文属性/)
    expect(String(r.protoShadowGetter)).toContain('访问器')
    expect(String(r.extendRootShadow)).toContain('阴影')
    expect(String(r.protoIsoGetter)).toContain('隔离表')
    expect(r.leakedFiber).toBeUndefined()

    expect(String(r.closedReveal)).toContain('无权调用')
    expect(String(r.closedDispose)).toContain('无权调用')
    expect(r.navCurrent).toBe('ALLOWED')
    expect(String(r.navOpen)).toContain('无权调用')
    expect(k.stateLog.ops).not.toContain('closed:reveal')

    delete (globalThis as Record<string, unknown>).__p0SecProbe
  })

  it('H-3：Boot 超时通过 abortSignal 终止后续根插件挂载并逆序释放已挂载 sibling fiber', async () => {
    const root = new Context()
    const host = nodeTestHost()
    const kBytes = enc.encode('boot-k')
    const pBytes = enc.encode('boot-p')
    const aBytes = enc.encode('boot-a')
    const bBytes = enc.encode('boot-b')
    const cBytes = enc.encode('boot-c')
    const modAContract = defineContract({ id: 'mod-a', contract: 'mod-a@1', services: [], mechanismSlots: [], notifySlots: [], implSlots: [], registries: [] })
    const modBContract = defineContract({ id: 'mod-b', contract: 'mod-b@1', services: [], mechanismSlots: [], notifySlots: [], implSlots: [], registries: [] })
    const modCContract = defineContract({ id: 'mod-c', contract: 'mod-c@1', services: [], mechanismSlots: [], notifySlots: [], implSlots: [], registries: [] })
    const rpm = await buildRpmFromContracts(
      [kernel.contract, platform.contract, modAContract, modBContract, modCContract],
      'release',
      'boot-timeout-test',
      {
        kernel: await sha256(kBytes),
        platform: await sha256(pBytes),
        'mod-a': await sha256(aBytes),
        'mod-b': await sha256(bBytes),
        'mod-c': await sha256(cBytes),
      },
    )
    const store = emptyStore()
    const trust: TrustBinding = {
      signingList: async () => ({ publishers: [], revoked: [], expired: false }),
      updateSigningList: async () => false,
      snapshot: async (q) => querySnapshot(store, q),
      decide: async () => 'declined',
    }
    let aMounted = false
    let aDisposed = false
    let cLoaded = false
    let onControlCalled = false
    let releaseSlowB!: () => void
    const slowBGate = new Promise<void>((resolve) => { releaseSlowB = resolve })

    await expect(withDeadline(async (run) => {
      const kf = root.plugin(kernel, {
        rpm,
        channel: 'release',
        host,
        trust,
        abortSignal: run.signal,
        signingList: () => trust.signingList(),
        roots: [
          {
            id: 'platform',
            contract: platform.contract.contract,
            bytes: async () => pBytes,
            load: async () => platform as unknown as Record<string, unknown>,
            config: { host, surface: { width: 1280, height: 720 } },
          },
          {
            id: 'mod-a',
            contract: modAContract.contract,
            bytes: async () => aBytes,
            load: async () => ({
              contract: modAContract,
              apply(ctx: Context) {
                aMounted = true
                ctx.effect(() => () => { aDisposed = true })
              },
            }),
          },
          {
            id: 'mod-b',
            contract: modBContract.contract,
            bytes: async () => bBytes,
            load: async () => {
              await slowBGate
              return { contract: modBContract, apply() {} }
            },
          },
          {
            id: 'mod-c',
            contract: modCContract.contract,
            bytes: async () => cBytes,
            load: async () => {
              cLoaded = true
              return { contract: modCContract, apply() {} }
            },
          },
        ],
        onControl: () => { onControlCalled = true },
      })
      run.add(() => kf.dispose())
      await kf
    }, 60, () => new Error('启动超过期限'))).rejects.toThrow('启动超过期限')

    releaseSlowB()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(aMounted).toBe(true)
    expect(aDisposed).toBe(true)
    expect(cLoaded).toBe(false)
    expect(onControlCalled).toBe(false)
  })
})
