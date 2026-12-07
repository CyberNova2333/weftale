// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 只由受信 boot 装配的 Registry 上下文，不是可由扩展替换的宿主实现位（§15.3，P2）。
import { isFrameworkVersion } from '../../shared/framework-version'
import { verifySignature } from '../../shared/signature'
import { signatureProfiles } from '../../shared/signature-profile'

export type RegistrySignatureAlgorithm = 'ml-dsa-65' | 'slh-dsa-sha2-192s'
export interface RegistryVerificationRequest {
  readonly algorithm: RegistrySignatureAlgorithm
  readonly publicKey: Uint8Array
  readonly signature: Uint8Array
  /** 协议层已经构造的完整原始签名域字节；此适配器不预哈希、不再加 context。 */
  readonly message: Uint8Array
}
export interface RegistryHostContext {
  readonly frameworkVersion: string
  readonly environment: 'web' | 'tauri'
  readonly verifyFallback: (request: RegistryVerificationRequest) => Promise<boolean>
}

const typedArray = Object.getPrototypeOf(Uint8Array.prototype)
const bufferOf = Object.getOwnPropertyDescriptor(typedArray, 'buffer')!.get!
const byteLengthOf = Object.getOwnPropertyDescriptor(typedArray, 'byteLength')!.get!
const byteOffsetOf = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset')!.get!
const tagOf = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)!.get!
const arrayBufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!

function copyBytes(value: Uint8Array): Uint8Array {
  if (tagOf.call(value) !== 'Uint8Array') throw new Error('验签输入必须是字节数组')
  // 真实 backing 与品牌都取内建 getter；不执行实例属性、constructor 或 @@species 钩子。
  const buffer = bufferOf.call(value) as ArrayBuffer
  arrayBufferLength.call(buffer)
  return new Uint8Array(new Uint8Array(buffer, byteOffsetOf.call(value), byteLengthOf.call(value)))
}

async function verifyFallback(request: RegistryVerificationRequest): Promise<boolean> {
  try {
    const { algorithm, publicKey, signature, message } = request
    if (algorithm !== 'ml-dsa-65' && algorithm !== 'slh-dsa-sha2-192s') return false
    const profile = signatureProfiles[algorithm]
    if (byteLengthOf.call(publicKey) !== profile.publicKey || byteLengthOf.call(signature) !== profile.signature) return false
    return await verifySignature(algorithm, copyBytes(publicKey), copyBytes(signature), copyBytes(message))
  } catch {
    // 对调用方只交出验证结果，异常不得泄漏消息或公钥内容。
    return false
  }
}

export function createRegistryHostContext(frameworkVersion: string, environment: 'web' | 'tauri'): RegistryHostContext {
  if (!isFrameworkVersion(frameworkVersion)) throw new Error('Registry 宿主发行版本不合格')
  if (environment !== 'web' && environment !== 'tauri') throw new Error('Registry 宿主环境不合格')
  return Object.freeze({ frameworkVersion, environment, verifyFallback })
}
