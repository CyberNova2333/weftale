// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 外壳的启动校验器（设计文稿 §15.6 信任锚链条、TBD 1，doc-v1.5.1）。
//
// 产物内嵌常量（BUILD_CHANNEL、MANIFEST_HASH）→ 核验 rpm.json → 核验 Kernel 入口 → 交给 Kernel 用 judge
// 核验其余根插件。任一不符即拒绝启动，不加载任何根插件。
// 这里是全工程唯一判断运行环境的地方（R4、TBD 10 H1），也是唯一 import cordis 的地方（D5）。
import { Context } from 'cordis'
import { MANIFEST_HASH, frameworkVersion } from 'virtual:adv-build'
import { computeManifestHash, isRpmShape, type BuildChannel, type Rpm } from '../shared/rpm'
import { sha256 } from '../shared/hash'
import { fromBase64 } from '../shared/bytes'
import type { AuthorControl } from '../core/author/index'
import type { RejectCode } from '../shared/codes'
import type { HostBackend, HostTier } from '../shared/host-types'
import type { KernelConfig, KernelControl, RootModuleRef } from '../core/kernel/index'
import type { OnlineControl } from '../core/online/index'
import type { TranslateControl } from '../core/translate/index'
import type { SaveAutoQuickControl, SaveCloudControl, SaveGcControl } from '../core/save/index'
import type { ZipSource } from '../shared/pack-source'
import type { TrustFrame } from '../host/shared/trust-frame'
import { watchDynamicCode } from '../host/shared/dynamic-code'
import type { RegistryHostContext } from '../host/shared/registry-context'
import type { createManagedLoadAuthority } from './managed-load'
import type { RegistryCoordinator } from './registry-coordinator'
import type { TrustRegistryClient } from '../shared/registry-types'
import { createProfileGuardRules } from '../shared/build-profile'
import { mountShell, type PackPicker } from '../shell/index'
import { createStoryKeyboard } from '../shell/story-keyboard'
import { createInputSchemePreference } from '../shell/input-scheme'
import { createHostBackendPreference } from '../shell/host-backend'
import { createOnlinePreference } from '../shell/online-pref'
import { BOOT_DEADLINE_MS, withDeadline, type BootRun } from './deadline'

declare const __ADV_EDITOR__: boolean
declare const __ADV_WEB_PAGES__: boolean
declare const __ADV_BUILD_CHANNEL__: BuildChannel
declare const __ADV_TRUST_ORIGIN__: string
declare const __ADV_TRUST_PAGE__: string
declare const __ADV_PROFILE_SHELL_MODE__: string
declare const __ADV_PROFILE_MODS__: boolean
declare const __ADV_PROFILE_SHOP_MODE__: string
declare const __ADV_PROFILE_SKINS__: boolean
declare const __ADV_PROFILE_ONLINE__: boolean
declare const __ADV_PROFILE_CLOUD_SAVE__: boolean
declare const __ADV_PROFILE_TRANSLATION__: boolean
declare const __ADV_PROFILE_ALLOW_LEGACY_ED25519__: boolean

const MODS_ENABLED = typeof __ADV_PROFILE_MODS__ !== 'undefined' ? __ADV_PROFILE_MODS__ : true
const SHOP_ENABLED = typeof __ADV_PROFILE_SHOP_MODE__ !== 'undefined' ? __ADV_PROFILE_SHOP_MODE__ !== 'disabled' : true
const SKINS_ENABLED = typeof __ADV_PROFILE_SKINS__ !== 'undefined' ? __ADV_PROFILE_SKINS__ : true
const ONLINE_ENABLED = typeof __ADV_PROFILE_ONLINE__ !== 'undefined' ? __ADV_PROFILE_ONLINE__ : true
const CLOUD_SAVE_ENABLED = typeof __ADV_PROFILE_CLOUD_SAVE__ !== 'undefined' ? __ADV_PROFILE_CLOUD_SAVE__ : true
const TRANSLATION_ENABLED = typeof __ADV_PROFILE_TRANSLATION__ !== 'undefined' ? __ADV_PROFILE_TRANSLATION__ : true
const ALLOW_LEGACY_ED25519 = typeof __ADV_PROFILE_ALLOW_LEGACY_ED25519__ !== 'undefined' ? __ADV_PROFILE_ALLOW_LEGACY_ED25519__ : true
void (typeof __ADV_PROFILE_SHELL_MODE__ !== 'undefined' ? __ADV_PROFILE_SHELL_MODE__ : 'launcher')

/** P2／P3：只交给受信启动调用方；Registry 通道与协调器不进入外壳、全局或 Cordis 实现位。 */
export interface BootResult {
  readonly control: KernelControl
  readonly registry?: {
    readonly host: RegistryHostContext
    readonly issueManaged: ReturnType<typeof createManagedLoadAuthority>['issue']
    readonly coordinator: RegistryCoordinator
  }
}

export class BootRefused extends Error {
  constructor(readonly code: RejectCode, readonly detail: string) {
    super(`拒绝启动：${code}（${detail}）`)
    this.name = 'BootRefused'
  }
}

let reportState: ((state: string, detail?: string) => Promise<void>) | undefined
let bootStage = 'rpm'

function formatBootDetail(stage: string, error: unknown): string {
  const raw = error instanceof BootRefused
    ? error.detail
    : error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String(error ?? '')
  const clean = raw.replace(/\s+/g, ' ').trim().slice(0, 180)
  return clean ? `[${stage}] ${clean}` : `[${stage}]`
}

// 内置外壳最先挂载，校验失败、拒绝启动也能显示（附录 D Q41）
const storyKeyboard = createStoryKeyboard()
const inputScheme = createInputSchemePreference()
const hostBackend = createHostBackendPreference()
const onlinePref = createOnlinePreference()
const shell = mountShell(document.body, storyKeyboard, inputScheme, hostBackend, onlinePref)

// 动态代码留痕（§15.8）：最先订阅，Kernel 就绪前的拦截先缓存，交给 Kernel 后补录；只留最近 1000 条（漏洞审计报告 P2-15）
const EARLY_DYNAMIC_CODE_MAX = 1000
const earlyDynamicCode: string[] = []
let recordDynamicCode = (source: string) => {
  earlyDynamicCode.push(source)
  if (earlyDynamicCode.length > EARLY_DYNAMIC_CODE_MAX) earlyDynamicCode.shift()
}
watchDynamicCode(document, (source) => recordDynamicCode(source))

const setState = (state: string, detail?: string) => {
  document.documentElement.dataset.advBoot = state
  if (detail !== undefined) document.documentElement.dataset.advBootDetail = detail
  else delete document.documentElement.dataset.advBootDetail
  shell.setBootState(state, detail)
  // 调试渠道：把启动状态经调试路由报给宿主（release 构建中这段连同 dev 挂载标记一并被剔除）
  if (__ADV_BUILD_CHANNEL__ === 'debug') void reportState?.(state, detail).catch(console.error)
}

function coreUrl(id: string): string {
  return import.meta.env.DEV ? `/src/core/${id}/index.ts` : new URL(`core/${id}.js`, document.baseURI).href
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new BootRefused('GUARD_INDETERMINATE', `读取失败：${url}`)
  return new Uint8Array(await res.arrayBuffer())
}

interface SelectedHost {
  host: HostBackend
  hostKind: 'tauri' | 'web'
  trust: TrustFrame & { readonly registry: TrustRegistryClient }
  picker: PackPicker
  openHotfixHostPack?: (pack: {
    readonly handle: string
    readonly form: 'zip'
    readonly name: string
    readonly url: string
    readonly modifiedAt?: number
    readonly tlsSubject?: string
  }) => Promise<ZipSource>
  prepareOffline?: () => Promise<boolean>
}

async function selectHost(rpm: Rpm): Promise<SelectedHost> {
  // 全工程唯一判断运行环境之处（R4、TBD 10 H1）
  const { hasTauri, invoke, tauriOrigin } = await import('../host/tauri/ipc')
  const { connectTrustFrame } = await import('../host/shared/trust-frame')
  if (hasTauri()) {
    bootStage = 'host-handshake'
    // A2：握手上报 buildId／manifestHash，宿主对照编译期常量；不符即关闭全部路由
    let tier: HostTier
    try {
      const reply = await invoke<{ tier: HostTier; frameworkVersion: string }>('host.boot.handshake', {
        buildId: rpm.buildId, manifestHash: rpm.manifestHash, frameworkVersion,
      })
      if (reply.frameworkVersion !== frameworkVersion) throw new Error('原生发行版本与前端不符')
      tier = reply.tier
    } catch {
      throw new BootRefused('GUARD_RPM_HASH_MISMATCH', '宿主握手失败')
    }
    if (__ADV_BUILD_CHANNEL__ === 'debug') {
      const { reportToHost } = await import('../host/tauri/debug-report')
      reportState = (state, detail) => reportToHost('boot', detail !== undefined ? { state, detail } : { state })
    }
    bootStage = 'trust-connect'
    const { createTauriHost } = await import('../host/tauri/backend')
    const { openHostPack, tauriPackPicker } = await import('../host/tauri/pack-source')
    const trustOrigin = tauriOrigin('trust')
    const frame = await connectTrustFrame(`${trustOrigin}/trust.html`, trustOrigin, undefined, 'host-native')
    const openHotfixHostPack: SelectedHost['openHotfixHostPack'] = async (pack) => {
      const opened = await openHostPack({ handle: pack.handle, form: 'zip', name: pack.name })
      if (opened.form !== 'zip') throw new Error('热更新归档必须是 ZIP 形态')
      const base = opened.source as ZipSource
      return {
        size: base.size,
        read: (offset, length) => base.read(offset, length),
        sourceInfo: async () => {
          const info = await base.sourceInfo?.()
          return {
            ...info,
            archive: {
              ...info?.archive,
              ...(pack.modifiedAt !== undefined && info?.archive?.modifiedAt === undefined ? { modifiedAt: pack.modifiedAt } : {}),
              url: pack.url,
              ...(pack.tlsSubject ? { tlsSubject: pack.tlsSubject } : {}),
            },
          }
        },
      }
    }
    return { hostKind: 'tauri', host: createTauriHost(tier), trust: frame, picker: tauriPackPicker(), openHotfixHostPack }
  }
  const { createWebHost } = await import('../host/web/backend')
  const { webPackPicker } = await import('../host/web/pack-picker')
  // 给 Tauri 用的 release 构建不写网页源（附录 D Q83）：被当作网页部署时明确拒绝，不去连一个空地址
  if (!__ADV_TRUST_PAGE__ || !__ADV_TRUST_ORIGIN__) throw new BootRefused('GUARD_INDETERMINATE', '这份构建没有给出网页的外壳源与信任页源：网页发布须用 pnpm run build:web 构建')
  const trustVersion = document.querySelector<HTMLBaseElement>('base[data-offline-trust]')?.dataset.offlineTrust
  const appVersion = /\/offline-app\/([a-f0-9]{64})\/$/.exec(new URL(document.baseURI).pathname)?.[1]
  const offlineRelease = appVersion && trustVersion && /^[a-f0-9]{64}$/.test(trustVersion)
  if (typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__ && !offlineRelease) throw new BootRefused('GUARD_INDETERMINATE', '静态发布版本信息缺失')
  bootStage = 'trust-connect'
  const trustPage = offlineRelease ? new URL(`/offline-trust/${trustVersion}/trust.html`, __ADV_TRUST_ORIGIN__).href : __ADV_TRUST_PAGE__
  const frame = await connectTrustFrame(trustPage, __ADV_TRUST_ORIGIN__, undefined, 'isolated-origin')
  const prepareOffline = offlineRelease ? async () => {
    if (await frame.offlineVersion() !== trustVersion) return false
    const { prepareOfflineWorker, pagesScopeReady } = await import('../host/web/offline')
    if (typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__) return pagesScopeReady('app')
    return prepareOfflineWorker(new URL(`../../offline-${appVersion}.js`, document.baseURI))
  } : undefined
  return { hostKind: 'web', host: createWebHost(), trust: frame, picker: webPackPicker(), prepareOffline }
}

export async function boot(): Promise<BootResult> {
  // 启动失败（漏洞审计报告 P2-15）或超过启动期限（设计文稿附录 D Q81，60 秒）：撤掉已建立的信任页通道与已挂上的根插件，
  // 停在拒绝态，不留半启动的根代码
  return withDeadline(bootSteps, BOOT_DEADLINE_MS, () => new BootRefused('GUARD_INDETERMINATE', `启动超过期限（${BOOT_DEADLINE_MS / 1000} 秒）`))
}

declare module 'cordis' {
  interface Events {
    /** BS1–BS3：全部扩展装载且首帧渲染完成后的统一异步时机（Q121）。 */
    'boot:settled'(): void
  }
}

function afterFirstFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

async function bootSteps(run: BootRun): Promise<BootResult> {
  bootStage = 'rpm'
  setState('verifying')
  // 首帧／用户扩展挂载前同步抓取并清除 /install#... 碎片，避免后续还原的扩展观察到安装片段
  let pendingWebInstallUrl: string | undefined
  if (SHOP_ENABLED && typeof location !== 'undefined' && location.pathname.endsWith('/install') && location.hash.length > 1) {
    pendingWebInstallUrl = location.href
    try {
      if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
        history.replaceState(null, '', `${location.pathname}${location.search}`)
      }
    } catch {}
  }
  if (typeof __ADV_WEB_PAGES__ !== 'undefined' && __ADV_WEB_PAGES__) {
    const { pagesScopeReady } = await import('../host/web/offline')
    if (!await pagesScopeReady('app')) throw new BootRefused('GUARD_INDETERMINATE', '静态发布的版本作用域尚未受控')
    run.live()
  }
  const raw: unknown = await fetch(new URL('rpm.json', document.baseURI), { cache: 'no-store' }).then((r) => r.json())
  run.live()
  if (!isRpmShape(raw)) throw new BootRefused('GUARD_INDETERMINATE', 'rpm.json 形状不合格')
  const rpm: Rpm = raw
  if (rpm.buildChannel !== __ADV_BUILD_CHANNEL__) throw new BootRefused('GUARD_RPM_HASH_MISMATCH', 'buildChannel 与产物常量不符')
  if (rpm.manifestHash !== MANIFEST_HASH || (await computeManifestHash(rpm)) !== MANIFEST_HASH) {
    throw new BootRefused('GUARD_RPM_HASH_MISMATCH', 'manifestHash 与产物常量不符')
  }
  run.live()
  bootStage = 'kernel'
  const kernelEntry = rpm.rootPlugins.find((p) => p.id === 'kernel')
  if (!kernelEntry) throw new BootRefused('GUARD_INDETERMINATE', 'RPM 缺少 Kernel')
  if ((await sha256(await fetchBytes(coreUrl('kernel')))) !== kernelEntry.entryHash) {
    throw new BootRefused('GUARD_ROOT_ENTRY_MISMATCH', 'Kernel 入口哈希不符')
  }
  const kernel = (await import(/* @vite-ignore */ coreUrl('kernel'))) as Record<string, unknown>
  run.live()

  const { host, hostKind, trust: frame, picker, openHotfixHostPack, prepareOffline } = await selectHost(rpm)
  const shopAuthority = SHOP_ENABLED
    ? await Promise.all([
      import('./managed-load'),
      import('../host/shared/registry-context'),
      import('./registry-coordinator'),
    ]).then(([m, r, c]) => ({
      managed: m.createManagedLoadAuthority(),
      host: r.createRegistryHostContext(frameworkVersion, hostKind),
      createCoordinator: c.createRegistryCoordinator,
    }))
    : undefined
  run.add(() => frame.dispose())
  run.live()
  const trust = frame.binding
  bootStage = 'trust-signing-list'
  // 启动时先核验持久化与内嵌清单；无法核验不能带着空官方名单继续装载。
  await Promise.all([trust.signingList(), storyKeyboard.ready, inputScheme.ready, hostBackend.ready, onlinePref.ready])
  run.live()
  let author: AuthorControl | undefined
  let saveGc: SaveGcControl | undefined
  let saveCloud: SaveCloudControl | undefined
  let saveAutoQuick: SaveAutoQuickControl | undefined
  let onlineControl: OnlineControl | undefined
  let translation: TranslateControl | undefined
  let control: KernelControl | undefined
  const playbackModules: Record<string, Record<string, unknown>> = {}
  const roots: RootModuleRef[] = rpm.rootPlugins
    .filter((p) => p.id !== 'kernel')
    .filter((p) => (ONLINE_ENABLED || p.id !== 'online') && (TRANSLATION_ENABLED || p.id !== 'translate'))
    .map((p) => ({
      id: p.id,
      contract: p.contract,
      bytes: () => fetchBytes(coreUrl(p.id)),
      load: async () => {
        const module = await import(/* @vite-ignore */ coreUrl(p.id)) as Record<string, unknown>
        if (__ADV_EDITOR__ && ['scriptplay', 'stage', 'audio', 'author', 'asset', 'text'].includes(p.id)) playbackModules[p.id] = module
        return module
      },
      ...(__ADV_EDITOR__ && p.id === 'author'
        ? { config: { allowLoopbackHttp: __ADV_BUILD_CHANNEL__ === 'debug', rpm, onAuthorControl: (control: AuthorControl) => { author = control } } }
        : {}),
      ...(p.id === 'platform' ? { config: { host, surface: shell.surface, screens: shell.screens, storyKeys: shell.storyKeys } } : {}),
      ...(TRANSLATION_ENABLED && p.id === 'translate' ? { config: { onControl: (control: TranslateControl) => { translation = control } } } : {}),
      ...(p.id === 'save' ? { config: { hostKind, cloudSaveEnabled: CLOUD_SAVE_ENABLED, onGcControl: (gc: SaveGcControl) => { saveGc = gc }, onCloudControl: (cloud: SaveCloudControl) => { saveCloud = cloud }, onAutoQuickControl: (aq: SaveAutoQuickControl) => { saveAutoQuick = aq } } } : {}),
      ...(ONLINE_ENABLED && p.id === 'online'
        ? {
          config: {
            vault: frame.onlineVault,
            allowLoopbackHttp: __ADV_BUILD_CHANNEL__ === 'debug',
            rpm,
            loadedUnits: () => control?.units() ?? [],
            updateSigningList: (raw: unknown) => trust.updateSigningList(raw),
            ...(openHotfixHostPack ? { openHostPack: openHotfixHostPack } : {}),
            installHotfixPack: async (_pkg: unknown, source: ZipSource, unitIds: readonly string[]) => {
              if (!control) return [{ status: 'rejected' as const, code: 'GUARD_INDETERMINATE', detail: '内核控制面尚未就绪' }]
              // 热更新替换装载：判定与用户裁决全部通过之后才卸旧装新；失败或拒绝时旧单元保持原状
              return control.replace({ form: 'zip', source }, { replaceIds: unitIds })
            },
            onOnlineControl: (online: OnlineControl) => { onlineControl = online },
          },
        }
        : {}),
    }))

  bootStage = 'roots'
  setState('loading')
  const root = new Context()
  const config: KernelConfig = {
    rpm, channel: __ADV_BUILD_CHANNEL__, host, trust,
    ...(shopAuthority ? { managedLoad: shopAuthority.managed.binding } : {}),
    guardRules: createProfileGuardRules({
      allowMods: MODS_ENABLED,
      allowSkins: SKINS_ENABLED,
      allowLegacyEd25519: ALLOW_LEGACY_ED25519,
    }),
    signingList: () => trust.signingList(),
    roots,
    abortSignal: run.signal,
    onControl: (c) => {
      control = c
    },
    watchDynamicCode: (record) => {
      for (const source of earlyDynamicCode.splice(0)) record(source)
      recordDynamicCode = record
    },
  }
  const kernelFiber = root.plugin(kernel as never, config as never)
  run.add(() => kernelFiber.dispose())
  await kernelFiber
  run.live()
  if (!control) throw new BootRefused('GUARD_INDETERMINATE', 'Kernel 未交出控制面')
  bootStage = 'builtins'
  // 内置包（附录 D Q42）：根插件之后经同一装载器装载；与 RPM 登记不符即拒绝启动
  for (const pack of rpm.builtinPacks) {
    const raw = (await fetch(new URL(`builtin/${pack.id}.json`, document.baseURI), { cache: 'no-store' }).then((r) => r.json())) as { files?: Record<string, string> }
    const files = Object.fromEntries(Object.entries(raw.files ?? {}).map(([p, b64]) => [p, fromBase64(b64)]))
    const outcome = await control.loadBuiltin(pack.id, { form: 'builtin', source: { files } })
    run.live()
    if (outcome.status !== 'loaded') throw new BootRefused(outcome.code, `内置包 ${pack.id} 未通过装载`)
  }
  run.live()
  bootStage = 'attach'
  // 控制面只交给内置外壳（L11），不进 ctx；同时剥离 frame.registry，确保外壳与扩展拿不到商店信任通道
  const editorDraftPanel = __ADV_EDITOR__ && author
    ? (await import('../shell/editor-draft')).createEditorDraftPanel(author,
      (await import('./editor-playback')).editorPlayback(root, () => new Context(), {
        text: playbackModules.text!, asset: playbackModules.asset!, scriptplay: playbackModules.scriptplay!, stage: playbackModules.stage!, audio: playbackModules.audio!, author: playbackModules.author!,
      }, control), picker) : undefined
  run.live()
  let registry: BootResult['registry']
  let coordinator: RegistryCoordinator | undefined
  if (SHOP_ENABLED && shopAuthority) {
    coordinator = shopAuthority.createCoordinator({
      control,
      host: shopAuthority.host,
      issueManaged: shopAuthority.managed.issue,
      trustRegistry: frame.registry,
      ...(typeof location !== 'undefined' ? { getLocationHref: () => location.href } : {}),
      ...(typeof history !== 'undefined' ? { replaceUrl: (url) => history.replaceState(null, '', url) } : {}),
      ...(typeof navigator !== 'undefined' && 'locks' in navigator ? { locks: navigator.locks } : {}),
    })
    run.add(() => coordinator!.dispose())
    await coordinator.restoreInstalledGraph().catch((err) => {
      console.warn('[weftale/boot] 恢复已安装商店扩展失败', err)
    })
    run.live()
    registry = Object.freeze({
      host: shopAuthority.host,
      issueManaged: shopAuthority.managed.issue,
      coordinator,
    })
  }
  const shellTrust: TrustFrame = {
    binding: frame.binding,
    onlineVault: frame.onlineVault,
    offlineVersion: frame.offlineVersion,
    element: frame.element,
    ui: frame.ui,
    dispose: frame.dispose,
  }
  shell.attach({
    editorDraftPanel,
    context: root,
    control,
    trust: shellTrust,
    build: { buildId: rpm.buildId, channel: rpm.buildChannel },
    tier: host.tier,
    picker,
    gc: saveGc,
    cloud: CLOUD_SAVE_ENABLED ? saveCloud : undefined,
    saveBundle: saveCloud,
    autoQuick: saveAutoQuick,
    online: ONLINE_ENABLED ? onlineControl : undefined,
    translation: TRANSLATION_ENABLED ? translation : undefined,
  })
  setState('ready')
  if (prepareOffline) {
    shell.setOfflineStatus('正在准备离线使用')
    void prepareOffline().catch(() => false).then(ready => shell.setOfflineStatus(ready
      ? '可离线使用' : '本版本尚未准备好，请联网重新打开后重试'))
  } else if (hostKind === 'tauri') {
    shell.setOfflineStatus('可离线使用（随应用安装）')
  }
  // BS1–BS3：首帧渲染完成后再异步发出 boot:settled 并调度孤儿巡检，不阻塞首帧与 boot 返回
  void afterFirstFrame().then(() => {
    if (document.documentElement.dataset.advBoot !== 'ready') return
    document.documentElement.dataset.advBootSettled = 'true'
    root.emit('boot:settled')
    shell.settle?.()
    if (SHOP_ENABLED && coordinator) {
      coordinator.startBackgroundMonitoring()
      if (hostKind === 'web' && pendingWebInstallUrl) {
        void coordinator.handleInstallUrl(pendingWebInstallUrl)
      } else if (hostKind === 'tauri') {
        void frame.registry.takeLaunchIntent().then((u) => {
          if (u) return coordinator!.handleInstallUrl(u)
        }).catch(() => {})
      }
    }
  })
  return Object.freeze(registry ? { control, registry } : { control })
}

boot().catch((e: unknown) => {
  const code = e instanceof BootRefused ? e.code : (e as { code?: string })?.code ?? 'GUARD_INDETERMINATE'
  setState(`refused:${code}`, formatBootDetail(bootStage, e))
  console.error(e)
})
