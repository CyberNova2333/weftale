// 所有签名私钥仅在本测试进程中生成，不写文件、不进入构建产物。
import { describe, expect, it } from 'vitest'
import { toBase64, toBytes } from '../../src/shared/bytes'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import { canonicalize } from '../../src/shared/jcs'
import { decodeRootPublicKey, signingListView, verifySigningList, type SigningListBody } from '../../src/shared/signing-list'

const keys = async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair
  return { ...pair, raw: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) }
}
const root = keys()
const author = keys()
async function body(): Promise<SigningListBody> {
  const publisher = await author
  return {
    format: 1, seq: 1, issuedAt: 100, expiresAt: 200,
    publishers: [{ name: 'Example', publicKey: toBase64(publisher.raw), fingerprint: await publicKeyFingerprint(publisher.raw) }],
    revoked: [],
  }
}
async function sign(list: unknown, pair?: Awaited<ReturnType<typeof keys>>) {
  const signer = pair ?? await root
  return {
    list, alg: 'ed25519' as const,
    signature: toBase64(new Uint8Array(await crypto.subtle.sign('Ed25519', signer.privateKey, toBytes(canonicalize(list)).slice()))),
  }
}

describe('根密钥签署的官方清单', () => {
  it('按正文 JCS 验签；JSON 键顺序不影响结果；返回独立快照', async () => {
    const list = await body()
    const input = await sign(list)
    input.list = Object.fromEntries(Object.entries(list).reverse())
    const verified = await verifySigningList(input, (await root).raw)
    expect(verified.list).toEqual(list)
    expect(verified.list).not.toBe(input.list)
    expect(signingListView(verified, 199)).toEqual({
      publishers: [{ name: 'Example', fingerprint: list.publishers[0]!.fingerprint }], revoked: [], expired: false,
    })
  })

  it('正文、序号或撤销记录被改动均拒绝', async () => {
    const list = await body()
    const input = await sign(list)
    for (const changed of [
      { ...list, seq: 2 },
      { ...list, publishers: [] },
      { ...list, revoked: [{ fingerprint: list.publishers[0]!.fingerprint, revokedAt: 150, reason: '测试撤销' }] },
    ]) await expect(verifySigningList({ ...input, list: changed }, (await root).raw)).rejects.toThrow('根签名')
  })

  it('自签清单及封装携带的替代根公钥不能取得官方身份', async () => {
    const attacker = await keys()
    const input = await sign(await body(), attacker)
    await expect(verifySigningList(input, (await root).raw)).rejects.toThrow('根签名')
    await expect(verifySigningList({ ...input, publicKey: toBase64(attacker.raw) }, (await root).raw)).rejects.toThrow('格式')
  })

  it('即使根签名正确，发布者公钥与指纹不符也拒绝', async () => {
    const list = await body()
    list.publishers[0]!.fingerprint = `sha256:${'0'.repeat(64)}`
    await expect(verifySigningList(await sign(list), (await root).raw)).rejects.toThrow('公钥与指纹不符')
  })

  it('过期清单继续提供原名单并提示过期，边界采用 UTC 秒', async () => {
    const verified = await verifySigningList(await sign(await body()), (await root).raw)
    expect(signingListView(verified, 200).expired).toBe(true)
    expect(signingListView(verified, 1_000).publishers).toEqual(signingListView(verified, 100).publishers)
  })

  it('异步核验期间修改输入不能污染核验结果', async () => {
    const list = await body()
    const input = await sign(list)
    const verification = verifySigningList(input, (await root).raw)
    list.seq = 100
    list.publishers.length = 0
    const verified = await verification
    expect(verified.list.seq).toBe(1)
    expect(verified.list.publishers).toHaveLength(1)
  })

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('拒绝非法序号 %s', async seq => {
    await expect(verifySigningList(await sign({ ...await body(), seq }), (await root).raw)).rejects.toThrow('格式')
  })

  it('根公钥文件可有末尾换行，拒绝错误长度及非标准编码', async () => {
    const raw = (await root).raw
    expect(decodeRootPublicKey(`${toBase64(raw)}\n`)).toEqual(raw)
    expect(() => decodeRootPublicKey(toBase64(raw.subarray(1)))).toThrow()
    expect(() => decodeRootPublicKey(toBase64(raw).replace(/=$/, ''))).toThrow()
  })
})
