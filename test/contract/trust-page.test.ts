// 信任页通信：并发批准不得丢记录；存取失败必须答复外壳，不能冒充用户同意。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveTrustPage, type PendingDecision } from '../../src/trust/page'
import { emptyStore } from '../../src/trust/logic'
import type { DecisionRequest, TrustStorage } from '../../src/shared/trust-types'

const ports: MessagePort[] = []
beforeEach(() => {
  // Node 仅补消息事件目标；浏览器项目使用真实 window 与 MessageChannel。
  if (typeof window === 'undefined') vi.stubGlobal('window', Object.assign(new EventTarget(), { parent: null }))
})
afterEach(() => {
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
})
