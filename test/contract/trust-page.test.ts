// 信任页通信：并发批准不得丢记录；存取失败必须答复外壳，不能冒充用户同意。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveTrustPage, type PendingDecision } from '../../src/trust/page'
import { createIsolatedOnlineVault, type VaultStoredSession } from '../../src/trust/online-vault'
import { emptyStore } from '../../src/trust/logic'
import type { DecisionRequest, TrustStorage } from '../../src/shared/trust-types'

const ports: MessagePort[] = []
beforeEach(() => {
  // Node 仅补消息事件目标；浏览器项目使用真实 window 与 MessageChannel。
  if (typeof window === 'undefined') vi.stubGlobal('window', Object.assign(new EventTarget(), { parent: null }))
})
afterEach(() => {
  vi.useRealTimers()
  for (const port of ports.splice(0)) port.close()
  vi.unstubAllGlobals()
})

const request = (id: string): DecisionRequest => ({
  codes: ['GUARD_UNSIGNED_UNAPPROVED'],
  unit: { id, version: '1.0.0', name: id, kind: 'datapack', signed: false },
  request: { publisher: { name: 'Example', normalized: 'Example', ascii: true, listed: false } },
  capabilities: [],
  archiveHash: `sha256:${'a'.repeat(64)}`,
  fileTable: {},
  publisherSkeleton: 'Exarnple',
})

async function connect(storage: TrustStorage, onBack?: () => boolean) {
  const pending: PendingDecision[] = []
  serveTrustPage({ shellOrigin: 'https://shell.example', storage, onDecision: p => pending.push(p), now: () => 123, ...(onBack ? { onBack } : {}) })
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  const replies: Array<{ id?: number; type?: string; result?: unknown; error?: string }> = []
  channel.port1.onmessage = e => replies.push(e.data)
  window.dispatchEvent(new MessageEvent('message', {
    origin: 'https://shell.example', source: window.parent,
    data: { type: 'adv-trust-connect' }, ports: [channel.port2],
  }))
  await expect.poll(() => replies.some(r => r.type === 'ready')).toBe(true)
  return {
    pending, replies,
    send(id: number, method: string) {
      channel.port1.postMessage({ id, method })
    },
    async decide(id: number) {
      channel.port1.postMessage({ id, method: 'decide', params: request(`demo.${id}`) })
      await expect.poll(() => pending.length).toBe(id)
      return pending[id - 1]!
    },
  }
}

describe('信任页批准的持久化与答复', () => {
  it('同时批准两个单元保留两份记录，保存完成后才回复 approved', async () => {
    let store = emptyStore()
    const client = await connect({
      load: async () => structuredClone(store),
      save: async next => { store = structuredClone(next); return true },
    })
    const first = await client.decide(1)
    const second = await client.decide(2)
    await Promise.all([first.approve(), second.approve()])
    await expect.poll(() => client.replies.filter(r => r.result === 'approved').length).toBe(2)
    expect(Object.keys(store.approvals).sort()).toEqual(['demo.1', 'demo.2'])
    expect(store.log.map(e => e.subject)).toEqual(['demo.1@1.0.0', 'demo.2@1.0.0'])
  })

  it.each(['load', 'save'] as const)('%s 失败回复错误，后续批准仍可写入', async failing => {
    let store = emptyStore()
    let fail = false
    const client = await connect({
      load: async () => {
        if (fail && failing === 'load') throw new Error('夹具读取失败')
        return structuredClone(store)
      },
      save: async next => {
        if (fail && failing === 'save') throw new Error('夹具保存失败')
        store = structuredClone(next)
        return true
      },
    })
    const first = await client.decide(1)
    fail = true
    await expect(first.approve()).rejects.toThrow('夹具')
    await expect.poll(() => client.replies.find(r => r.id === 1)?.error).toBe('信任页处理失败')
    expect(store.approvals).toEqual({})
    fail = false
    const second = await client.decide(2)
    await second.approve()
    await expect.poll(() => client.replies.find(r => r.id === 2)?.result).toBe('approved')
    expect(Object.keys(store.approvals)).toEqual(['demo.2'])
  })

  it('保存中重复点击或拒绝不会重复答复，也不会提前报告同意', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const save = vi.fn(async () => { await gate; return true })
    const client = await connect({ load: async () => emptyStore(), save })
    const first = await client.decide(1)
    const approval = first.approve()
    await expect.poll(() => save.mock.calls.length).toBe(1)
    await first.approve()
    first.decline()
    expect(client.replies.filter(r => r.id === 1)).toEqual([])
    release()
    await approval
    await expect.poll(() => client.replies.filter(r => r.id === 1).length).toBe(1)
    expect(client.replies.find(r => r.id === 1)?.result).toBe('approved')
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('保存冲突后保留其他单元的新批准，重新读取再保存', async () => {
    let store = emptyStore()
    let conflict = true
    const client = await connect({
      load: async () => structuredClone(store),
      save: async next => {
        if (conflict) {
          conflict = false
          store.approvals['demo.other'] = { archiveHash: request('demo.other').archiveHash, approvedAt: 1, files: {} }
          return false
        }
        store = structuredClone(next)
        return true
      },
    })
    await (await client.decide(1)).approve()
    expect(Object.keys(store.approvals).sort()).toEqual(['demo.1', 'demo.other'])
  })

  it('用户等待期间相关记录已变化则拒绝旧确认，保留新的批准', async () => {
    let store = emptyStore()
    const client = await connect({
      load: async () => structuredClone(store),
      save: async next => { store = structuredClone(next); return true },
    })
    const pending = await client.decide(1)
    store.approvals['demo.1'] = { archiveHash: `sha256:${'b'.repeat(64)}`, approvedAt: 1, files: {} }
    await expect(pending.approve()).rejects.toThrow('信任记录已变化')
    await expect.poll(() => client.replies.find(r => r.id === 1)?.error).toBe('信任页处理失败')
    expect(store.approvals['demo.1']?.archiveHash).toBe(`sha256:${'b'.repeat(64)}`)
  })

  it('外壳转来的返回键交给本页界面，答复是否有页接手；本页没接这一入口时答 false（Q95）', async () => {
    const back = vi.fn(() => true)
    const withUi = await connect({ load: async () => emptyStore(), save: async () => true }, back)
    withUi.send(7, 'back')
    await expect.poll(() => withUi.replies.find(r => r.id === 7)?.result).toBe(true)
    expect(back).toHaveBeenCalledTimes(1)
    const bare = await connect({ load: async () => emptyStore(), save: async () => true })
    bare.send(8, 'back')
    await expect.poll(() => bare.replies.find(r => r.id === 8)?.result).toBe(false)
  })

  it('子帧挂载时向父窗指定 shellOrigin 发送 adv-trust-loaded，并继续忽略第二次连接请求', async () => {
    if (typeof document === 'undefined') {
      const loadedMessages: Array<{ data: unknown; targetOrigin: string }> = []
      const parentChannel = new MessageChannel()
      ports.push(parentChannel.port1, parentChannel.port2)
      const parentWin = Object.assign(parentChannel.port1, {
        postMessage: (data: unknown, targetOrigin: string) => {
          loadedMessages.push({ data, targetOrigin })
        },
      })
      vi.stubGlobal('window', Object.assign(new EventTarget(), { parent: parentWin }))
      serveTrustPage({
        shellOrigin: 'https://shell.example',
        storage: { load: async () => emptyStore(), save: async () => true },
        onDecision: () => {},
      })
      expect(loadedMessages).toEqual([{ data: { type: 'adv-trust-loaded' }, targetOrigin: 'https://shell.example' }])
      const ch1 = new MessageChannel()
      const ch2 = new MessageChannel()
      ports.push(ch1.port1, ch1.port2, ch2.port1, ch2.port2)
      const r1: unknown[] = []
      const r2: unknown[] = []
      ch1.port1.onmessage = e => r1.push(e.data)
      ch2.port1.onmessage = e => r2.push(e.data)
      window.dispatchEvent(new MessageEvent('message', { origin: 'https://shell.example', source: parentWin as never, data: { type: 'adv-trust-connect' }, ports: [ch1.port2] }))
      window.dispatchEvent(new MessageEvent('message', { origin: 'https://shell.example', source: parentWin as never, data: { type: 'adv-trust-connect' }, ports: [ch2.port2] }))
      await expect.poll(() => r1.length).toBe(1)
      expect(r1[0]).toEqual({ type: 'ready' })
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(r2).toEqual([])
      return
    }

    const moduleUrl = (path: string) => JSON.stringify(new URL(path, location.origin).href)
    const html = `<body><script type="module">
      import { serveTrustPage } from ${moduleUrl('/src/trust/page.ts')};
      import { emptyStore } from ${moduleUrl('/src/trust/logic.ts')};
      serveTrustPage({
        shellOrigin: ${JSON.stringify(location.origin)},
        storage: { load: async () => emptyStore(), save: async () => true },
        onDecision: () => {},
      });
    </script></body>`
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    const frame = document.createElement('iframe')
    const received: Array<{ origin: string; data: unknown }> = []
    const onMessage = (ev: MessageEvent) => {
      if (ev.source === frame.contentWindow) received.push({ origin: ev.origin, data: ev.data })
    }
    window.addEventListener('message', onMessage)
    frame.src = url
    document.body.appendChild(frame)
    try {
      await expect.poll(() => received.some((m) => (m.data as { type?: string })?.type === 'adv-trust-loaded')).toBe(true)
      expect(received[0]).toEqual({ origin: location.origin, data: { type: 'adv-trust-loaded' } })

      const ch1 = new MessageChannel()
      const ch2 = new MessageChannel()
      ports.push(ch1.port1, ch1.port2, ch2.port1, ch2.port2)
      const r1: unknown[] = []
      const r2: unknown[] = []
      ch1.port1.onmessage = e => r1.push(e.data)
      ch2.port1.onmessage = e => r2.push(e.data)
      frame.contentWindow!.postMessage({ type: 'adv-trust-connect' }, location.origin, [ch1.port2])
      await expect.poll(() => r1.length).toBe(1)
      expect(r1[0]).toEqual({ type: 'ready' })
      frame.contentWindow!.postMessage({ type: 'adv-trust-connect' }, location.origin, [ch2.port2])
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(r2).toEqual([])
    } finally {
      window.removeEventListener('message', onMessage)
      frame.remove()
      URL.revokeObjectURL(url)
    }
  })
})

describe('独立信任页在线保险库边界与并发安全', () => {
  function memoryStore(initial?: VaultStoredSession) {
    let record = initial
    return {
      load: async () => record,
      save: async (next: VaultStoredSession) => { record = next },
      clear: async () => { record = undefined },
    }
  }

  async function signCallbackHmac(secret: string, msg: string): Promise<string> {
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg))
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  it('响应体流卡死按超时结束，不永久锁死串行保险库链', async () => {
    vi.useFakeTimers()
    let call = 0
    const vault = createIsolatedOnlineVault({
      store: memoryStore({
        format: 1,
        apiOrigin: 'https://api.example',
        accountId: 'acc-1',
        accessToken: 'tok-1',
        updatedAt: 1,
      }),
      fetchImpl: (async () => {
        call += 1
        if (call === 1) {
          return new Response(new ReadableStream({ start() {} }), {
            status: 200,
            headers: { 'X-Api-Version': '1' },
          })
        }
        return new Response(JSON.stringify({ account: { id: 'acc-1', displayName: 'ok' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' },
        })
      }) as typeof fetch,
    })

    const stalled = vault.session({ endpointId: 'auth.session', url: 'https://api.example/v1/account/session', timeoutMs: 1_000 })
    const queuedStatus = vault.status()
    await vi.advanceTimersByTimeAsync(1_100)

    const stalledRes = await stalled
    expect(stalledRes.ok).toBe(false)
    if (!stalledRes.ok) expect(stalledRes.error.code).toBe('ONLINE_TIMEOUT')

    const stRes = await queuedStatus
    expect(stRes.ok).toBe(true)
    if (stRes.ok) expect(stRes.data.authenticated).toBe(true)

    const recovered = await vault.session({ endpointId: 'auth.session', url: 'https://api.example/v1/account/session', timeoutMs: 1_000 })
    expect(recovered.ok).toBe(true)
  })

  it('并发支付回调在同一异步验签窗口内只触发一次 verify 核验', async () => {
    let verifyCount = 0
    const vault = createIsolatedOnlineVault({
      store: memoryStore({
        format: 1,
        apiOrigin: 'https://api.example',
        accountId: 'acc-pay',
        accessToken: 'tok-pay',
        updatedAt: 1,
      }),
      fetchImpl: (async (input) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.endsWith('/v1/payment/orders')) {
          return new Response(JSON.stringify({
            order: { orderId: 'ord-concurrent', callbackSecret: 'sec-xyz', status: 'pending' },
          }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })
        }
        if (url.endsWith('/v1/payment/orders/verify')) {
          verifyCount += 1
          return new Response(JSON.stringify({
            order: { orderId: 'ord-concurrent', productId: 'p1', status: 'paid', priceMinor: 100, currency: 'CNY' },
          }), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })
        }
        return new Response('{}', { status: 404, headers: { 'X-Api-Version': '1' } })
      }) as typeof fetch,
    })

    const orderReply = await vault.paymentRequest({
      endpointId: 'payment.order.create',
      method: 'POST',
      url: 'https://api.example/v1/payment/orders',
      headers: {},
      body: { productId: 'p1', quantity: 1 },
      timeoutMs: 5_000,
    })
    expect(orderReply.ok).toBe(true)

    const cb = await vault.paymentCallbackStart({
      orderId: 'ord-concurrent',
      verifyUrl: 'https://api.example/v1/payment/orders/verify',
      timeoutMs: 10_000,
    })
    expect(cb.ok).toBe(true)
    if (!cb.ok) return

    const rawBody = JSON.stringify({ orderId: 'ord-concurrent', nonce: cb.data.callbackNonce })
    const sig = await signCallbackHmac('sec-xyz', `${cb.data.callbackId}:ord-concurrent:${cb.data.callbackNonce}:${rawBody}`)
    const [r1, r2] = await Promise.all([
      vault.deliverIsolatedPaymentCallback!(cb.data.callbackId, rawBody, { 'x-payment-signature': `sha256=${sig}` }),
      vault.deliverIsolatedPaymentCallback!(cb.data.callbackId, rawBody, { 'x-payment-signature': `sha256=${sig}` }),
    ])
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 409])
    expect(verifyCount).toBe(1)
  })

  it('拒绝 NaN/非有限 maxBytes 与 timeoutMs，sweep 清理过期 pending，issueTransfer 遇吊销清库', async () => {
    let clock = 1_000
    const vault = createIsolatedOnlineVault({
      now: () => clock,
      store: memoryStore({
        format: 1,
        apiOrigin: 'https://api.example',
        accountId: 'acc-nan',
        accessToken: 'tok-nan',
        updatedAt: 1,
      }),
      fetchImpl: (async () => new Response(JSON.stringify({
        error: { code: 'AUTH_TOKEN_REVOKED', message: 'revoked' },
      }), { status: 401, headers: { 'Content-Type': 'application/json', 'X-Api-Version': '1' } })) as typeof fetch,
    })

    const badDl = await vault.downloadStart({
      endpointId: 'hotfix.manifest',
      url: 'https://cdn.example/pack.zip',
      expectedSha256: `sha256:${'a'.repeat(64)}`,
      maxBytes: Number.NaN,
    })
    expect(badDl.ok).toBe(false)
    if (!badDl.ok) expect(badDl.error.code).toBe('HOTFIX_MANIFEST_INVALID')

    const badCb = await vault.paymentCallbackStart({
      orderId: 'ord-nan',
      verifyUrl: 'https://api.example/v1/payment/orders/verify',
      timeoutMs: Number.NaN,
    })
    expect(badCb.ok).toBe(false)
    if (!badCb.ok) expect(badCb.error.code).toBe('ONLINE_INVALID_REQUEST')

    // 启动 32 个短期回调并推进时钟使其全部过期，再启动第 33 个时须被 sweep 回收
    const firstCb = await vault.paymentCallbackStart({
      orderId: 'ord-exp-0',
      verifyUrl: 'https://api.example/v1/payment/orders/verify',
      timeoutMs: 5_000,
    })
    expect(firstCb.ok).toBe(true)
    for (let i = 1; i < 32; i++) {
      await vault.paymentCallbackStart({
        orderId: `ord-exp-${i}`,
        verifyUrl: 'https://api.example/v1/payment/orders/verify',
        timeoutMs: 5_000,
      })
    }
    clock += 10_000
    const freshCb = await vault.paymentCallbackStart({
      orderId: 'ord-fresh',
      verifyUrl: 'https://api.example/v1/payment/orders/verify',
      timeoutMs: 10_000,
    })
    expect(freshCb.ok).toBe(true)
    if (firstCb.ok) {
      const evicted = await vault.paymentCallbackPoll({ callbackId: firstCb.data.callbackId })
      expect(evicted.ok).toBe(false)
      if (!evicted.ok) expect(evicted.error.code).toBe('ONLINE_NOT_FOUND')
    }

    const issued = await vault.issueTransfer({
      endpointId: 'auth.transfer.issue',
      url: 'https://api.example/v1/account/transfer/issue',
      transferPassword: 'pw',
    })
    expect(issued.ok).toBe(false)
    if (!issued.ok) expect(issued.error.code).toBe('AUTH_TOKEN_REVOKED')
    const st = await vault.status()
    expect(st.ok).toBe(true)
    if (st.ok) expect(st.data.authenticated).toBe(false)
  })
})
