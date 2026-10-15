// 外壳的启动校验器（设计文稿 §15.6 信任锚链条、TBD 1，doc-v1.5.1）。
//
// 产物内嵌常量（BUILD_CHANNEL、MANIFEST_HASH）→ 核验 rpm.json → 核验 Kernel 入口 → 交给 Kernel 用 judge
// 核验其余根插件。任一不符即拒绝启动，不加载任何根插件。
// 这里是全工程唯一判断运行环境的地方（R4、TBD 10 H1），也是唯一 import cordis 的地方（D5）。
import { Context } from 'cordis'
import { MANIFEST_HASH } from 'virtual:mr-build'
import { computeManifestHash, isRpmShape, type BuildChannel, type Rpm } from '../shared/rpm'
import { sha256 } from '../shared/hash'
import type { RejectCode } from '../shared/codes'
import type { HostBackend } from '../shared/host-types'
import type { TrustBinding } from '../shared/trust-types'
import type { KernelConfig, KernelControl, RootModuleRef } from '../core/kernel/index'

declare const __MR_BUILD_CHANNEL__: BuildChannel
declare const __MR_TRUST_ORIGIN__: string
declare const __MR_TRUST_PAGE__: string

export class BootRefused extends Error {
  constructor(readonly code: RejectCode, detail: string) {
    super(`拒绝启动：${code}（${detail}）`)
    this.name = 'BootRefused'
  }
}

const setState = (state: string) => {
  document.documentElement.dataset.mrBoot = state
}

function coreUrl(id: string): string {
  return import.meta.env.DEV ? `/src/core/${id}/index.ts` : new URL(`core/${id}.js`, document.baseURI).href
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new BootRefused('GUARD_INDETERMINATE', `读取失败：${url}`)
  return new Uint8Array(await res.arrayBuffer())
}

async function selectHost(): Promise<{ host: HostBackend; trust: TrustBinding }> {
  // 全工程唯一判断运行环境之处；Tauri 宿主在 src/host/tauri/ 落地后于此分派
  const { createWebHost } = await import('../host/web/backend')
  const { connectTrustFrame } = await import('../host/web/trust-binding')
  const frame = await connectTrustFrame(__MR_TRUST_PAGE__, __MR_TRUST_ORIGIN__)
  return { host: createWebHost(), trust: frame.binding }
}

export async function boot(): Promise<KernelControl> {
  setState('verifying')
  const raw: unknown = await fetch(new URL('rpm.json', document.baseURI), { cache: 'no-store' }).then((r) => r.json())
  if (!isRpmShape(raw)) throw new BootRefused('GUARD_INDETERMINATE', 'rpm.json 形状不合格')
  const rpm: Rpm = raw
  if (rpm.buildChannel !== __MR_BUILD_CHANNEL__) throw new BootRefused('GUARD_RPM_HASH_MISMATCH', 'buildChannel 与产物常量不符')
  if (rpm.manifestHash !== MANIFEST_HASH || (await computeManifestHash(rpm)) !== MANIFEST_HASH) {
    throw new BootRefused('GUARD_RPM_HASH_MISMATCH', 'manifestHash 与产物常量不符')
  }
  const kernelEntry = rpm.rootPlugins.find((p) => p.id === 'kernel')
  if (!kernelEntry) throw new BootRefused('GUARD_INDETERMINATE', 'RPM 缺少 Kernel')
  if ((await sha256(await fetchBytes(coreUrl('kernel')))) !== kernelEntry.entryHash) {
    throw new BootRefused('GUARD_ROOT_ENTRY_MISMATCH', 'Kernel 入口哈希不符')
  }
  const kernel = (await import(/* @vite-ignore */ coreUrl('kernel'))) as Record<string, unknown>

  const { host, trust } = await selectHost()
  const roots: RootModuleRef[] = rpm.rootPlugins
    .filter((p) => p.id !== 'kernel')
    .map((p) => ({
      id: p.id,
      contract: p.contract,
      bytes: () => fetchBytes(coreUrl(p.id)),
      load: () => import(/* @vite-ignore */ coreUrl(p.id)) as Promise<Record<string, unknown>>,
      ...(p.id === 'platform' ? { config: { host } } : {}),
    }))

  setState('loading')
  const root = new Context()
  let control: KernelControl | undefined
  const config: KernelConfig = {
    rpm, channel: __MR_BUILD_CHANNEL__, host, trust,
    // 根公钥由开发者提供前没有可核验的官方清单（TBD 18 J4）：所有已签名单元都按清单外处理
    signingList: () => ({ publishers: [], revoked: [], expired: false }),
    roots,
    onControl: (c) => {
      control = c
    },
  }
  await root.plugin(kernel as never, config as never)
  if (!control) throw new BootRefused('GUARD_INDETERMINATE', 'Kernel 未交出控制面')
  setState('ready')
  return control
}

boot().catch((e: unknown) => {
  const code = e instanceof BootRefused ? e.code : (e as { code?: string })?.code ?? 'GUARD_INDETERMINATE'
  setState(`refused:${code}`)
  console.error(e)
})
