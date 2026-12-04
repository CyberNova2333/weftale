// 根密钥工具（tools/root-keys.mjs）与核验端交叉核验：工具签发的清单必须原样通过 verifySigningList。
// 测试密钥只在本测试进程内存中生成，不写盘（TBD 18 J4）。
import { generateKeyPairSync } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertOutsideRepo, canonicalize, nextList, rawPublicKey, signList, toBase64, verifyList } from '../../tools/root-keys.mjs'
import { canonicalize as jcs } from '../../src/shared/jcs'
import { decodeRootPublicKey, verifySigningList } from '../../src/shared/signing-list'

const ROOT = resolve(import.meta.dirname, '../..')

describe('根密钥工具', () => {
  it('规范化与框架的 JCS 逐字节一致', () => {
    const sample = { z: [1, -0, 'é "'], a: { b: null, c: true, 'é': 1.5 }, B: 'x' }
    expect(canonicalize(sample)).toBe(jcs(sample))
  })
  it('签发的清单通过框架验签；续签序号递增并能登记发布者与撤销', async () => {
    const root = generateKeyPairSync('ml-dsa-65')
    const rootPub = decodeRootPublicKey(`${toBase64(rawPublicKey(root.publicKey))}\n`)
    const first = signList(nextList(undefined, { now: 1_700_000_000_000, days: 30 }), root.privateKey)
    expect(first.list.seq).toBe(1)
    expect(first.list.expiresAt - first.list.issuedAt).toBe(30 * 86400)
    await expect(verifySigningList(first, rootPub)).resolves.toBeTruthy()
    expect(verifyList(first, root.privateKey)).toBe(true)

    const publisher = generateKeyPairSync('ml-dsa-65')
    const pubB64 = toBase64(rawPublicKey(publisher.publicKey))
    const second = signList(nextList(first.list, { now: 1_700_000_100_000, days: 30, addPublishers: [{ name: 'Official', publicKey: pubB64 }] }), root.privateKey)
    const verified = await verifySigningList(second, rootPub)
    expect(verified.list.seq).toBe(2)
    expect(verified.list.publishers[0]!.name).toBe('Official')

    const fp = verified.list.publishers[0]!.fingerprint
    const third = signList(nextList(second.list, { now: 1_700_000_200_000, days: 30, revoke: [{ fingerprint: fp, reason: '密钥泄露' }] }), root.privateKey)
    expect((await verifySigningList(third, rootPub)).list.revoked[0]!.fingerprint).toBe(fp)
  })
  it('被改动的旧清单不能续签；有效天数与公钥格式必须合法', () => {
    const root = generateKeyPairSync('ml-dsa-65')
    const signed = signList(nextList(undefined, { now: 0, days: 1 }), root.privateKey)
    expect(verifyList({ ...signed, list: { ...signed.list, seq: 9 } }, root.privateKey)).toBe(false)
    expect(() => nextList(undefined, { now: 0, days: 0 })).toThrow()
    expect(() => nextList(undefined, { now: 0, days: 1, addPublishers: [{ name: 'x', publicKey: 'AAAA' }] })).toThrow()
  })
  it('离线托底根可跨实现核验，拒绝算法错配和使用历史根创建签名', async () => {
    const key = generateKeyPairSync('slh-dsa-sha2-192s')
    const list = signList(nextList(undefined, { now: 0, days: 1 }), key.privateKey)
    expect(list.alg).toBe('slh-dsa-sha2-192s')
    await expect(verifySigningList(list, rawPublicKey(key.publicKey))).resolves.toEqual(list)
    await expect(verifySigningList({ ...list, alg: 'ml-dsa-65' }, rawPublicKey(key.publicKey))).rejects.toThrow()
    const legacy = generateKeyPairSync('ed25519')
    expect(() => signList(list.list, legacy.privateKey)).toThrow('轮换')
  })
  it('私钥路径不得位于仓库内', () => {
    expect(() => assertOutsideRepo(resolve(ROOT, 'keys/root.key'), ROOT)).toThrow()
    expect(() => assertOutsideRepo(ROOT, ROOT)).toThrow()
    expect(() => assertOutsideRepo(resolve(ROOT, '..', 'secrets', 'root.key'), ROOT)).not.toThrow()
  })
})
