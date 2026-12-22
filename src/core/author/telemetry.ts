// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 匿名埋点与分析（telemetry:sink 与 telemetry:sink-impl@1，设计文稿 §18 Author、doc-v1.142.0）。
//
// 严格约束：
// - 只进 editor 构建产物（dist-editor/），绝不进游戏运行时（dist/）；
// - 默认关闭（enabled: false），关闭期间所有 record 调用直接忽略且不落盘、不转发；
// - 每次开关、清空、切换接收实现与导出均写入审阅日志（auditLog）；
// - 严格白名单零 PII 脱敏：剥离任何剧本正文、文件路径、用户名、节点 ID、图 ID、存档与凭据字段，拒绝自由文本度量；
// - 专属 IndexedDB（adv.author.telemetry）持久保存并在读取与写入时自动清理超过 7 天（7d TTL）的旧条目；
// - telemetry:sink-impl@1 遵循「注册＋用户显式选择」，仅接收冻结的脱敏匿名事件，异常隔离不中断主流程。

import type { ImplSlot } from '../../shared/slots'

export const TELEMETRY_DB_NAME = 'adv.author.telemetry' as const
export const TELEMETRY_RETENTION_DAYS = 7 as const
export const TELEMETRY_RETENTION_MS = TELEMETRY_RETENTION_DAYS * 24 * 60 * 60 * 1000
export const TELEMETRY_MAX_EVENTS = 500
export const TELEMETRY_MAX_AUDIT = 200

export const TELEMETRY_CATEGORIES = [
  'editor',
  'preview',
  'playtest',
  'export',
  'import',
  'workshop',
  'ops',
  'plugin',
] as const

export type TelemetryCategory = (typeof TELEMETRY_CATEGORIES)[number]

export const TELEMETRY_DURATION_BUCKETS = [
  'lt100ms',
  '100ms-500ms',
  '500ms-2s',
  '2s-10s',
  'gt10s',
] as const

export type TelemetryDurationBucket = (typeof TELEMETRY_DURATION_BUCKETS)[number]

export interface TelemetryEventInput {
  readonly category: TelemetryCategory
  readonly action: string
  readonly ok?: boolean
  readonly code?: string
  readonly durationBucket?: TelemetryDurationBucket
  readonly metrics?: Readonly<Record<string, number | boolean>>
}

export interface TelemetryEvent {
  readonly ts: number
  readonly category: TelemetryCategory
  readonly action: string
  readonly ok?: boolean
  readonly code?: string
  readonly durationBucket?: TelemetryDurationBucket
  readonly metrics?: Readonly<Record<string, number | boolean>>
}

export type TelemetryAuditAction = 'enable' | 'disable' | 'clear' | 'select-sink' | 'export'

export interface TelemetryAuditEntry {
  readonly at: number
  readonly action: TelemetryAuditAction
  readonly enabled: boolean
  readonly sink?: string
  readonly detail: string
}

export interface TelemetryStatus {
  readonly enabled: boolean
  readonly retentionDays: number
  readonly eventCount: number
  readonly auditCount: number
  readonly selectedSink?: string
  readonly activeSink?: string
  readonly selectedSinkUnloaded: boolean
  readonly availableSinks: readonly string[]
  readonly updatedAt?: number
}

export interface TelemetryRecordResult {
  readonly accepted: boolean
  readonly reason?: 'disabled' | 'disposed'
  readonly event?: TelemetryEvent
  readonly forwardedTo?: string
}

export interface TelemetryExportBundle {
  readonly format: 1
  readonly schema: 'weftale-author-telemetry'
  readonly exportedAt: number
  readonly retentionDays: number
  readonly enabled: boolean
  readonly selectedSink?: string
  readonly activeSink?: string
  readonly events: readonly TelemetryEvent[]
  readonly audit: readonly TelemetryAuditEntry[]
}

export interface TelemetrySinkImpl {
  readonly label?: string
  emit(event: TelemetryEvent): void | Promise<void>
  flush?(): void | Promise<void>
}

export interface TelemetryStoredState {
  readonly format: 1
  readonly enabled: boolean
  readonly selectedSink?: string
  readonly updatedAt?: number
  readonly events: readonly TelemetryEvent[]
  readonly audit: readonly TelemetryAuditEntry[]
}

export interface TelemetryStorage {
  read(): Promise<unknown>
  write(data: TelemetryStoredState): Promise<void>
}

export interface TelemetrySinkService {
  status(): Promise<TelemetryStatus>
  auditLog(): Promise<readonly TelemetryAuditEntry[]>
  record(input: TelemetryEventInput): Promise<TelemetryRecordResult>
  setEnabled(enabled: boolean, detail?: string): Promise<TelemetryStatus>
  clear(detail?: string): Promise<TelemetryStatus>
  exportSanitized(detail?: string): Promise<TelemetryExportBundle>
  selectSink(name: string | undefined, detail?: string): Promise<TelemetryStatus>
}

export interface TelemetryControl extends TelemetrySinkService {
  listEvents(): Promise<readonly TelemetryEvent[]>
}

const CATEGORY_SET: ReadonlySet<string> = new Set(TELEMETRY_CATEGORIES)
const BUCKET_SET: ReadonlySet<string> = new Set(TELEMETRY_DURATION_BUCKETS)
const ACTION_RE = /^[a-z][a-z0-9_.-]{1,47}$/
const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/
const METRIC_KEY_RE = /^[a-z][a-zA-Z0-9_]{0,31}$/
const FORBIDDEN_METRIC_KEY_RE = /(token|secret|pass|cookie|auth|user|account|email|phone|path|file|dir|text|script|line|speaker|save|slot|url|uri|host|ip|nodeid|graphid|name)/i

export function bucketDurationMs(ms: number): TelemetryDurationBucket {
  if (!Number.isFinite(ms) || ms < 100) return 'lt100ms'
  if (ms < 500) return '100ms-500ms'
  if (ms < 2000) return '500ms-2s'
  if (ms < 10_000) return '2s-10s'
  return 'gt10s'
}

/** 严格白名单脱敏：拒绝非允许分类/动作，剥离全部未白名单顶层键及任何文本、路径与凭据信息。 */
export function sanitizeTelemetryInput(input: TelemetryEventInput, nowMs: number): TelemetryEvent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('埋点事件必须是对象。')
  }
  if (!CATEGORY_SET.has(input.category)) {
    throw new Error(`不支持的埋点分类：${String((input as { category?: unknown }).category)}`)
  }
  const action = typeof input.action === 'string' ? input.action.trim() : ''
  if (!ACTION_RE.test(action)) {
    throw new Error(`埋点动作标识不合法：${action}`)
  }
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs < 0) {
    throw new Error('埋点时间戳必须是非负有限数值。')
  }
  const ts = Math.floor(nowMs)
  const ok = typeof input.ok === 'boolean' ? input.ok : undefined
  const codeRaw = typeof input.code === 'string' ? input.code.trim() : ''
  const code = codeRaw && CODE_RE.test(codeRaw) ? codeRaw : undefined
  const durationBucket = typeof input.durationBucket === 'string' && BUCKET_SET.has(input.durationBucket)
    ? (input.durationBucket as TelemetryDurationBucket)
    : undefined

  let metrics: Record<string, number | boolean> | undefined
  if (input.metrics && typeof input.metrics === 'object' && !Array.isArray(input.metrics)) {
    const clean: Record<string, number | boolean> = {}
    let count = 0
    for (const key of Object.keys(input.metrics)) {
      if (count >= 8) break
      if (!METRIC_KEY_RE.test(key) || FORBIDDEN_METRIC_KEY_RE.test(key)) continue
      const val = input.metrics[key]
      if (typeof val === 'number' && Number.isFinite(val)) {
        Object.defineProperty(clean, key, { value: val, enumerable: true, writable: false, configurable: false })
        count++
      } else if (typeof val === 'boolean') {
        Object.defineProperty(clean, key, { value: val, enumerable: true, writable: false, configurable: false })
        count++
      }
    }
    if (count > 0) metrics = Object.freeze(clean)
  }

  return Object.freeze({
    ts,
    category: input.category,
    action,
    ...(ok !== undefined ? { ok } : {}),
    ...(code ? { code } : {}),
    ...(durationBucket ? { durationBucket } : {}),
    ...(metrics ? { metrics } : {}),
  })
}

export function createMemoryTelemetryStorage(initial?: TelemetryStoredState): TelemetryStorage {
  let stored: unknown = initial ? structuredClone(initial) : undefined
  return {
    read: async () => (stored ? structuredClone(stored) : undefined),
    write: async (data) => { stored = structuredClone(data) },
  }
}

/** 默认使用编辑器专属 IndexedDB（adv.author.telemetry）持久化；无 IndexedDB 环境自动回退内存存储。 */
export function createIndexedDbTelemetryStorage(dbName: string = TELEMETRY_DB_NAME): TelemetryStorage {
  if (typeof indexedDB === 'undefined') {
    return createMemoryTelemetryStorage()
  }
  const storeName = 'telemetry'
  async function access<T>(write: boolean, value?: TelemetryStoredState): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(storeName)) {
          req.result.createObjectStore(storeName)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = write
          ? db.transaction(storeName, 'readwrite', { durability: 'strict' })
          : db.transaction(storeName, 'readonly')
        const store = tx.objectStore(storeName)
        const req = write ? store.put(value, 'v1') : store.get('v1')
        tx.oncomplete = () => resolve(req.result as T)
        tx.onabort = () => reject(tx.error ?? new Error('埋点存储事务已中止'))
      })
    } finally {
      db.close()
    }
  }
  return {
    read: () => access<unknown>(false),
    write: async (data) => { await access<unknown>(true, data) },
  }
}

function sanitizeStoredAudit(raw: unknown): TelemetryAuditEntry | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const validActions: ReadonlySet<string> = new Set(['enable', 'disable', 'clear', 'select-sink', 'export'])
  if (typeof obj.action !== 'string' || !validActions.has(obj.action)) return undefined
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at) || obj.at < 0) return undefined
  if (typeof obj.enabled !== 'boolean') return undefined
  const detail = typeof obj.detail === 'string' && obj.detail.trim() ? obj.detail.trim().slice(0, 120) : ''
  const sink = typeof obj.sink === 'string' && obj.sink.trim() ? obj.sink.trim().slice(0, 128) : undefined
  return Object.freeze({
    at: Math.floor(obj.at),
    action: obj.action as TelemetryAuditAction,
    enabled: obj.enabled,
    ...(sink ? { sink } : {}),
    detail,
  })
}

function sanitizeStoredEvent(raw: unknown, nowMs: number): TelemetryEvent | undefined {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs < 0) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.ts !== 'number' || !Number.isFinite(obj.ts) || obj.ts < 0) return undefined
  const ts = Math.floor(obj.ts)
  if (ts < nowMs - TELEMETRY_RETENTION_MS) return undefined
  try {
    return sanitizeTelemetryInput(obj as unknown as TelemetryEventInput, ts)
  } catch {
    return undefined
  }
}

function normalizeAuditDetail(detail: string | undefined, fallback: string): string {
  if (typeof detail !== 'string') return fallback
  const trimmed = detail.trim().replace(/[\r\n\0]+/g, ' ')
  return trimmed ? trimmed.slice(0, 120) : fallback
}

export interface TelemetryManagerDeps {
  readonly slot: ImplSlot<TelemetrySinkImpl>
  readonly storage?: TelemetryStorage
  readonly now?: () => number
}

export function createTelemetryManager(deps: TelemetryManagerDeps): {
  readonly service: TelemetrySinkService
  readonly control: TelemetryControl
  onSlotChanged(): void
  dispose(): void
} {
  const storage = deps.storage ?? createIndexedDbTelemetryStorage()
  const rawNow = deps.now ?? (() => Date.now())
  const now = () => {
    const v = rawNow()
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : Date.now()
  }

  let disposed = false
  let enabled = false
  let selectedSink: string | undefined
  let updatedAt: number | undefined
  let events: TelemetryEvent[] = []
  let audit: TelemetryAuditEntry[] = []

  const snapshotState = (): TelemetryStoredState => ({
    format: 1,
    enabled,
    ...(selectedSink ? { selectedSink } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    events: [...events],
    audit: [...audit],
  })

  function pruneExpiredEvents(): boolean {
    const cutoff = now() - TELEMETRY_RETENTION_MS
    const kept = events.filter((ev) => ev.ts >= cutoff)
    if (kept.length === events.length) return false
    events = kept
    return true
  }

  function syncSlotSelection(): void {
    if (disposed) return
    if (!selectedSink) return
    if (deps.slot.has(selectedSink) && deps.slot.current()?.name !== selectedSink) {
      try {
        deps.slot.select(selectedSink)
      } catch {
        // 实现未注册或已移除时保持 selectedSink 供重载恢复
      }
    }
  }

  const initPromise = (async () => {
    try {
      const raw = await storage.read()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const obj = raw as Record<string, unknown>
      const currentNow = now()
      enabled = obj.enabled === true
      selectedSink = typeof obj.selectedSink === 'string' && obj.selectedSink.trim()
        ? obj.selectedSink.trim().slice(0, 128)
        : undefined
      updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
        ? Math.floor(obj.updatedAt)
        : undefined
      const rawEvents = Array.isArray(obj.events) ? obj.events : []
      events = rawEvents
        .map((e) => sanitizeStoredEvent(e, currentNow))
        .filter((e): e is TelemetryEvent => Boolean(e))
        .slice(-TELEMETRY_MAX_EVENTS)
      const rawAudit = Array.isArray(obj.audit) ? obj.audit : []
      audit = rawAudit
        .map(sanitizeStoredAudit)
        .filter((a): a is TelemetryAuditEntry => Boolean(a))
        .slice(-TELEMETRY_MAX_AUDIT)
      if (rawEvents.length !== events.length) {
        await storage.write(snapshotState())
      }
      syncSlotSelection()
    } catch {
      // 存储不可读时保持安全的默认关闭态
      enabled = false
      events = []
    }
  })()

  let queue: Promise<unknown> = initPromise

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = queue.then(async () => {
      await initPromise
      return fn()
    })
    queue = task.then(() => undefined, () => undefined)
    return task
  }

  function buildStatus(): TelemetryStatus {
    const active = deps.slot.current()?.name
    const available = Object.freeze(deps.slot.names())
    return Object.freeze({
      enabled,
      retentionDays: TELEMETRY_RETENTION_DAYS,
      eventCount: events.length,
      auditCount: audit.length,
      ...(selectedSink ? { selectedSink } : {}),
      ...(active ? { activeSink: active } : {}),
      selectedSinkUnloaded: Boolean(selectedSink && !deps.slot.has(selectedSink)),
      availableSinks: available,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    })
  }

  function pushAudit(action: TelemetryAuditAction, detail: string, sinkName?: string): void {
    const ts = Math.max(0, Math.floor(now()))
    updatedAt = ts
    audit = [
      ...audit,
      Object.freeze({
        at: ts,
        action,
        enabled,
        ...(sinkName ? { sink: sinkName } : {}),
        detail,
      }),
    ].slice(-TELEMETRY_MAX_AUDIT)
  }

  async function persistIfPruned(): Promise<void> {
    if (pruneExpiredEvents()) {
      await storage.write(snapshotState())
    }
  }

  async function status(): Promise<TelemetryStatus> {
    return enqueue(async () => {
      syncSlotSelection()
      await persistIfPruned()
      return buildStatus()
    })
  }

  async function auditLog(): Promise<readonly TelemetryAuditEntry[]> {
    return enqueue(async () => Object.freeze([...audit]))
  }

  async function record(input: TelemetryEventInput): Promise<TelemetryRecordResult> {
    if (disposed) return Object.freeze({ accepted: false, reason: 'disposed' as const })
    return enqueue(async () => {
      if (disposed) return Object.freeze({ accepted: false, reason: 'disposed' as const })
      if (!enabled) return Object.freeze({ accepted: false, reason: 'disabled' as const })
      pruneExpiredEvents()
      const event = sanitizeTelemetryInput(input, now())
      events = [...events, event].slice(-TELEMETRY_MAX_EVENTS)
      updatedAt = event.ts
      await storage.write(snapshotState())

      syncSlotSelection()
      const current = deps.slot.current()
      let forwardedTo: string | undefined
      if (current && typeof current.impl?.emit === 'function') {
        forwardedTo = current.name
        try {
          const maybePromise = current.impl.emit(event)
          if (maybePromise && typeof (maybePromise as PromiseLike<void>).then === 'function') {
            Promise.resolve(maybePromise).catch(() => {})
          }
        } catch {
          // 隔离第三方接收实现异常，不破坏编辑器主流程
        }
      }
      return Object.freeze({
        accepted: true,
        event,
        ...(forwardedTo ? { forwardedTo } : {}),
      })
    })
  }

  async function setEnabled(next: boolean, detail?: string): Promise<TelemetryStatus> {
    return enqueue(async () => {
      pruneExpiredEvents()
      enabled = Boolean(next)
      pushAudit(
        enabled ? 'enable' : 'disable',
        normalizeAuditDetail(detail, enabled ? '在编辑器开启匿名埋点' : '在编辑器关闭匿名埋点'),
        selectedSink,
      )
      await storage.write(snapshotState())
      return buildStatus()
    })
  }

  async function clear(detail?: string): Promise<TelemetryStatus> {
    return enqueue(async () => {
      events = []
      pushAudit('clear', normalizeAuditDetail(detail, '手动清空匿名埋点记录'), selectedSink)
      await storage.write(snapshotState())
      return buildStatus()
    })
  }

  async function selectSink(name: string | undefined, detail?: string): Promise<TelemetryStatus> {
    return enqueue(async () => {
      const target = typeof name === 'string' && name.trim() ? name.trim().slice(0, 128) : undefined
      if (target && !deps.slot.has(target)) {
        throw new Error(`未找到已注册的埋点接收实现：${target}`)
      }
      selectedSink = target
      deps.slot.select(target)
      pushAudit(
        'select-sink',
        normalizeAuditDetail(detail, target ? `选用接收实现 ${target}` : '清除接收实现选择'),
        target,
      )
      await storage.write(snapshotState())
      return buildStatus()
    })
  }

  async function listEvents(): Promise<readonly TelemetryEvent[]> {
    return enqueue(async () => {
      await persistIfPruned()
      return Object.freeze([...events])
    })
  }

  async function exportSanitized(detail?: string): Promise<TelemetryExportBundle> {
    return enqueue(async () => {
      syncSlotSelection()
      pruneExpiredEvents()
      const exportedAt = Math.max(0, Math.floor(now()))
      pushAudit('export', normalizeAuditDetail(detail, '导出脱敏匿名埋点数据'), selectedSink)
      await storage.write(snapshotState())
      const active = deps.slot.current()?.name
      return Object.freeze({
        format: 1 as const,
        schema: 'weftale-author-telemetry' as const,
        exportedAt,
        retentionDays: TELEMETRY_RETENTION_DAYS,
        enabled,
        ...(selectedSink ? { selectedSink } : {}),
        ...(active ? { activeSink: active } : {}),
        events: Object.freeze([...events]),
        audit: Object.freeze([...audit]),
      })
    })
  }

  // 服务对象提供给 ctx.provide 时严禁调用 Object.freeze（维护 Cordis Proxy 不变量）
  // setEnabled / clear / exportSanitized / selectSink 由契约 methods[].policy = 'closed' 拦截外部调用
  const service: TelemetrySinkService = {
    status,
    auditLog,
    record,
    setEnabled,
    clear,
    exportSanitized,
    selectSink,
  }

  const control: TelemetryControl = {
    status,
    auditLog,
    record,
    setEnabled,
    clear,
    selectSink,
    listEvents,
    exportSanitized,
  }

  return {
    service,
    control: Object.freeze(control),
    onSlotChanged() {
      if (disposed) return
      void initPromise.then(() => syncSlotSelection())
    },
    dispose() {
      disposed = true
      const current = deps.slot.current()
      if (current && typeof current.impl?.flush === 'function') {
        try {
          Promise.resolve(current.impl.flush()).catch(() => {})
        } catch {
          // 卸载阶段忽略故障实现抛出的异常
        }
      }
    },
  }
}
