// 信任页通道的失败路径（漏洞审计报告 P2-04）：只在网页端跑。
import { describe, expect, it } from 'vitest'
import { connectTrustFrame, TRUST_READY_MS } from '../../src/host/shared/trust-frame'

describe('connectTrustFrame', () => {
  it('信任页逾期不应答：撤掉 iframe、按超时拒绝，不留挂起的 Promise', async () => {
    expect(TRUST_READY_MS).toBe(10_000)
    // about:blank 能加载但不会应答握手
    await expect(connectTrustFrame('about:blank', 'https://trust.invalid', 300)).rejects.toThrow('信任页没有应答')
    expect(document.querySelector('iframe[data-adv-trust-frame]')).toBeNull()
  })
  it('非交互调用到期即拒绝这一次调用；等用户点选的 decide 不设期限（附录 D Q81）', async () => {
    // 假信任页：应答握手，但对任何调用都不回
    const html = '<script>addEventListener("message", (e) => { if (e.data?.type === "adv-trust-connect") e.ports[0].postMessage({ type: "ready" }) })</script>'
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    // 期限给 2 秒：全量并行负载下假信任页的握手也来得及
    const frame = await connectTrustFrame(url, location.origin, 2000)
    try {
      let settled = false
      void frame.binding.decide({} as never).then(() => { settled = true }, () => { settled = true })
      await Promise.all([
        expect(frame.binding.signingList()).rejects.toThrow('信任页调用超时'),
        expect(frame.binding.snapshot({} as never)).rejects.toThrow('信任页调用超时'),
      ])
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(settled).toBe(false)
    } finally {
      frame.dispose()
      URL.revokeObjectURL(url)
    }
  })

  it('iframe 在 load 后延迟注册 message 监听时，connectTrustFrame 经重试在窗口内成功握手', async () => {
    const html = `<script>
      addEventListener('load', () => {
        setTimeout(() => {
          addEventListener('message', (e) => {
            if (e.data?.type === 'adv-trust-connect' && e.ports[0]) {
              e.ports[0].onmessage = (rpc) => {
                if (rpc.data?.method === 'signingList') {
                  e.ports[0].postMessage({ id: rpc.data.id, result: { format: 1, seq: 0, issuedAt: 0, expiresAt: 0, publishers: [], revoked: [] } })
                }
              }
              e.ports[0].postMessage({ type: 'ready' })
            }
          })
        }, 180)
      })
    </script>`
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    const frame = await connectTrustFrame(url, location.origin, 3000)
    try {
      await expect(frame.binding.signingList()).resolves.toMatchObject({ revoked: [] })
    } finally {
      frame.dispose()
      URL.revokeObjectURL(url)
    }
  })

  it('使用真实 serveTrustPage 时多次 adv-trust-connect 只接受首次，不产生重复应答或端口泄漏', async () => {
    const moduleUrl = (path: string) => JSON.stringify(new URL(path, location.origin).href)
    const html = `<body><script type="module">
      import { serveTrustPage } from ${moduleUrl('/src/trust/page.ts')};
      import { emptyStore } from ${moduleUrl('/src/trust/logic.ts')};
      serveTrustPage({ shellOrigin: ${JSON.stringify(location.origin)},
        storage: { load: async () => emptyStore(), save: async () => true },
        onDecision: () => {} });
    </script></body>`
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    const frame = await connectTrustFrame(url, location.origin, 5000)
    const extra = new MessageChannel()
    let extraReplied = false
    extra.port1.onmessage = () => { extraReplied = true }
    try {
      frame.element.contentWindow!.postMessage({ type: 'adv-trust-connect' }, location.origin, [extra.port2])
      await expect(frame.binding.signingList()).resolves.toBeDefined()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(extraReplied).toBe(false)
    } finally {
      extra.port1.close()
      extra.port2.close()
      frame.dispose()
      URL.revokeObjectURL(url)
    }
  })
})
