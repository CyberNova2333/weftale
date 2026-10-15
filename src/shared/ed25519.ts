// Ed25519 验签与公钥指纹（设计文稿 TBD 4：签名方式 Ed25519；TBD 18：指纹 = 公钥原始 32 字节的 SHA-256）。
// 框架只验签、永不持有私钥（SG4）；签名能力只出现在测试代码与开发者自己的签名工具里。

import { toBytes, type BytesLike } from './bytes'
import { sha256, type TaggedHash } from './hash'

export const ED25519_PUBLIC_KEY_LENGTH = 32
export const ED25519_SIGNATURE_LENGTH = 64

/**
 * 验证 Ed25519 签名。公钥或签名长度不对、密钥无法导入时返回 false（不抛错），
 * 由调用方把它判为「核验失败」而不是「未签名」（§16.2：三者不得合并）。
 */
export async function verifyEd25519(publicKey: Uint8Array, signature: Uint8Array, message: BytesLike): Promise<boolean> {
  if (publicKey.length !== ED25519_PUBLIC_KEY_LENGTH || signature.length !== ED25519_SIGNATURE_LENGTH) return false
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('raw', publicKey.slice(), { name: 'Ed25519' }, false, ['verify'])
  } catch {
    return false
  }
  return crypto.subtle.verify({ name: 'Ed25519' }, key, signature.slice(), toBytes(message).slice())
}

/** 公钥指纹：原始公钥字节的 SHA-256，界面须完整显示（§16.5）。 */
export async function publicKeyFingerprint(publicKey: Uint8Array): Promise<TaggedHash> {
  if (publicKey.length !== ED25519_PUBLIC_KEY_LENGTH) throw new TypeError('Ed25519 公钥必须是 32 字节')
  return sha256(publicKey)
}
