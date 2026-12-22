// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 分发与热更新管理器（设计文稿 §14.5、§18 Online、§20.6 BS2、§29 Phase 5 第 2 批、TBD 12／17／18，doc-v1.130.0）。
//
// 硬边界：
// - 只允许下载并经 KernelControl.load() 装载四类可变单元（datapack / resourcepack / plugin / mod）与分发包（bundle）；
// - 严禁更新大插件与 RPM（清单层与归档层双重校验，任何违例立即以 HOTFIX_FORBIDDEN_TARGET 拒绝，绝不下载也不交付装载器）；
// - 远程签名清单（GET /v1/trust/signing-list）仅交由信任存储的根签名验签接口（SG3 / TBD 18），绝不绕过验签或回滚 seq；
// - 不 import cordis、src/host、src/boot 或 src/core/kernel。

import { overallPercent, smoothSpeed } from '../../shared/format'
import {
  HOTFIX_ALLOWED_KINDS,
  assertHotfixArchiveSafe,
  isForbiddenHotfixUnitId,
  parseHotfixManifest,
} from '../../shared/hotfix-guard'
import { OnlineError } from '../../shared/online-errors'
import {
  ONLINE_ENDPOINTS,
  assertWireSuccess,
  executeWithRetry,
  type OnlineEndpointId,
} from '../../shared/online-protocol'
import type {
  HotfixApplyResult,
  HotfixManifest,
  HotfixPackageEntry,
  HotfixProgressEvent,
  HotfixSigningSyncResult,
  HotfixStatusSnapshot,
  HotfixTaskSnapshot,
  HotfixTaskState,
  HotfixUnitKind,
  OnlineDownloadProgress,
  OnlineDownloadRequest,
  OnlineDownloadResult,
  OnlineWireRequest,
  OnlineWireResponse,
} from '../../shared/online-types'
import { PACK_BYTES, type ZipSource } from '../../shared/pack-source'
import type { Rpm } from '../../shared/rpm'

export interface HotfixCheckOptions {
  /** 离线或未配置线路时静默返回当前状态而不抛错（供 boot:settled BS2 使用）。 */
  readonly silentOffline?: boolean
  /** 是否跳过远程签名清单同步（默认 false，check 时尽力同步一次）。 */
  readonly skipSigningList?: boolean
}

export interface HotfixApplyOptions {
  /** 仅应用指定包 ID 列表；省略则应用全部排队中或可重试的包。 */
  readonly ids?: readonly string[]
}

export interface HotfixInstallOutcome {
  readonly status: 'loaded' | 'rejected'
  readonly id?: string
  readonly code?: string
  readonly detail?: string
}

export interface HotfixService {
  status(): Promise<HotfixStatusSnapshot>
  manifest(): Promise<HotfixManifest | undefined>
  tasks(): Promise<readonly HotfixTaskSnapshot[]>
  check(options?: HotfixCheckOptions): Promise<HotfixStatusSnapshot>
  apply(options?: HotfixApplyOptions): Promise<HotfixApplyResult>
  cancel(key?: string): Promise<void>
  retry(key: string): Promise<HotfixApplyResult>
  redownload(key: string): Promise<HotfixApplyResult>
  verify(key: string): Promise<HotfixApplyResult>
  syncSigningList(options?: { readonly silentOffline?: boolean }): Promise<HotfixSigningSyncResult>
}

export interface HotfixManagerDeps {
  readonly rpm?: Rpm
  readonly allowLoopbackHttp: boolean
  readonly maxConcurrency?: number
  readonly now: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly hasActiveRoute: () => boolean
  readonly activeBaseUrl: () => string | undefined
  readonly resolveEndpoint: (
    endpointId: OnlineEndpointId,
    explicitBaseUrl?: string,
    explicitPath?: string,
  ) => {
    url: string
    origin: string
    headers: Record<string, string>
    timeoutMs: number
  }
  readonly sendPublic: (req: OnlineWireRequest) => Promise<OnlineWireResponse>
  readonly downloadArtifact: (
    req: OnlineDownloadRequest,
    onProgress?: (progress: OnlineDownloadProgress) => void,
    signal?: AbortSignal,
  ) => Promise<OnlineDownloadResult>
  readonly openHostPack?: (pack: {
    readonly handle: string
    readonly form: 'zip'
    readonly name: string
    readonly url: string
    readonly modifiedAt?: number
    readonly tlsSubject?: string
  }) => Promise<ZipSource>
  readonly loadedUnits?: () => ReadonlyArray<{ readonly id: string; readonly version: string; readonly kind: string }>
  readonly installHotfixPack?: (
    pkg: HotfixPackageEntry,
    source: ZipSource,
    unitIds: readonly string[],
  ) => Promise<readonly HotfixInstallOutcome[]>
  readonly updateSigningList?: (raw: unknown) => Promise<boolean>
  readonly emitProgress: (event: HotfixProgressEvent) => void
  readonly emitUiChange: () => void
}

interface MutableTask {
  key: string
  entry?: HotfixPackageEntry
  id: string
  version: string
  name: string
  kind: HotfixUnitKind
  state: HotfixTaskState
  done: number
  total?: number
  speed?: number
  sampledSeconds?: number
  detail?: string
  errorCode?: string
  sha256: string
  url: string
  required: boolean
  startedAt?: number
  lastSampleAt?: number
  lastSampleBytes?: number
  controller?: AbortController
}

const RETRYABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  'ONLINE_OFFLINE',
  'ONLINE_TIMEOUT',
  'ONLINE_SERVER_ERROR',
  'RATE_LIMITED',
  'HOTFIX_HASH_MISMATCH',
  'HOTFIX_CANCELLED',
])

const SILENT_OFFLINE_CODES: ReadonlySet<string> = new Set([
  'ONLINE_OFFLINE',
  'ONLINE_TIMEOUT',
])

export function createHotfixManager(deps: HotfixManagerDeps): {
  service: HotfixService
  dispose(): void
} {
  const maxConcurrency = Math.min(6, Math.max(1, Math.floor(deps.maxConcurrency ?? 3)))
  let disposed = false
  let phase: HotfixStatusSnapshot['phase'] = 'idle'
  let currentManifest: HotfixManifest | undefined
  let checkedAt: number | undefined
  let signingListUpdated: boolean | undefined
  let signingListSyncedAt: number | undefined
  let lastError: string | undefined
  let lastErrorCode: string | undefined
  let previousOverallPercent = 0
  let tasks: MutableTask[] = []
  let manifestGen = 0
  let checkGen = 0
  const inflightKeys = new Set<string>()
  // 按单元标识串行化准入安装，防止清单刷新后的新旧代次并发写同一单元
  const activeInstalls = new Map<string, Promise<void>>()

  const acquireUnitInstallLocks = async (
    unitIds: readonly string[],
    canProceed: () => boolean,
  ): Promise<(() => void) | undefined> => {
    const keys = [...new Set(unitIds)].sort()
    for (;;) {
      if (!canProceed()) return undefined
      const pending = keys
        .map((id) => activeInstalls.get(id))
        .filter((p): p is Promise<void> => Boolean(p))
      if (pending.length === 0) break
      await Promise.allSettled(pending)
    }
    if (!canProceed()) return undefined
    let releaseResolve!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseResolve = resolve
    })
    for (const id of keys) {
      activeInstalls.set(id, gate)
    }
    return () => {
      for (const id of keys) {
        if (activeInstalls.get(id) === gate) {
          activeInstalls.delete(id)
        }
      }
      releaseResolve()
    }
  }

  const snapshotTask = (t: MutableTask): HotfixTaskSnapshot => Object.freeze({
    key: t.key,
    id: t.id,
    version: t.version,
    name: t.name,
    kind: t.kind,
    state: t.state,
    done: t.done,
    ...(t.total !== undefined ? { total: t.total } : {}),
    ...(t.speed !== undefined ? { speed: t.speed } : {}),
    ...(t.sampledSeconds !== undefined ? { sampledSeconds: t.sampledSeconds } : {}),
    ...(t.detail !== undefined ? { detail: t.detail } : {}),
    ...(t.errorCode !== undefined ? { errorCode: t.errorCode } : {}),
    sha256: t.sha256,
    url: t.url,
    required: t.required,
  })

  const buildStatus = (): HotfixStatusSnapshot => {
    let pendingCount = 0
    let completedCount = 0
    let failedCount = 0
    let forbiddenCount = 0
    let aggSpeed = 0
    let hasSpeed = false
    let maxSampled = 0
    for (const t of tasks) {
      if (t.state === 'wait' || t.state === 'running' || t.state === 'verifying' || t.state === 'cancelling' || t.state === 'pending-adjudication') {
        pendingCount++
      } else if (t.state === 'complete') {
        completedCount++
      } else if (t.state === 'error-retry' || t.state === 'error-fatal') {
        failedCount++
        if (t.errorCode === 'HOTFIX_FORBIDDEN_TARGET') forbiddenCount++
      }
      if (t.state === 'running' && t.speed !== undefined && Number.isFinite(t.speed)) {
        aggSpeed += t.speed
        hasSpeed = true
        if (t.sampledSeconds !== undefined && t.sampledSeconds > maxSampled) {
          maxSampled = t.sampledSeconds
        }
      }
    }
    const pct = overallPercent(
      tasks.map((t) => ({
        done: t.done,
        ...(t.total !== undefined ? { total: t.total } : {}),
        unchecked: t.state === 'unchecked',
      })),
      previousOverallPercent,
    )
    if (pct !== undefined) previousOverallPercent = pct

    return Object.freeze({
      phase,
      ...(currentManifest ? { releaseId: currentManifest.releaseId } : {}),
      ...(checkedAt !== undefined ? { checkedAt } : {}),
      ...(signingListUpdated !== undefined ? { signingListUpdated } : {}),
      ...(signingListSyncedAt !== undefined ? { signingListSyncedAt } : {}),
      pendingCount,
      completedCount,
      failedCount,
      forbiddenCount,
      ...(pct !== undefined ? { overallPercent: pct } : {}),
      ...(hasSpeed ? { speed: aggSpeed, sampledSeconds: maxSampled } : {}),
      ...(lastError !== undefined ? { error: lastError } : {}),
      ...(lastErrorCode !== undefined ? { errorCode: lastErrorCode } : {}),
      tasks: Object.freeze(tasks.map(snapshotTask)),
    })
  }

  const notifyProgressOnly = () => {
    const status = buildStatus()
    deps.emitProgress(Object.freeze({ status, at: deps.now() }))
    return status
  }

  const notifyAll = () => {
    const status = notifyProgressOnly()
    deps.emitUiChange()
    return status
  }

  const recomputeIdlePhase = () => {
    const active = tasks.some((t) => t.state === 'running' || t.state === 'verifying' || t.state === 'cancelling')
    if (active) {
      phase = 'downloading'
      return
    }
    const waiting = tasks.some((t) => t.state === 'wait')
    const failed = tasks.some((t) => t.state === 'error-retry' || t.state === 'error-fatal')
    if (waiting) phase = 'available'
    else if (failed) phase = 'error'
    else if (tasks.length > 0) phase = 'complete'
    else phase = 'idle'
  }

  const findTask = (keyOrId: string): MutableTask | undefined =>
    tasks.find((t) => t.key === keyOrId || t.id === keyOrId)

  const buildZipSourceFromResult = async (res: OnlineDownloadResult): Promise<ZipSource> => {
    if (res.kind === 'bytes') {
      const bytes = res.bytes
      return {
        size: bytes.byteLength,
        read: async (offset, length) => {
          if (offset < 0 || length < 0 || offset + length > bytes.byteLength) {
            throw new Error('热更新归档读取越界')
          }
          return bytes.subarray(offset, offset + length)
        },
        sourceInfo: async () => ({
          archive: {
            ...(res.modifiedAt !== undefined ? { modifiedAt: res.modifiedAt } : {}),
            url: res.url,
            ...(res.tlsSubject ? { tlsSubject: res.tlsSubject } : {}),
          },
        }),
      }
    }
    if (!deps.openHostPack) {
      throw new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前运行环境缺少原生包句柄读取桥接', { endpointId: 'hotfix.artifact' })
    }
    return deps.openHostPack({
      handle: res.handle,
      form: res.form,
      name: res.name,
      url: res.url,
      modifiedAt: res.modifiedAt,
      tlsSubject: res.tlsSubject,
    })
  }

  const executeOne = async (
    task: MutableTask,
    mode: 'apply' | 'verify',
    expectedGen = manifestGen,
  ): Promise<{ ok: true; id: string } | { ok: false; id: string; code: string; message: string }> => {
    const pkg = task.entry
    if (!pkg || !HOTFIX_ALLOWED_KINDS.has(pkg.kind) || isForbiddenHotfixUnitId(pkg.id, deps.rpm)) {
      const msg = task.detail ?? `禁止热更新目标：${task.id}`
      task.state = 'error-fatal'
      task.errorCode = 'HOTFIX_FORBIDDEN_TARGET'
      task.detail = msg
      notifyAll()
      return { ok: false, id: task.id, code: 'HOTFIX_FORBIDDEN_TARGET', message: msg }
    }
    if (disposed || expectedGen !== manifestGen) {
      return { ok: false, id: pkg.id, code: 'HOTFIX_CANCELLED', message: '热更新清单已刷新，旧任务已中止' }
    }
    if (!deps.hasActiveRoute()) {
      const msg = '尚未配置在线服务线路，当前处于离线模式'
      task.state = 'error-retry'
      task.errorCode = 'ONLINE_OFFLINE'
      task.detail = msg
      notifyAll()
      return { ok: false, id: pkg.id, code: 'ONLINE_OFFLINE', message: msg }
    }
    const flightKey = `${expectedGen}:${task.key}`
    if (inflightKeys.has(flightKey)) {
      return { ok: false, id: pkg.id, code: 'ONLINE_CONFLICT', message: '该热更新任务正在执行中，请勿重复启动' }
    }
    inflightKeys.add(flightKey)

    const controller = new AbortController()
    task.controller = controller
    task.state = 'running'
    task.done = 0
    task.errorCode = undefined
    task.detail = mode === 'verify' ? '正在下载并重新核验哈希' : '正在下载热更新归档'
    const startTs = deps.now()
    task.startedAt = startTs
    task.lastSampleAt = startTs
    task.lastSampleBytes = 0
    task.sampledSeconds = 0
    task.speed = undefined
    notifyAll()

    try {
      const parsedArtifactUrl = new URL(pkg.url)
      if (parsedArtifactUrl.pathname.startsWith('//')) {
        throw new OnlineError('ONLINE_ENDPOINT_INVALID', '禁止双斜杠开头的热更新归档路径', { endpointId: 'hotfix.artifact' })
      }
      const ep = deps.resolveEndpoint(
        'hotfix.artifact',
        parsedArtifactUrl.origin,
        `${parsedArtifactUrl.pathname}${parsedArtifactUrl.search}`,
      )
      const dlReq: OnlineDownloadRequest = {
        endpointId: 'hotfix.artifact',
        url: ep.url,
        headers: ep.headers,
        expectedSha256: pkg.sha256,
        ...(pkg.size !== undefined ? { expectedSize: pkg.size } : {}),
        maxBytes: PACK_BYTES,
        timeoutMs: ep.timeoutMs,
      }

      const result = await deps.downloadArtifact(
        dlReq,
        (prog) => {
          if (disposed || expectedGen !== manifestGen || controller.signal.aborted) return
          const t = deps.now()
          task.done = prog.receivedBytes
          if (prog.totalBytes !== undefined && prog.totalBytes > 0) {
            task.total = prog.totalBytes
          }
          const dtMs = t - (task.lastSampleAt ?? startTs)
          if (dtMs >= 150) {
            const deltaBytes = Math.max(0, prog.receivedBytes - (task.lastSampleBytes ?? 0))
            const sample = (deltaBytes * 1000) / dtMs
            task.speed = smoothSpeed(task.speed, sample)
            task.lastSampleAt = t
            task.lastSampleBytes = prog.receivedBytes
            task.sampledSeconds = Math.max(0, (t - startTs) / 1000)
          }
          // 下载进行中的字节进度仅推送轻量 update:on-progress，不触发全局 emitUiChange 避免设置页整页重绘与 gc.scan 风暴（H-17）
          notifyProgressOnly()
        },
        controller.signal,
      )

      if (disposed || expectedGen !== manifestGen || controller.signal.aborted) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: 'hotfix.artifact' })
      }

      task.state = 'verifying'
      task.done = result.size
      task.total = result.size
      task.speed = undefined
      task.detail = '正在校验 SHA-256 与热更新安全边界'
      notifyAll()

      if (result.sha256.toLowerCase() !== pkg.sha256.toLowerCase()) {
        throw new OnlineError('HOTFIX_HASH_MISMATCH', '下载归档 SHA-256 与清单声明不一致', { endpointId: 'hotfix.artifact' })
      }
      if (pkg.size !== undefined && result.size !== pkg.size) {
        throw new OnlineError('HOTFIX_HASH_MISMATCH', '下载归档体积与清单声明不一致', { endpointId: 'hotfix.artifact' })
      }

      const zipSource = await buildZipSourceFromResult(result)
      if (disposed || expectedGen !== manifestGen || controller.signal.aborted) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: 'hotfix.artifact' })
      }
      // 归档级硬边界（§14.5）：核验每个文件路径与 pack.json 绝不触及大插件、RPM、内置包或 SUI
      const unitIds = await assertHotfixArchiveSafe(zipSource, pkg, deps.rpm)
      if (disposed || expectedGen !== manifestGen || controller.signal.aborted) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新下载已取消', { endpointId: 'hotfix.artifact' })
      }

      if (mode === 'verify') {
        task.state = 'complete'
        task.detail = '校验通过'
        task.errorCode = undefined
        notifyAll()
        return { ok: true, id: pkg.id }
      }

      if (!deps.installHotfixPack) {
        throw new OnlineError('ONLINE_VAULT_UNSUPPORTED', '当前运行环境未挂载热更新装载桥接', { endpointId: 'hotfix.artifact' })
      }

      const releaseInstallLock = await acquireUnitInstallLocks(
        unitIds,
        () => !disposed && expectedGen === manifestGen && !controller.signal.aborted,
      )
      if (!releaseInstallLock) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新安装已取消', { endpointId: 'hotfix.artifact' })
      }
      task.detail = '正在经准入装载器安装'
      notifyAll()
      let outcomes: readonly HotfixInstallOutcome[]
      try {
        outcomes = await deps.installHotfixPack(pkg, zipSource, unitIds)
      } finally {
        releaseInstallLock()
      }
      if (disposed || expectedGen !== manifestGen || controller.signal.aborted) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新安装已中止', { endpointId: 'hotfix.artifact' })
      }
      const failedOutcome = outcomes.find((o) => o.status !== 'loaded')
      if (outcomes.length === 0 || failedOutcome) {
        const code = failedOutcome?.code ?? 'GUARD_INDETERMINATE'
        const msg = failedOutcome?.detail ?? `准入装载未通过：${code}`
        task.state = code === 'LOADER_USER_DECLINED' ? 'error-retry' : 'error-fatal'
        task.errorCode = code
        task.detail = msg
        notifyAll()
        return { ok: false, id: pkg.id, code, message: msg }
      }

      task.state = 'complete'
      task.detail = '校验通过 · 已装载'
      task.errorCode = undefined
      notifyAll()
      return { ok: true, id: pkg.id }
    } catch (error) {
      if (disposed || expectedGen !== manifestGen) {
        return { ok: false, id: pkg.id, code: 'HOTFIX_CANCELLED', message: '热更新清单已刷新，旧任务已中止' }
      }
      if (controller.signal.aborted || (error instanceof OnlineError && error.code === 'HOTFIX_CANCELLED')) {
        task.state = 'error-retry'
        task.errorCode = 'HOTFIX_CANCELLED'
        task.detail = '已取消，可点击重试继续'
        task.speed = undefined
        notifyAll()
        return { ok: false, id: pkg.id, code: 'HOTFIX_CANCELLED', message: task.detail }
      }
      const err = error instanceof OnlineError
        ? error
        : new OnlineError('ONLINE_OFFLINE', error instanceof Error ? error.message : String(error), { endpointId: 'hotfix.artifact' })
      task.state = RETRYABLE_ERROR_CODES.has(err.code) ? 'error-retry' : 'error-fatal'
      task.errorCode = err.code
      task.detail = err.message
      task.speed = undefined
      notifyAll()
      return { ok: false, id: pkg.id, code: err.code, message: err.message }
    } finally {
      inflightKeys.delete(flightKey)
      if (task.controller === controller) {
        task.controller = undefined
      }
    }
  }

  const runPool = async (
    targets: MutableTask[],
    mode: 'apply' | 'verify',
    skipped: string[],
    preFailed: Array<{ readonly id: string; readonly code: string; readonly message: string }>,
  ): Promise<HotfixApplyResult> => {
    const applied: string[] = []
    const failed = [...preFailed]
    const expectedGen = manifestGen
    if (targets.length > 0) {
      phase = 'downloading'
      notifyAll()
      let cursor = 0
      const workerCount = Math.min(maxConcurrency, targets.length)
      const workers = Array.from({ length: workerCount }, async () => {
        for (;;) {
          if (disposed || expectedGen !== manifestGen) break
          const index = cursor++
          if (index >= targets.length) break
          const task = targets[index]!
          if (task.state === 'cancelling' || task.errorCode === 'HOTFIX_CANCELLED') {
            failed.push({ id: task.id, code: 'HOTFIX_CANCELLED', message: '热更新下载已取消' })
            continue
          }
          const res = await executeOne(task, mode, expectedGen)
          if (res.ok) applied.push(res.id)
          else failed.push({ id: res.id, code: res.code, message: res.message })
        }
      })
      await Promise.all(workers)
    }
    if (!disposed && expectedGen === manifestGen) {
      recomputeIdlePhase()
      notifyAll()
    }
    return Object.freeze({
      ...(currentManifest ? { releaseId: currentManifest.releaseId } : {}),
      applied: Object.freeze(applied),
      skipped: Object.freeze(skipped),
      failed: Object.freeze(failed.map((f) => Object.freeze(f))),
    })
  }

  const syncSigningList: HotfixService['syncSigningList'] = async (options) => {
    const spec = ONLINE_ENDPOINTS['online.signing-list']
    if (disposed) {
      if (options?.silentOffline) {
        return Object.freeze({ updated: false, skippedOffline: true })
      }
      throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: spec.id })
    }
    if (!deps.hasActiveRoute()) {
      if (options?.silentOffline) {
        return Object.freeze({ updated: false, skippedOffline: true })
      }
      throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: spec.id })
    }
    if (!deps.updateSigningList) {
      return Object.freeze({ updated: false, error: '当前运行未挂载官方签名清单更新通道' })
    }
    let payload: unknown
    try {
      payload = await executeWithRetry(spec, async () => {
        const ep = deps.resolveEndpoint(spec.id)
        const wireRes = await deps.sendPublic({
          endpointId: spec.id,
          method: spec.method,
          url: ep.url,
          headers: ep.headers,
          timeoutMs: ep.timeoutMs,
        })
        return assertWireSuccess(wireRes, spec.id)
      }, { sleep: deps.sleep })
    } catch (error) {
      const err = error instanceof OnlineError
        ? error
        : new OnlineError('ONLINE_OFFLINE', error instanceof Error ? error.message : String(error), { endpointId: spec.id })
      if (options?.silentOffline && (SILENT_OFFLINE_CODES.has(err.code) || err.code === 'ONLINE_NOT_FOUND')) {
        return Object.freeze({ updated: false, skippedOffline: true, error: err.message })
      }
      throw err
    }
    if (disposed) {
      return Object.freeze({ updated: false, skippedOffline: true })
    }
    // 取网络与更新签名名单分开：名单校验或回滚失败是数据问题，不是离线问题，
    // 不能落成 ONLINE_OFFLINE（否则 check() 的 silentOffline 会把它吞掉）。
    let updated: boolean
    try {
      updated = await deps.updateSigningList(payload)
    } catch (error) {
      throw new OnlineError('HOTFIX_MANIFEST_INVALID', error instanceof Error ? error.message : String(error), { endpointId: spec.id })
    }
    if (disposed) {
      return Object.freeze({ updated: false, skippedOffline: true })
    }
    signingListUpdated = updated
    signingListSyncedAt = deps.now()
    notifyAll()
    return Object.freeze({ updated })
  }

  const service: HotfixService = {
    async status() {
      return buildStatus()
    },

    async manifest() {
      return currentManifest
    },

    async tasks() {
      return Object.freeze(tasks.map(snapshotTask))
    },

    syncSigningList,

    async check(options) {
      const spec = ONLINE_ENDPOINTS['hotfix.manifest']
      if (disposed) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: spec.id })
      }
      if (!deps.hasActiveRoute()) {
        if (options?.silentOffline) {
          return buildStatus()
        }
        throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: spec.id })
      }
      const myCheckGen = ++checkGen
      const hadActiveBeforeCheck = tasks.some(
        (t) => t.state === 'running' || t.state === 'verifying' || t.state === 'cancelling',
      )
      if (!hadActiveBeforeCheck) {
        phase = 'checking'
      }
      lastError = undefined
      lastErrorCode = undefined
      notifyAll()

      if (!options?.skipSigningList && deps.updateSigningList) {
        try {
          await syncSigningList({ silentOffline: true })
        } catch (error) {
          // syncSigningList 的 silentOffline 已把离线类失败转为静默返回；能抛到这里的是验签或回滚失败，
          // 必须浮出：记入 lastError 并重抛，不再空吞（否则被篡改的远程签名清单会被当成正常离线）。
          const err = error instanceof OnlineError ? error : new OnlineError(
            'ONLINE_OFFLINE', error instanceof Error ? error.message : String(error), { endpointId: 'online.signing-list' })
          lastError = err.message
          lastErrorCode = err.code
          phase = 'error'
          notifyAll()
          throw err
        }
      }
      if (disposed || myCheckGen !== checkGen) {
        return buildStatus()
      }

      try {
        const raw = await executeWithRetry(spec, async () => {
          const ep = deps.resolveEndpoint(spec.id)
          const wireRes = await deps.sendPublic({
            endpointId: spec.id,
            method: spec.method,
            url: ep.url,
            headers: ep.headers,
            timeoutMs: ep.timeoutMs,
          })
          return assertWireSuccess(wireRes, spec.id)
        }, { sleep: deps.sleep })
        if (disposed || myCheckGen !== checkGen) {
          return buildStatus()
        }

        const parsed = parseHotfixManifest(raw, {
          allowLoopbackHttp: deps.allowLoopbackHttp,
          baseUrl: deps.activeBaseUrl(),
          rpm: deps.rpm,
        })
        manifestGen++
        for (const old of tasks) {
          old.controller?.abort()
          old.controller = undefined
        }
        currentManifest = parsed.manifest
        checkedAt = deps.now()
        previousOverallPercent = 0

        const loaded = deps.loadedUnits?.() ?? []
        const nextTasks: MutableTask[] = []
        for (const pkg of parsed.manifest.packages) {
          let hasDoubleSlashPath = false
          try {
            hasDoubleSlashPath = new URL(pkg.url).pathname.startsWith('//')
          } catch {
            hasDoubleSlashPath = true
          }
          if (hasDoubleSlashPath) {
            nextTasks.push({
              key: `hotfix-rejected:${pkg.id}@${pkg.version}#path-${nextTasks.length}`,
              id: pkg.id,
              version: pkg.version,
              name: `${pkg.name}（${pkg.id}@${pkg.version}）`,
              kind: pkg.kind,
              state: 'error-fatal',
              done: 0,
              errorCode: 'ONLINE_ENDPOINT_INVALID',
              detail: '禁止双斜杠开头的热更新归档路径',
              sha256: '',
              url: '',
              required: pkg.required,
            })
            continue
          }
          // 安装进行中的单元不按已装载快照判定（非阻塞对账）：快照读到的是安装中途的陈旧版本，
          // 会让「已存在 · 本轮未核验哈希」或版本箭头误报；保持「等待下载」，安装结束后由下一轮 check() 给出准确状态。
          const installing = activeInstalls.has(pkg.id)
          const existing = installing ? undefined : loaded.find((u) => u.id === pkg.id)
          const sameVersion = !installing && existing !== undefined && existing.version === pkg.version
          nextTasks.push({
            key: `hotfix:${pkg.id}@${pkg.version}`,
            entry: pkg,
            id: pkg.id,
            version: pkg.version,
            name: `${pkg.name}（${pkg.id}@${pkg.version}）`,
            kind: pkg.kind,
            state: sameVersion ? 'unchecked' : 'wait',
            done: sameVersion ? (pkg.size ?? 0) : 0,
            ...(pkg.size !== undefined ? { total: pkg.size } : {}),
            detail: sameVersion
              ? '已存在 · 本轮未核验哈希'
              : existing
                ? `可更新：${existing.version} → ${pkg.version}`
                : (pkg.notes ?? '等待下载'),
            sha256: pkg.sha256,
            url: pkg.url,
            required: pkg.required,
          })
        }
        parsed.rejected.forEach((rej, idx) => {
          nextTasks.push({
            key: `hotfix-rejected:${rej.id}@${rej.version}#${idx}`,
            id: rej.id,
            version: rej.version,
            name: `${rej.name}（${rej.id}@${rej.version}）`,
            kind: 'datapack',
            state: 'error-fatal',
            done: 0,
            errorCode: rej.code,
            detail: rej.message,
            sha256: '',
            url: '',
            required: false,
          })
        })
        tasks = nextTasks
        recomputeIdlePhase()
        return notifyAll()
      } catch (error) {
        if (disposed || myCheckGen !== checkGen) {
          if (options?.silentOffline) return buildStatus()
          throw error
        }
        const err = error instanceof OnlineError
          ? error
          : new OnlineError('ONLINE_OFFLINE', error instanceof Error ? error.message : String(error), { endpointId: spec.id })
        checkedAt = deps.now()
        if (options?.silentOffline && SILENT_OFFLINE_CODES.has(err.code)) {
          recomputeIdlePhase()
          return notifyAll()
        }
        const stillActive = tasks.some(
          (t) => t.state === 'running' || t.state === 'verifying' || t.state === 'cancelling',
        )
        phase = stillActive ? 'downloading' : 'error'
        lastError = err.message
        lastErrorCode = err.code
        notifyAll()
        throw err
      }
    },

    async apply(options) {
      if (disposed) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: 'hotfix.artifact' })
      }
      if (!deps.hasActiveRoute()) {
        throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: 'hotfix.artifact' })
      }
      const idFilter = options?.ids ? new Set(options.ids) : undefined
      const targets: MutableTask[] = []
      const skipped: string[] = []
      const preFailed: Array<{ readonly id: string; readonly code: string; readonly message: string }> = []

      for (const task of tasks) {
        if (idFilter && !idFilter.has(task.id) && !idFilter.has(task.key)) continue
        if (inflightKeys.has(`${manifestGen}:${task.key}`) || task.state === 'running' || task.state === 'verifying' || task.state === 'cancelling') {
          skipped.push(task.id)
          continue
        }
        if (task.state === 'complete' || task.state === 'unchecked') {
          skipped.push(task.id)
        } else if (task.state === 'error-fatal') {
          preFailed.push({
            id: task.id,
            code: task.errorCode ?? 'HOTFIX_FORBIDDEN_TARGET',
            message: task.detail ?? '不可重试错误',
          })
        } else if (task.state === 'wait' || task.state === 'error-retry') {
          task.errorCode = undefined
          targets.push(task)
        }
      }
      return runPool(targets, 'apply', skipped, preFailed)
    },

    async cancel(key) {
      if (disposed) return
      if (key !== undefined) {
        const task = findTask(key)
        if (!task) return
        if (task.state === 'running' || task.state === 'verifying') {
          task.state = 'cancelling'
          task.detail = '正在取消…'
          task.controller?.abort()
        } else if (task.state === 'wait') {
          task.state = 'error-retry'
          task.errorCode = 'HOTFIX_CANCELLED'
          task.detail = '已取消，可点击重试继续'
        }
        notifyAll()
        return
      }
      for (const task of tasks) {
        if (task.state === 'running' || task.state === 'verifying') {
          task.state = 'cancelling'
          task.detail = '正在取消…'
          task.controller?.abort()
        } else if (task.state === 'wait') {
          task.state = 'error-retry'
          task.errorCode = 'HOTFIX_CANCELLED'
          task.detail = '已取消，可点击重试继续'
        }
      }
      notifyAll()
    },

    async retry(key) {
      if (disposed) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: 'hotfix.artifact' })
      }
      if (!deps.hasActiveRoute()) {
        throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: 'hotfix.artifact' })
      }
      const task = findTask(key)
      if (!task) throw new OnlineError('ONLINE_NOT_FOUND', `未找到热更新任务：${key}`)
      if (task.state === 'error-fatal') {
        throw new OnlineError(
          (task.errorCode as OnlineError['code']) ?? 'HOTFIX_FORBIDDEN_TARGET',
          task.detail ?? '该热更新条目不可重试',
        )
      }
      if (inflightKeys.has(`${manifestGen}:${task.key}`) || task.state === 'running' || task.state === 'verifying' || task.state === 'cancelling') {
        throw new OnlineError('ONLINE_CONFLICT', '该热更新任务正在执行中，请勿重复重试', { status: 409 })
      }
      task.state = 'wait'
      task.errorCode = undefined
      task.detail = '准备重试下载'
      return runPool([task], 'apply', [], [])
    },

    async redownload(key) {
      if (disposed) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: 'hotfix.artifact' })
      }
      if (!deps.hasActiveRoute()) {
        throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: 'hotfix.artifact' })
      }
      const task = findTask(key)
      if (!task) throw new OnlineError('ONLINE_NOT_FOUND', `未找到热更新任务：${key}`)
      if (!task.entry || task.errorCode === 'HOTFIX_FORBIDDEN_TARGET') {
        throw new OnlineError('HOTFIX_FORBIDDEN_TARGET', task.detail ?? '禁止热更新目标不可重下')
      }
      if (inflightKeys.has(`${manifestGen}:${task.key}`) || task.state === 'running' || task.state === 'verifying' || task.state === 'cancelling') {
        throw new OnlineError('ONLINE_CONFLICT', '该热更新任务正在执行中，请勿重复下载', { status: 409 })
      }
      task.state = 'wait'
      task.done = 0
      task.errorCode = undefined
      task.detail = '准备重新下载'
      const hasOtherProgressed = tasks.some(
        (t) =>
          t !== task &&
          (t.state === 'complete' || t.state === 'running' || t.state === 'verifying' || t.state === 'cancelling' || t.state === 'unchecked'),
      )
      previousOverallPercent = hasOtherProgressed
        ? (overallPercent(
          tasks.map((t) => ({
            done: t.done,
            ...(t.total !== undefined ? { total: t.total } : {}),
            unchecked: t.state === 'unchecked',
          })),
          0,
        ) ?? 0)
        : 0
      return runPool([task], 'apply', [], [])
    },

    async verify(key) {
      if (disposed) {
        throw new OnlineError('HOTFIX_CANCELLED', '热更新管理器已销毁', { endpointId: 'hotfix.artifact' })
      }
      if (!deps.hasActiveRoute()) {
        throw new OnlineError('ONLINE_OFFLINE', '尚未配置在线服务线路，当前处于离线模式', { endpointId: 'hotfix.artifact' })
      }
      const task = findTask(key)
      if (!task) throw new OnlineError('ONLINE_NOT_FOUND', `未找到热更新任务：${key}`)
      if (!task.entry) {
        throw new OnlineError('HOTFIX_FORBIDDEN_TARGET', task.detail ?? '禁止热更新目标不可核验')
      }
      if (inflightKeys.has(`${manifestGen}:${task.key}`) || task.state === 'running' || task.state === 'verifying' || task.state === 'cancelling') {
        throw new OnlineError('ONLINE_CONFLICT', '该热更新任务正在执行中，请勿重复核验', { status: 409 })
      }
      return runPool([task], 'verify', [], [])
    },
  }

  return {
    service,
    dispose() {
      disposed = true
      checkGen++
      manifestGen++
      for (const task of tasks) {
        task.controller?.abort()
        task.controller = undefined
      }
      tasks = []
      currentManifest = undefined
      checkedAt = undefined
      lastError = undefined
      lastErrorCode = undefined
      previousOverallPercent = 0
      inflightKeys.clear()
      activeInstalls.clear()
    },
  }
}
