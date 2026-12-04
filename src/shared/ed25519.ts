// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Ed25519 验签与公钥指纹（设计文稿 TBD 4：签名方式 Ed25519；TBD 18：指纹 = 历史 Ed25519 公钥原始字节的 SHA-256）。
// 框架只验签、永不持有私钥（SG4）；签名能力只出现在测试代码与开发者自己的签名工具里。

import { toBytes, type BytesLike } from './bytes.ts'
import { sha256, type TaggedHash } from './hash.ts'
import { acceptsPublicKeySize } from './signature-profile.ts'
import { verifyAsync } from '@noble/ed25519'

export const ED25519_PUBLIC_KEY_LENGTH = 32
export const ED25519_SIGNATURE_LENGTH = 64

/**
 * 验证 Ed25519 签名。公钥或签名不合法时返回 false，
 * 由调用方把它判为「核验失败」而不是「未签名」（§16.2：三者不得合并）。
 */
export async function verifyEd25519(publicKey: Uint8Array, signature: Uint8Array, message: BytesLike): Promise<boolean> {
  if (publicKey.length !== ED25519_PUBLIC_KEY_LENGTH || signature.length !== ED25519_SIGNATURE_LENGTH) return false
  // 统一使用兼容实现，旧 WebView 无须支持原生 Ed25519；禁用 ZIP215 的宽松验签规则。
  return verifyAsync(signature.slice(), toBytes(message).slice(), publicKey.slice(), { zip215: false })
}

/** 公钥指纹：原始公钥字节的 SHA-256，界面须完整显示（§16.5）。 */
export async function publicKeyFingerprint(publicKey: Uint8Array): Promise<TaggedHash> {
  if (!acceptsPublicKeySize(publicKey.length)) throw new TypeError('不支持的签名公钥长度')
  return sha256(publicKey)
}
