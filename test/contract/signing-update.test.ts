import { describe, expect, it } from 'vitest'
import { signingListAccess } from '../../src/trust/signing-list'
import { emptyStore } from '../../src/trust/logic'
import { canonicalize } from '../../src/shared/jcs'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import type { TrustStorage } from '../../src/shared/trust-types'
import type { SignedSigningList } from '../../src/shared/signing-list'
import { baseManifest, makeUnit, newKeyPair, rawPublicKey } from '../helpers/packs'
import { startKernel } from '../helpers/kernel-harness'

const root = newKeyPair()
const publisher = newKeyPair()
async function signed(seq: number, revoked = false): Promise<SignedSigningList> {
  const key = await rawPublicKey(await publisher)
  const fingerprint = await publicKeyFingerprint(key)
  const list = {
    format: 1 as const, seq, issuedAt: 100, expiresAt: 200,
    publishers: [{ name: baseManifest.publisher, publicKey: toBase64(key), fingerprint }],
    revoked: revoked ? [{ fingerprint, revokedAt: 150, reason: '测试撤销' }] : [],
  }
  return { list, alg: 'ed25519', signature: toBase64(await (await root).sign(toBytes(canonicalize(list)))) }
}
function memory() {
  let store = emptyStore()
  const storage: TrustStorage = {
    load: async () => structuredClone(store),
    save: async (next, expected) => {
      if (canonicalize(store) !== canonicalize(expected)) return false
      store = structuredClone(next)
      return true
    },
  }
  return storage
}

describe('官方清单接受更新与持久化', () => {
  it('轮换后承接已保存的旧根快照，在线拒收旧根，阻止越过较高旧序号', async () => {
    const legacy = await signed(3, true)
    const { newPublisherKey } = await import('../helpers/test-keys')
    const key = await newPublisherKey()
    const list = { ...legacy.list, seq: 4 }
    const baseline = { list, alg: 'ml-dsa-65', signature: toBase64(await key.sign(toBytes(canonicalize(list)))) }
    const storage = memory(), initial = await storage.load()
    await storage.save({ ...initial, signingList: legacy }, initial)
    const oldRaw = await rawPublicKey(await root)
    const access = signingListAccess(storage, key.raw, baseline, () => 150, oldRaw)
    expect((await access.signingList()).revoked).toHaveLength(1)
    await expect(access.updateSigningList(await signed(5))).rejects.toThrow()
    const saved = await storage.load()
    await storage.save({ ...saved, signingList: await signed(5) }, saved)
    await expect(access.signingList()).rejects.toThrow('序号')
  })

  it('拒绝回滚及重复序号，重启继续用新清单，保留个人信任记录', async () => {
    const storage = memory()
    const previous = await storage.load()
    await storage.save({ ...previous, log: [{ action: 'approve-unsigned', at: 1, subject: 'demo', detail: '保留' }] }, previous)
    const baseline = await signed(1)
    const access = signingListAccess(storage, await rawPublicKey(await root), baseline, () => 201)
    expect(await access.updateSigningList(await signed(2, true))).toBe(true)
    expect(await access.updateSigningList(await signed(1))).toBe(false)
    expect(await access.updateSigningList(await signed(2))).toBe(false)
    expect((await storage.load()).log).toHaveLength(1)
    const restarted = signingListAccess(storage, await rawPublicKey(await root), baseline, () => 201)
    expect((await restarted.signingList()).revoked).toHaveLength(1)
    expect((await restarted.signingList()).expired).toBe(true)
  })

  it('并发客户端更新最终保留较大序号', async () => {
    const storage = memory()
    const baseline = await signed(1)
    const raw = await rawPublicKey(await root)
    const a = signingListAccess(storage, raw, baseline)
    const b = signingListAccess(storage, raw, baseline)
    const updates = await Promise.all([signed(2), signed(3, true)])
    await Promise.all([a.updateSigningList(updates[0]), b.updateSigningList(updates[1])])
    expect((await storage.load()).signingList?.list.seq).toBe(3)
    expect((await a.signingList()).revoked).toHaveLength(1)
  })

  it('存储冲突时重读序号；期间已出现较新清单则拒绝旧更新', async () => {
    const storage = memory()
    const newer = await signed(3, true)
    const save = storage.save
    let conflict = true
    storage.save = async (next, expected) => {
      if (conflict) {
        conflict = false
        await save({ ...expected, signingList: newer }, expected)
        return false
      }
      return save(next, expected)
    }
    const access = signingListAccess(storage, await rawPublicKey(await root), await signed(1))
    expect(await access.updateSigningList(await signed(2))).toBe(false)
    expect((await storage.load()).signingList?.list.seq).toBe(3)
  })

  it('保存失败不会报告接受；损坏的持久化清单不能当成空名单继续使用', async () => {
    const storage = memory()
    const access = signingListAccess(storage, await rawPublicKey(await root), await signed(1))
    const save = storage.save
    storage.save = async () => { throw new Error('夹具磁盘错误') }
    await expect(access.updateSigningList(await signed(2))).rejects.toThrow('磁盘错误')
    expect((await storage.load()).signingList).toBeUndefined()
    const bad = await signed(2)
    bad.list.seq = 3
    const previous = await storage.load()
    await save({ ...previous, signingList: bad }, previous)
    await expect(access.signingList()).rejects.toThrow('根签名')
  })

  it('内嵌版本高于缓存时使用内嵌版本；未配置根公钥不能接受更新', async () => {
    const storage = memory()
    await storage.save({ ...emptyStore(), signingList: await signed(1, true) }, emptyStore())
    const access = signingListAccess(storage, await rawPublicKey(await root), await signed(2))
    expect((await access.signingList()).revoked).toEqual([])
    expect(await access.updateSigningList(await signed(1))).toBe(false)
    await expect(signingListAccess(memory()).updateSigningList(await signed(3))).rejects.toThrow('缺少内嵌根公钥')
  })

  it('撤销仅拒绝新装载；已装载单元继续运行；更高序号可以恢复密钥', async () => {
    const access = signingListAccess(memory(), await rawPublicKey(await root), await signed(1), () => 150)
    const harness = await startKernel({ trust: {
      ...access, snapshot: async () => ({ publishers: [] }),
      decide: async () => { throw new Error('名单内发布者不应进入个人裁决') },
    } })
    try {
      const pack = async (id: string) => ({ form: 'builtin', source: { files: await makeUnit(
        { ...baseManifest, id, kind: 'plugin', entry: 'code/index.js', budget: {} },
        { 'code/index.js': 'export function apply() {}' }, await publisher,
      ) } })
      expect((await harness.control.load(await pack('demo.first')))[0]?.status).toBe('loaded')
      expect(await harness.control.updateSigningList(await signed(2, true))).toBe(true)
      expect(harness.control.units().map(u => u.id)).toEqual(['demo.first'])
      expect(await harness.control.load(await pack('demo.second'))).toEqual([{ status: 'rejected', id: 'demo.second', code: 'GUARD_PUBLISHER_REVOKED' }])
      await harness.control.unload('demo.first')
      expect((await harness.control.load(await pack('demo.first')))[0]?.status).toBe('rejected')
      expect(await harness.control.updateSigningList(await signed(3))).toBe(true)
      expect((await harness.control.load(await pack('demo.second')))[0]?.status).toBe('loaded')
    } finally {
      await harness.dispose()
    }
  })
})
