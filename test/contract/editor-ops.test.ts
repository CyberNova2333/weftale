// SPDX-License-Identifier: AGPL-3.0-only
// Author 运营后台（ops:console）双端共用契约测试（doc-v1.142.0）。
// 覆盖：8 条 /v1/ops/* 开放 REST/JSON v1 端点与 11 项错误码、6 类 Online-v1 离线产物与 Phase 5 解析器双向兼容、
// HOTFIX_FORBIDDEN_TARGET 禁区与敏感凭据字段触网前强阻断、OpsTransport 受控重试/禁重试/版本校验/凭据剥离、
// KernelGuard 权限隔离与工作台运营后台面板交互。

import { afterEach, describe, expect, it, vi } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import { createEditorDraftPanel } from '../../src/shell/editor-draft'
import {
  OPS_ENDPOINTS,
  OPS_ERROR_CODES,
  OPS_PAYLOAD_KINDS,
  OpsError,
  sanitizeGachaPool,
  sanitizeLiveopsAnnouncement,
  sanitizeLiveopsEvent,
  sanitizeMailItem,
  sanitizePaymentProduct,
  type OpsWireRequest,
  type OpsWireResponse,
} from '../../src/shared/ops-protocol'
import { parseHotfixManifest } from '../../src/shared/hotfix-guard'
import type { AuthorControl } from '../../src/core/author/index'
import type { ImplSlot } from '../../src/shared/slots'

const hosts: Harness[] = []
const cleanup: Array<() => void> = []

afterEach(async () => {
  while (cleanup.length) cleanup.pop()!()
  while (hosts.length) await hosts.pop()!.dispose()
})

async function setupOps(options: Parameters<typeof startKernel>[0] = {}) {
  let control!: AuthorControl
  const h = await startKernel({
    ...options,
    author: true,
    onAuthorControl: (c) => { control = c },
  })
  hosts.push(h)
  return { harness: h, control }
}

describe('ops:console 开放 REST/JSON v1 契约与 Online-v1 导出（共用契约）', () => {
  it('协议声明包含 8 条 /v1/ops/* 端点与 11 项错误码，且 6 类离线导出产物直接兼容 Phase 5 解析器', async () => {
    const { control } = await setupOps()
    const proto = control.ops.protocol()
    expect(proto.protocolVersion).toBe(1)
    expect(Object.keys(proto.endpoints)).toHaveLength(8)
    expect(OPS_ERROR_CODES).toHaveLength(11)
    expect(OPS_ENDPOINTS['ops.status']).toMatchObject({ method: 'GET', path: '/v1/ops/status', idempotent: true, maxRetries: 2 })
    expect(OPS_ENDPOINTS['ops.hotfix.publish']).toMatchObject({ method: 'POST', path: '/v1/ops/hotfix/manifest', maxRetries: 0, usesIdempotencyKey: true })

    for (const kind of OPS_PAYLOAD_KINDS) {
      const sample = control.ops.defaultPayload(kind)
      const check = control.ops.validatePayload(kind, sample)
      expect(check.ok).toBe(true)
      const exported = control.ops.exportPayload(kind, sample)
      const parsed = JSON.parse(exported) as Record<string, unknown>

      if (kind === 'hotfix-manifest') {
        const res = parseHotfixManifest(parsed)
        expect(res.rejected).toEqual([])
        expect(res.manifest.packages).toHaveLength(1)
      } else if (kind === 'liveops-schedule') {
        const events = parsed.events as unknown[]
        expect(events.length).toBeGreaterThan(0)
        for (const ev of events) expect(sanitizeLiveopsEvent(ev)).toBeDefined()
      } else if (kind === 'liveops-announcements') {
        const anns = parsed.announcements as unknown[]
        expect(anns.length).toBeGreaterThan(0)
        for (const ann of anns) expect(sanitizeLiveopsAnnouncement(ann)).toBeDefined()
      } else if (kind === 'liveops-mail') {
        const mails = parsed.mails as unknown[]
        expect(mails.length).toBeGreaterThan(0)
        for (const m of mails) expect(sanitizeMailItem(m)).toBeDefined()
      } else if (kind === 'gacha-pools') {
        const pools = parsed.pools as unknown[]
        expect(pools.length).toBeGreaterThan(0)
        for (const pool of pools) expect(sanitizeGachaPool(pool)).toBeDefined()
      } else if (kind === 'payment-products') {
        const products = parsed.products as unknown[]
        expect(products.length).toBeGreaterThan(0)
        for (const prod of products) expect(sanitizePaymentProduct(prod)).toBeDefined()
      }
    }
  })

  it('HOTFIX_FORBIDDEN_TARGET、规则校验与敏感凭据拦截均在本机触网前阻断（transport.send 零调用）', async () => {
    const sendSpy = vi.fn(async () => ({ status: 200, headers: { 'x-api-version': '1' }, body: {} }))
    const { control } = await setupOps({
      authorConfig: {
        opsTransport: { name: 'spy', baseUrl: 'https://api.example.invalid', send: sendSpy },
      },
    })

    const baseHotfix = control.ops.defaultPayload('hotfix-manifest')
    const basePkg = baseHotfix.packages[0]!
    const forbiddenInputs = [
      { ...baseHotfix, packages: [{ ...basePkg, id: 'author' }] },
      { ...baseHotfix, packages: [{ ...basePkg, id: 'kernel' }] },
      { ...baseHotfix, packages: [{ ...basePkg, id: 'demo.core.hack', kind: 'root' }] },
      { ...baseHotfix, rpm: { tampered: true } },
      { ...baseHotfix, rootPlugins: ['kernel'] },
      { ...baseHotfix, builtinPacks: [] },
    ]
    for (const bad of forbiddenInputs) {
      expect(control.ops.validatePayload('hotfix-manifest', bad)).toMatchObject({ ok: false, code: 'HOTFIX_FORBIDDEN_TARGET' })
      expect(() => control.ops.exportPayload('hotfix-manifest', bad)).toThrowError(expect.objectContaining({ code: 'HOTFIX_FORBIDDEN_TARGET' }))
      await expect(control.ops.publishHotfix(bad)).rejects.toMatchObject({ code: 'HOTFIX_FORBIDDEN_TARGET' })
    }

    // 活动时间窗倒挂、邮件负附件/过期倒挂、扭蛋概率总和不为 1、商品注入高敏字段
    const badSchedule = { events: [{ id: 'e1', title: '无效时间窗', startAt: 2000, endAt: 1000 }] }
    const badMail = { mails: [{ mailId: 'm1', title: 't', body: 'b', sentAt: 1000, attachments: [{ itemId: 'gem', kind: 'currency', amount: 0 }] }] }
    const badPool = {
      pools: [{
        ...control.ops.defaultPayload('gacha-pools').pools[0]!,
        rates: [{ rarity: 'SSR', rate: 0.5 }, { rarity: 'R', rate: 0.2 }],
      }],
    }
    const secretProduct = {
      products: [{
        ...control.ops.defaultPayload('payment-products').products[0]!,
        callbackSecret: 'must-never-appear',
        providerToken: 'tok-forbidden',
      }],
    }

    await expect(control.ops.publishSchedule(badSchedule)).rejects.toMatchObject({ code: 'OPS_PAYLOAD_INVALID' })
    await expect(control.ops.publishMail(badMail)).rejects.toMatchObject({ code: 'OPS_PAYLOAD_INVALID' })
    await expect(control.ops.publishGachaPools(badPool)).rejects.toMatchObject({ code: 'OPS_PAYLOAD_INVALID' })
    await expect(control.ops.publishPaymentProducts(secretProduct)).rejects.toMatchObject({ code: 'OPS_PAYLOAD_INVALID' })
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('受控传输边界：未配置提示、非法地址拒绝、GET 按退避重试、POST 禁自动重试、版本不兼容拒绝与响应凭据剥离', async () => {
    const { control } = await setupOps({
      authorConfig: { opsSleep: async () => {} },
    })
    expect(control.ops.status()).toMatchObject({ mode: 'offline', endpointsCount: 8 })
    await expect(control.ops.fetchStatus()).rejects.toMatchObject({ code: 'OPS_TRANSPORT_UNCONFIGURED' })
    await expect(control.ops.publishSchedule(control.ops.defaultPayload('liveops-schedule'))).rejects.toMatchObject({
      code: 'OPS_TRANSPORT_UNCONFIGURED',
    })

    // 生产默认禁止明文非回环 http 与内嵌凭据 URL
    expect(() => control.ops.setTransport({
      name: 'bad-http',
      baseUrl: 'http://ops.example.invalid',
      send: async () => ({ status: 200, headers: {}, body: {} }),
    })).toThrowError(expect.objectContaining({ code: 'OPS_TRANSPORT_FORBIDDEN' }))
    expect(() => control.ops.setTransport({
      name: 'bad-userinfo',
      baseUrl: 'https://admin:secret@ops.example.invalid',
      send: async () => ({ status: 200, headers: {}, body: {} }),
    })).toThrowError(expect.objectContaining({ code: 'OPS_TRANSPORT_FORBIDDEN' }))

    const requests: OpsWireRequest[] = []
    let auditAttempts = 0
    let failPost = false
    let badProto = false
    control.ops.setTransport({
      name: 'controlled-mock',
      label: '受控测试运维网关',
      baseUrl: 'https://ops.example.invalid',
      isolation: 'host-native',
      async send(req): Promise<OpsWireResponse> {
        requests.push(req)
        expect(req.headers['X-Api-Version']).toBe('1')
        expect(req.headers.Authorization).toBeUndefined()
        expect(req.headers.Cookie).toBeUndefined()
        if (badProto) {
          return { status: 200, headers: { 'x-api-version': '2.0' }, body: {} }
        }
        if (req.endpointId === 'ops.audit.list') {
          auditAttempts++
          if (auditAttempts === 1) return { status: 429, headers: { 'retry-after': '0' }, body: { code: 'OPS_RATE_LIMIT_EXCEEDED' } }
          if (auditAttempts === 2) return { status: 503, headers: { 'x-api-version': '1' }, body: { error: { code: 'OPS_SERVER_ERROR' } } }
          return {
            status: 200,
            headers: { 'x-api-version': '1' },
            body: { items: [{ id: 'a1' }], accessToken: 'strip-me', nested: { callbackSecret: 'strip-me-too' } },
          }
        }
        if (failPost) {
          return { status: 503, headers: { 'x-api-version': '1' }, body: { code: 'OPS_SERVER_ERROR' } }
        }
        return {
          status: 200,
          headers: { 'x-api-version': '1' },
          body: { receiptId: 'rcp-101', revision: 'rev-1', providerToken: 'strip-me' },
        }
      },
    })

    // GET 遇 429 与 503 自动重试成功，且剥离响应体意外泄漏的凭据键
    const audit = await control.ops.fetchAudit({ limit: 10 }) as Record<string, unknown>
    expect(auditAttempts).toBe(3)
    expect(audit).toEqual({ items: [{ id: 'a1' }], nested: {} })
    expect(JSON.stringify(audit)).not.toContain('strip-me')

    // POST 携带 Idempotency-Key 且遇 503 绝不自动重试
    requests.length = 0
    failPost = true
    await expect(control.ops.publishAnnouncements(control.ops.defaultPayload('liveops-announcements'))).rejects.toMatchObject({
      code: 'OPS_SERVER_ERROR',
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers['Idempotency-Key']).toMatch(/^ops-/)

    // 成功发布且响应凭据被剥离
    failPost = false
    const pub = await control.ops.publishPaymentProducts(control.ops.defaultPayload('payment-products'))
    expect(pub).toMatchObject({ ok: true, endpointId: 'ops.payment.products.publish', receiptId: 'rcp-101' })
    expect(JSON.stringify(pub)).not.toContain('strip-me')

    // 服务端返回不兼容主版本立即拒绝
    badProto = true
    await expect(control.ops.fetchStatus()).rejects.toBeInstanceOf(OpsError)
    await expect(control.ops.fetchStatus()).rejects.toMatchObject({ code: 'OPS_PROTOCOL_VERSION_UNSUPPORTED' })
  })

  it('KernelGuard 权限边界：扩展可调用只读与离线校验方法，远端发布与状态查询受 closed 拦截', async () => {
    const { harness, control } = await setupOps()
    const plugin = await makeUnit({
      ...baseManifest,
      id: 'demo.ops.reader',
      kind: 'plugin',
      entry: 'code/index.js',
      targets: ['author@1', 'sample@2'],
      budget: {},
      registers: [{ slot: 'sample:renderer@1', name: 'ops-reader' }],
    }, {
      'code/index.js': `
        export const inject = ['ops:console', 'sample:renderer@1']
        export function apply(ctx) {
          const ops = ctx['ops:console']
          ctx['sample:renderer@1'].register('ops-reader', (method, ...args) => ops[method](...args))
        }
      `,
    }, await newKeyPair())
    expect(await harness.control.load({ form: 'builtin', source: { files: plugin } })).toMatchObject([{ status: 'loaded' }])

    const call = (harness.root.get('sample:renderer@1') as ImplSlot<(m: string, ...a: unknown[]) => unknown>).get('ops-reader')!
    expect(call('status')).toMatchObject({ protocolVersion: 1, mode: 'offline' })
    const template = call('defaultPayload', 'hotfix-manifest')
    expect(call('validatePayload', 'hotfix-manifest', template)).toMatchObject({ ok: true })
    expect(typeof call('exportPayload', 'hotfix-manifest', template)).toBe('string')

    for (const closedMethod of [
      'fetchStatus',
      'fetchAudit',
      'publishHotfix',
      'publishSchedule',
      'publishAnnouncements',
      'publishMail',
      'publishGachaPools',
      'publishPaymentProducts',
    ]) {
      await expect(Promise.resolve().then(() => call(closedMethod, template))).rejects.toThrow(`无权调用 ops:console#${closedMethod}`)
    }
    expect(control.ops.status().mode).toBe('offline')
  })

  it.skipIf(typeof document === 'undefined')('工作台运营后台面板：拦截热更新禁区、导出 Online-v1 JSON、受控发布且不设主页面凭据输入框', async () => {
    const send = vi.fn(async (req: OpsWireRequest) => {
      if (req.endpointId === 'ops.status') {
        return { status: 200, headers: { 'x-api-version': '1' }, body: { healthy: true, protocolVersion: 1 } }
      }
      return { status: 200, headers: { 'x-api-version': '1' }, body: { receiptId: 'rcp-ui-1' } }
    })
    const { control } = await setupOps()
    const panel = createEditorDraftPanel(control)
    panel.setActive(true)
    cleanup.push(() => panel.setActive(false))

    const section = panel.querySelector<HTMLDetailsElement>('.editor-ops')!
    expect(section.querySelector('input[type="password"]')).toBeNull()
    expect(section.querySelector('.editor-ops-transport')?.textContent).toContain('离线校验与 Online-v1 JSON 导出')

    const kindSelect = section.querySelector<HTMLSelectElement>('[aria-label="运营配置类型"]')!
    const textarea = section.querySelector<HTMLTextAreaElement>('[aria-label="运营配置 JSON"]')!
    const output = section.querySelector<HTMLOutputElement>('output')!
    const validateBtn = [...section.querySelectorAll('button')].find((b) => b.textContent === '校验配置')!
    const templateBtn = [...section.querySelectorAll('button')].find((b) => b.textContent === '载入示例模板')!
    const exportBtn = [...section.querySelectorAll('button')].find((b) => b.textContent === '导出 Online-v1 JSON')!
    const publishBtn = [...section.querySelectorAll('button')].find((b) => b.textContent === '发布到受控后端')!

    // 尝试热更新 author 大插件，应报错 HOTFIX_FORBIDDEN_TARGET
    const forbidden = control.ops.defaultPayload('hotfix-manifest')
    textarea.value = JSON.stringify({
      ...forbidden,
      packages: [{ ...forbidden.packages[0]!, id: 'author' }],
    }, null, 2)
    validateBtn.click()
    expect(output.textContent).toContain('HOTFIX_FORBIDDEN_TARGET')

    // 切到扭蛋卡池，载入模板并导出 Online-v1 JSON，再通过 Phase 5 sanitizeGachaPool 校验
    kindSelect.value = 'gacha-pools'
    kindSelect.dispatchEvent(new Event('change'))
    templateBtn.click()
    exportBtn.click()
    const link = section.querySelector<HTMLAnchorElement>('a[download="online-gacha-pools.json"]')!
    expect(link.hidden).toBe(false)
    const exportedJson = JSON.parse(textarea.value) as { pools: unknown[] }
    expect(sanitizeGachaPool(exportedJson.pools[0])).toBeDefined()

    // 离线点击发布明确提示 OPS_TRANSPORT_UNCONFIGURED
    publishBtn.click()
    await vi.waitFor(() => expect(output.textContent).toContain('OPS_TRANSPORT_UNCONFIGURED'))

    // 接入受控适配器后可成功发布
    control.ops.setTransport({ name: 'ui-mock', baseUrl: 'https://ops.example.invalid', send })
    publishBtn.click()
    await vi.waitFor(() => expect(output.textContent).toContain('rcp-ui-1'))
    expect(send).toHaveBeenCalledOnce()
  })
})
