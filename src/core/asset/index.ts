// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Asset 根插件入口（设计文稿 §19，附录 D Q35／Q45／Q50／Q56／Q57，doc-v1.45.0）。
// 不 import cordis（D5）；六个服务均为函数形态（§19.9），经调用方追踪拿到调用方，句柄随其 effect 自动释放。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl, MechanismSlotDecl } from '../../shared/contract-decl'
import { callableService } from '../../shared/callable'
import { sha256 } from '../../shared/hash'
import type { PerformanceTier } from '../../shared/perf-tier'
import { BUILTIN_DECODERS, builtinBudget, builtinCache, exactResolver, packFetcher } from './builtins'
import { MEDIA_DECODERS, copyTexture, fontSubsetProducer, hcaProducer } from './media'
import { IsolatedMedia } from './isolated'
import {
  AssetError, AssetPipeline, type AcquireOptions, type AssetHandle, type AssetSource, type BudgetPolicy, type CachePolicy,
  type Decoder, type DecodingPlan, type DecodingQuery, type Fetcher, type PathQuery, type Resolver, type VariantProducer,
} from './pipeline'
import { notify } from '../../shared/notify'

export { contract }
export type {
  AcquireOptions, AssetAs, AssetHandle, AssetSource, AssetVariant, BudgetPolicy, CacheItem, CachePolicy, Decoder, DecodeContext,
  DecodingPlan, DecodingQuery, Fetcher, PathQuery, Pcm, ProduceContext, ProduceInput, Resolver, SourceLayer, VariantProducer,
} from './pipeline'
export { AssetError, isVpath, variantPath } from './pipeline'

declare module 'cordis' {
  interface Events {
    'asset:on-invalidate'(payload: { readonly vpaths: readonly string[] }): void
  }
}

/** 本插件用到的 Kernel 服务形状：只经 Cordis 取得，不 import Kernel（L2、L3）。 */
interface UnitInfo { id: string; version: string; kind: string }
interface LoaderService { units(): UnitInfo[] }
interface UnitFilesService { read(unitId: string, path: string): Promise<Uint8Array>; files(unitId: string): string[] }
/** 本插件用到的 Platform 服务形状（§18 Platform 包内地址重定向契约 ②）；Platform 排在 Asset 之后装载，故不声明依赖、调用时再取。 */
interface PlatformHost { resolveAssetUrl(query: { vpath: string; as: string; source: AssetSource }): AssetSource; language?(): string }
interface LanguageRuntime { language(): string; subscribe(listener: (language: string) => void): () => void }

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}
const mechDecl = (name: string): MechanismSlotDecl => {
  const d = contract.mechanismSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记机制插槽：${name}`)
  return d
}

export const name = 'asset'
export const inject = ['kernel:loader', 'kernel:unit-files']

export function apply(ctx: Context): void {
  const loader = () => ctx.get('kernel:loader') as LoaderService | undefined
  const auth = () => loader() as WriteAuthorizer | undefined
  let pipeline!: AssetPipeline
  const implementationChanged = () => pipeline?.invalidateImplementations()

  const resolvers = new ImplSlot<Resolver>(implDecl('asset:resolver@1'), auth, implementationChanged)
  resolvers.registerBuiltin('exact', exactResolver)
  const fetchers = new ImplSlot<Fetcher>(implDecl('asset:fetcher@1'), auth, implementationChanged)
  const versionOf = (id: string) => loader()?.units().find((u) => u.id === id)?.version
  fetchers.registerBuiltin('pack', packFetcher(() => ctx.get('kernel:unit-files') as UnitFilesService | undefined, versionOf))
  const budgets = new ImplSlot<BudgetPolicy>(implDecl('asset:budget-policy@1'), auth, implementationChanged)
  budgets.registerBuiltin('builtin', builtinBudget)
  const decoders = new ImplSlot<Decoder>(implDecl('asset:decoder@1'), auth, implementationChanged)
  for (const [n, d] of Object.entries({ ...BUILTIN_DECODERS, ...MEDIA_DECODERS })) decoders.registerBuiltin(n, d)
  const caches = new ImplSlot<CachePolicy>(implDecl('asset:cache-policy@1'), auth, implementationChanged)
  caches.registerBuiltin('builtin', builtinCache)
  const variants = new ImplSlot<VariantProducer>(implDecl('asset:variant-producer@1'), auth, implementationChanged)
  // 内置 hca-pcm 与 font-subset（Q56／Q57）：隔离环境里的常驻会话，空闲 60 秒即销毁
  const media = new IsolatedMedia()
  variants.registerBuiltin('hca-pcm', hcaProducer(media, (vpath, size) => {
    const over = budgets.current()?.impl.check(Object.freeze({ vpath, stage: 'decoded' as const, size }))
    if (over !== undefined) throw new AssetError('budget', `${vpath} 超出预算：${over}`)
  }))
  variants.registerBuiltin('font-subset', fontSubsetProducer(media))
  ctx.effect(() => () => media.dispose())

  const resolvePath = new MechanismSlot<PathQuery, AssetSource[]>(mechDecl('asset:resolve-path'), auth, implementationChanged)
  const resolveSourceOrder = new MechanismSlot<AssetSource[], AssetSource[]>(mechDecl('asset:resolve-source-order'), auth, implementationChanged)
  const resolveDecoding = new MechanismSlot<DecodingQuery, DecodingPlan>(mechDecl('asset:resolve-decoding'), auth, implementationChanged)

  pipeline = new AssetPipeline({
    resolver: () => resolvers.current()?.impl,
    fetcher: (scheme) => fetchers.get(scheme),
    decoder: (n) => decoders.get(n),
    producer: (n) => variants.get(n),
    budget: () => budgets.current()?.impl,
    cache: () => caches.current()?.impl,
    resolvePath, resolveSourceOrder, resolveDecoding,
    redirect: (query) => {
      const host = ctx.get('platform:host') as PlatformHost | undefined
      return host && typeof host.resolveAssetUrl === 'function' ? host.resolveAssetUrl(query) : query.source
    },
    hash: (bytes) => sha256(bytes),
    environment: () => {
      const language = ctx.get('i18n:runtime') as LanguageRuntime | undefined
      const host = ctx.get('platform:host') as PlatformHost | undefined
      const performance = ctx.get('perf:tier') as PerformanceTier | undefined
      return { language: language?.language() ?? host?.language?.() ?? 'und', tier: performance?.current() ?? 'unknown' }
    },
    copyTexture,
    emit: (payload) => notify(ctx, 'asset:on-invalidate', payload),
  })

  // 来源栈（Q45）：内置资源包在根插件之后最先装载，自然位于最底（A2）；只有资源包进入来源栈（§19.10）
  // 语言运行时反向消费 Asset，故仅在子作用域软订阅，不能把它列为根插件硬依赖。
  ctx.inject(['i18n:runtime'], (scope) => {
    const language = scope.get('i18n:runtime') as LanguageRuntime
    pipeline.resetEnvironment()
    scope.effect(() => language.subscribe(() => pipeline.resetEnvironment()))
    scope.effect(() => () => pipeline.resetEnvironment())
  })

  const push = (info: UnitInfo) => {
    if (info.kind !== 'resourcepack') return
    const files = ctx.get('kernel:unit-files') as UnitFilesService | undefined
    if (files) pipeline.pushLayer(info.id, info.version, files.files(info.id))
  }
  for (const info of loader()?.units() ?? []) push(info)
  ctx.on('kernel:on-unit-loaded', (info) => { pipeline.touch(); push(info) })
  ctx.on('kernel:on-unit-unloaded', (info) => {
    pipeline.touch()
    if (info.kind === 'resourcepack') pipeline.removeLayer(info.id)
  })
  // 重定向规则或生效宿主后端变化：保守清空缓存（契约 ⑤）
  ctx.on('platform:on-asset-url-change', () => pipeline.resetRedirects())

  ctx.provide('asset:resolver@1', resolvers)
  ctx.provide('asset:fetcher@1', fetchers)
  ctx.provide('asset:budget-policy@1', budgets)
  ctx.provide('asset:decoder@1', decoders)
  ctx.provide('asset:cache-policy@1', caches)
  ctx.provide('asset:variant-producer@1', variants)
  ctx.provide('asset:resolve-path', resolvePath)
  ctx.provide('asset:resolve-source-order', resolveSourceOrder)
  ctx.provide('asset:resolve-decoding', resolveDecoding)

  ctx.provide('asset:acquire', callableService((caller, vpath: string, opts: AcquireOptions) => pipeline.acquire(caller, vpath, opts)))
  ctx.provide('asset:release', callableService((_caller, handle: AssetHandle) => pipeline.release(handle)))
  ctx.provide('asset:exists', callableService((_caller, vpath: string) => pipeline.exists(vpath)))
  ctx.provide('asset:list', callableService((_caller, prefix: string) => pipeline.list(prefix)))
  ctx.provide('asset:fingerprint', callableService((_caller, vpath: string) => pipeline.fingerprint(vpath)))
  ctx.provide('asset:invalidate', callableService((_caller, target: string) => pipeline.invalidate(target)))
}
