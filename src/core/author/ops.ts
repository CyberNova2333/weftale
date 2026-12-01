// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 运营后台管理（ops:console，设计文稿 §18 Author、§32.2、§32.3，doc-v1.142.0）。
//
// - 开放 REST/JSON v1 协议（8 条 /v1/ops/* 端点与 11 项集中错误码）＋ 6 类 Online-v1 配置校验与离线 JSON 导出；
// - 任何在线发布前强行在本地执行全套校验（包含 HOTFIX_FORBIDDEN_TARGET 禁区与凭据字段检测），绝不让违例载荷触网；
// - 仅通过受控可注入传输适配器（OpsTransport）通信，在线凭据由受控适配器或宿主侧持有，绝不落入主页面 JS。

import { buildQueryPath, validateEndpointUrl } from '../../shared/online-protocol'
import {
  OPS_ENDPOINTS,
  OPS_ERROR_CODES,
  OPS_PAYLOAD_KINDS,
  OPS_PROTOCOL_VERSION,
  OpsError,
  assertOpsWireSuccess,
  buildOpsRequest,
  defaultOpsPayload,
  deserializeOpsError,
  executeOpsWithRetry,
  exportOpsPayloadJson,
  validateOpsPayload,
  type OpsEndpointId,
  type OpsPayloadKind,
  type OpsTransport,
  type OpsTransportSummary,
  type OpsValidationResult,
} from '../../shared/ops-protocol'
import type { Rpm } from '../../shared/rpm'

export interface OpsProtocolOverview {
  readonly protocolVersion: number
  readonly endpoints: typeof OPS_ENDPOINTS
  readonly errorCodes: typeof OPS_ERROR_CODES
  readonly payloadKinds: typeof OPS_PAYLOAD_KINDS
}

export interface OpsConsoleStatus {
  readonly protocolVersion: number
  readonly mode: 'offline' | 'remote-controlled'
  readonly transport?: OpsTransportSummary
  readonly endpointsCount: number
  readonly lastPublishAt?: number
  readonly lastEndpoint?: OpsEndpointId
}

export interface OpsPublishResult<K extends OpsPayloadKind = OpsPayloadKind> {
  readonly ok: true
  readonly kind: K
  readonly endpointId: OpsEndpointId
  readonly receiptId?: string
  readonly revision?: string
  readonly publishedAt: number
  readonly response: unknown
}

export interface OpsAuditQueryOptions {
  readonly cursor?: string
  readonly limit?: number
}

export interface OpsConsoleService {
  protocol(): OpsProtocolOverview
  status(): OpsConsoleStatus
  validatePayload<K extends OpsPayloadKind>(kind: K, raw: unknown): OpsValidationResult<K>
  exportPayload<K extends OpsPayloadKind>(kind: K, raw: unknown): string
  defaultPayload<K extends OpsPayloadKind>(kind: K): ReturnType<typeof defaultOpsPayload<K>>
  fetchStatus(): Promise<unknown>
  fetchAudit(options?: OpsAuditQueryOptions): Promise<unknown>
  publishHotfix(raw: unknown): Promise<OpsPublishResult<'hotfix-manifest'>>
  publishSchedule(raw: unknown): Promise<OpsPublishResult<'liveops-schedule'>>
  publishAnnouncements(raw: unknown): Promise<OpsPublishResult<'liveops-announcements'>>
  publishMail(raw: unknown): Promise<OpsPublishResult<'liveops-mail'>>
  publishGachaPools(raw: unknown): Promise<OpsPublishResult<'gacha-pools'>>
  publishPaymentProducts(raw: unknown): Promise<OpsPublishResult<'payment-products'>>
}

export interface OpsConsoleControl extends OpsConsoleService {
  setTransport(transport: OpsTransport | undefined): OpsConsoleStatus
}

export interface OpsConsoleDeps {
  readonly allowLoopbackHttp?: boolean
  readonly rpm?: Rpm
  readonly initialTransport?: OpsTransport
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
}

const ENDPOINT_BY_KIND: Readonly<Record<OpsPayloadKind, OpsEndpointId>> = Object.freeze({
  'hotfix-manifest': 'ops.hotfix.publish',
  'liveops-schedule': 'ops.liveops.schedule.publish',
  'liveops-announcements': 'ops.liveops.announcements.publish',
  'liveops-mail': 'ops.liveops.mail.publish',
  'gacha-pools': 'ops.gacha.pools.publish',
  'payment-products': 'ops.payment.products.publish',
})

function validateTransportConfig(transport: OpsTransport, allowLoopbackHttp: boolean): OpsTransport {
  if (!transport || typeof transport !== 'object' || typeof transport.send !== 'function') {
    throw new OpsError('OPS_TRANSPORT_FORBIDDEN', '受控运营传输适配器缺少合法 send() 实现')
  }
  const name = typeof transport.name === 'string' && transport.name.trim() ? transport.name.trim().slice(0, 64) : ''
  if (!name) {
    throw new OpsError('OPS_TRANSPORT_FORBIDDEN', '受控运营传输适配器必须声明非空 name')
  }
  let validBase: { href: string; origin: string }
  try {
    validBase = validateEndpointUrl(transport.baseUrl, { allowLoopbackHttp })
  } catch (error) {
    throw new OpsError(
      'OPS_TRANSPORT_FORBIDDEN',
      `受控运营传输适配器地址非法：${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const baseUrl = validBase.href.replace(/\/$/, '')
  const parsed = new URL(validBase.href)
  if (parsed.search || parsed.hash || transport.baseUrl.includes('?') || transport.baseUrl.includes('#')) {
    throw new OpsError('OPS_TRANSPORT_FORBIDDEN', '受控运营传输适配器基础地址不得包含查询参数或锚点片段')
  }
  return {
    name,
    label: typeof transport.label === 'string' && transport.label.trim() ? transport.label.trim().slice(0, 128) : name,
    baseUrl,
    isolation: transport.isolation ?? 'external-adapter',
    send: transport.send.bind(transport),
  }
}

export function createOpsConsole(deps: OpsConsoleDeps = {}): {
  readonly service: OpsConsoleService
  readonly control: OpsConsoleControl
  dispose(): void
} {
  const allowLoopbackHttp = deps.allowLoopbackHttp === true
  const now = deps.now ?? (() => Date.now())
  let disposed = false
  let transport: OpsTransport | undefined = deps.initialTransport
    ? validateTransportConfig(deps.initialTransport, allowLoopbackHttp)
    : undefined
  let lastPublishAt: number | undefined
  let lastEndpoint: OpsEndpointId | undefined

  const protocolOverview: OpsProtocolOverview = Object.freeze({
    protocolVersion: OPS_PROTOCOL_VERSION,
    endpoints: OPS_ENDPOINTS,
    errorCodes: OPS_ERROR_CODES,
    payloadKinds: OPS_PAYLOAD_KINDS,
  })

  function status(): OpsConsoleStatus {
    return Object.freeze({
      protocolVersion: OPS_PROTOCOL_VERSION,
      mode: transport ? ('remote-controlled' as const) : ('offline' as const),
      ...(transport
        ? {
          transport: Object.freeze({
            name: transport.name,
            label: transport.label ?? transport.name,
            baseUrl: transport.baseUrl,
            isolation: transport.isolation ?? 'external-adapter',
          }),
        }
        : {}),
      endpointsCount: Object.keys(OPS_ENDPOINTS).length,
      ...(lastPublishAt !== undefined ? { lastPublishAt } : {}),
      ...(lastEndpoint ? { lastEndpoint } : {}),
    })
  }

  function validatePayload<K extends OpsPayloadKind>(kind: K, raw: unknown): OpsValidationResult<K> {
    return validateOpsPayload(kind, raw, { allowLoopbackHttp, rpm: deps.rpm, nowMs: now() })
  }

  function exportPayload<K extends OpsPayloadKind>(kind: K, raw: unknown): string {
    return exportOpsPayloadJson(kind, raw, { allowLoopbackHttp, rpm: deps.rpm, nowMs: now() })
  }

  function defaultPayload<K extends OpsPayloadKind>(kind: K): ReturnType<typeof defaultOpsPayload<K>> {
    return defaultOpsPayload(kind, now())
  }

  async function callRemote(
    endpointId: OpsEndpointId,
    options: { pathWithQuery?: string; body?: unknown } = {},
  ): Promise<unknown> {
    if (disposed) throw new OpsError('OPS_SERVER_ERROR', 'ops:console 已卸载', { status: 0, endpointId, retryable: false })
    if (!transport) {
      throw new OpsError('OPS_TRANSPORT_UNCONFIGURED', undefined, { endpointId })
    }
    const activeTransport = transport
    const spec = OPS_ENDPOINTS[endpointId]
    return executeOpsWithRetry(
      spec,
      async () => {
        const req = buildOpsRequest(spec, activeTransport.baseUrl, {
          allowLoopbackHttp,
          pathWithQuery: options.pathWithQuery,
          body: options.body,
        })
        try {
          const res = await activeTransport.send(req)
          return assertOpsWireSuccess(res, endpointId)
        } catch (error) {
          throw deserializeOpsError(error, endpointId)
        }
      },
      { sleep: deps.sleep },
    )
  }

  async function publishKind<K extends OpsPayloadKind>(kind: K, raw: unknown): Promise<OpsPublishResult<K>> {
    const endpointId = ENDPOINT_BY_KIND[kind]
    // 铁律：一切违例载荷（含 HOTFIX_FORBIDDEN_TARGET 与凭据字段）必须在本机触网前阻断
    const checked = validatePayload(kind, raw)
    if (!checked.ok) {
      throw new OpsError(checked.code, checked.issues.join('；'), { endpointId, issues: checked.issues })
    }
    const response = await callRemote(endpointId, { body: checked.normalized })
    const rec = response && typeof response === 'object' && !Array.isArray(response)
      ? (response as Record<string, unknown>)
      : {}
    const publishedAt = Math.max(0, Math.floor(now()))
    lastPublishAt = publishedAt
    lastEndpoint = endpointId
    return Object.freeze({
      ok: true as const,
      kind,
      endpointId,
      ...(typeof rec.receiptId === 'string' && rec.receiptId ? { receiptId: rec.receiptId } : {}),
      ...(typeof rec.revision === 'string' && rec.revision ? { revision: rec.revision } : {}),
      publishedAt,
      response: Object.freeze(rec),
    })
  }

  // 服务对象提供给 ctx.provide 时严禁调用 Object.freeze（维护 Cordis Proxy 不变量）
  const service: OpsConsoleService = {
    protocol: () => protocolOverview,
    status,
    validatePayload,
    exportPayload,
    defaultPayload,
    fetchStatus: () => callRemote('ops.status'),
    fetchAudit: (options = {}) => {
      const spec = OPS_ENDPOINTS['ops.audit.list']
      const pathWithQuery = buildQueryPath(spec.path, {
        cursor: options.cursor,
        limit: options.limit,
      })
      return callRemote('ops.audit.list', { pathWithQuery })
    },
    publishHotfix: (raw) => publishKind('hotfix-manifest', raw),
    publishSchedule: (raw) => publishKind('liveops-schedule', raw),
    publishAnnouncements: (raw) => publishKind('liveops-announcements', raw),
    publishMail: (raw) => publishKind('liveops-mail', raw),
    publishGachaPools: (raw) => publishKind('gacha-pools', raw),
    publishPaymentProducts: (raw) => publishKind('payment-products', raw),
  }

  const control: OpsConsoleControl = {
    ...service,
    setTransport(next) {
      transport = next ? validateTransportConfig(next, allowLoopbackHttp) : undefined
      return status()
    },
  }

  return {
    service,
    control: Object.freeze(control),
    dispose() {
      disposed = true
      transport = undefined
    },
  }
}
