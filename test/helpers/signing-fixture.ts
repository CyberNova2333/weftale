// 临时根私钥仅留在调用本函数的测试进程内；返回值只含公钥、清单和签名。
import { toBase64, toBytes } from '../../src/shared/bytes'
import { canonicalize } from '../../src/shared/jcs'
import { publicKeyFingerprint } from '../../src/shared/ed25519'
import type { SignedSigningList } from '../../src/shared/signing-list'

export interface SigningFixture {
  root: string
  baseline: SignedSigningList
  revoked: SignedSigningList
  restored: SignedSigningList
}

export async function signingFixture(): Promise<SigningFixture> {
  const root = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  const publisher = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  if (!('privateKey' in root) || !('privateKey' in publisher)) throw new Error('测试密钥生成失败')
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', publisher.publicKey))
  const fingerprint = await publicKeyFingerprint(publicKey)
  const signed = async (seq: number, revoked: boolean): Promise<SignedSigningList> => {
    const list = {
      format: 1 as const, seq, issuedAt: 100, expiresAt: 200,
      publishers: [{ name: 'Example', publicKey: toBase64(publicKey), fingerprint }],
      revoked: revoked ? [{ fingerprint, revokedAt: 150, reason: '测试撤销' }] : [],
    }
    return { list, alg: 'ed25519', signature: toBase64(new Uint8Array(await crypto.subtle.sign('Ed25519', root.privateKey, toBytes(canonicalize(list)).slice()))) }
  }
  return {
    root: toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', root.publicKey))),
    baseline: await signed(1, false), revoked: await signed(2, true), restored: await signed(3, false),
  }
}
