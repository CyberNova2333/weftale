// 只供测试构造签名，不进入应用产物。支持原生 Ed25519 的环境优先用独立的 WebCrypto 实现。
import { getPublicKeyAsync, signAsync, utils } from '@noble/ed25519'

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'

export async function newPublisherKey(): Promise<TestKeyPair> {
  const { secretKey, publicKey } = ml_dsa65.keygen()
  return { raw: publicKey, sign: async message => ml_dsa65.sign(message, secretKey) }
}

export interface TestKeyPair {
  raw: Uint8Array
  sign(message: Uint8Array): Promise<Uint8Array>
}

export async function newKeyPair(): Promise<TestKeyPair> {
  try {
    const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
    if (!('privateKey' in pair)) throw new Error('测试密钥生成失败')
    return {
      raw: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
      sign: async message => new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message.slice())),
    }
  } catch (error) {
    // 旧 WebView 报 NotSupportedError，Linux 版 WebKit 报 OperationError：都只在夹具准备阶段改用兼容签名；
    // 生产验签仍直接测试，未替换 crypto.subtle。
    if (!(error instanceof DOMException) || !['NotSupportedError', 'OperationError'].includes(error.name)) throw error
    const secret = utils.randomSecretKey()
    return { raw: await getPublicKeyAsync(secret), sign: message => signAsync(message, secret) }
  }
}
