// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 官方签名清单：只核验事实，不写信任存储、不替用户作个人信任裁决（TBD 18，doc-v1.9.0）。
import { fromBase64, toBase64 } from './bytes.ts'
import { publicKeyFingerprint } from './ed25519.ts'
import { verifySignature } from './signature.ts'
import { acceptsPublicKeySize, isSignatureAlgorithm, signatureProfiles, type SignatureAlgorithm } from './signature-profile.ts'
import type { SigningListView } from './guard-types.ts'
import type { TaggedHash } from './hash.ts'
import { canonicalize } from './jcs.ts'

export interface SigningListBody {
  format: 1
  seq: number
  issuedAt: number
  expiresAt: number
  publishers: Array<{ name: string; publicKey: string; fingerprint: TaggedHash }>
  revoked: Array<{ fingerprint: TaggedHash; revokedAt: number; reason: string }>
}

export interface SignedSigningList {
  list: SigningListBody
  alg: SignatureAlgorithm
  signature: string
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const keys = (value: Record<string, unknown>, names: readonly string[]) =>
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const fingerprint = (value: unknown): value is TaggedHash => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value)

function base64Bytes(value: string, length: number): Uint8Array {
  const bytes = fromBase64(value)
  if (bytes.length !== length || toBase64(bytes) !== value) throw new TypeError('签名清单中的 Base64 或字节长度不正确')
  return bytes
}

/** 根公钥文件是已登记算法的原始公钥的标准 Base64；允许文本文件末尾的换行。 */
function decodePublicKey(encoded: string): Uint8Array {
  const raw = fromBase64(encoded)
  if (toBase64(raw) !== encoded || !acceptsPublicKeySize(raw.length)) throw new TypeError('公钥格式或长度不正确')
  return raw
}

export function decodeRootPublicKey(text: string): Uint8Array {
  return decodePublicKey(text.trim())
}

function isEnvelope(value: unknown): value is SignedSigningList {
  if (!object(value) || !keys(value, ['list', 'alg', 'signature']) || !isSignatureAlgorithm(value.alg) || typeof value.signature !== 'string') return false
  const list = value.list
  if (!object(list) || !keys(list, ['format', 'seq', 'issuedAt', 'expiresAt', 'publishers', 'revoked'])) return false
  if (list.format !== 1 || typeof list.seq !== 'number' || !Number.isSafeInteger(list.seq) || list.seq <= 0) return false
  if (!time(list.issuedAt) || !time(list.expiresAt) || list.expiresAt <= list.issuedAt) return false
  if (!Array.isArray(list.publishers) || !Array.isArray(list.revoked)) return false
  return list.publishers.every(p => object(p) && keys(p, ['name', 'publicKey', 'fingerprint'])
    && typeof p.name === 'string' && typeof p.publicKey === 'string' && fingerprint(p.fingerprint))
    && list.revoked.every(r => object(r) && keys(r, ['fingerprint', 'revokedAt', 'reason'])
      && fingerprint(r.fingerprint) && time(r.revokedAt) && typeof r.reason === 'string')
}

/**
 * rootKey 必须来自构建期内嵌的根公钥；封装中不接受替代根密钥。
 * 返回验签时的独立快照，调用方在异步验签期间修改输入不会改变已验证的内容。
 * 过期不是验签失败：离线继续沿用名单，仅由视图上报过期提示。
 */
export interface SigningListVerifyOptions {
  /** Distribution Profile 关闭历史 Ed25519 时设为 false，拒绝 ed25519 签名清单并过滤 32 字节历史发布者公钥（M-2）。 */
  readonly allowLegacyEd25519?: boolean
}

export async function verifySigningList(
  input: unknown,
  rootKey: Uint8Array,
  options?: SigningListVerifyOptions,
): Promise<SignedSigningList> {
  const copy: unknown = structuredClone(input)
  const root = rootKey.slice()
  if (!isEnvelope(copy)) throw new TypeError('签名清单格式不正确')
  if (options?.allowLegacyEd25519 === false && copy.alg === 'ed25519') {
    throw new Error('当前发行配置已禁用历史 Ed25519 签名清单')
  }
  const signature = base64Bytes(copy.signature, signatureProfiles[copy.alg].signature)
  if (!await verifySignature(copy.alg, root, signature, canonicalize(copy.list))) throw new Error('签名清单根签名核验失败')
  for (const publisher of copy.list.publishers) {
    const bytes = decodePublicKey(publisher.publicKey)
    if (await publicKeyFingerprint(bytes) !== publisher.fingerprint) throw new Error('签名清单发布者公钥与指纹不符')
  }
  return copy
}

/** 只从已验证清单生成准入所需的名单视图；now 与清单时间都使用 UTC 秒。 */
export function signingListView(
  verified: SignedSigningList,
  now: number,
  options?: SigningListVerifyOptions,
): SigningListView {
  const allowLegacy = options?.allowLegacyEd25519 !== false
  return {
    publishers: verified.list.publishers
      .filter(({ publicKey }) => {
        if (allowLegacy) return true
        return fromBase64(publicKey).length !== signatureProfiles.ed25519.publicKey
      })
      .map(({ name, fingerprint }) => ({ name, fingerprint })),
    revoked: verified.list.revoked.map(({ fingerprint }) => fingerprint),
    expired: now >= verified.list.expiresAt,
  }
}
