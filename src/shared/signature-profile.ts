// SPDX-License-Identifier: AGPL-3.0-only
// 根公钥文件沿用原始字节。已登记算法的公钥长度各不相同，封装须同时匹配算法和长度。
export const signatureProfiles = {
  'ml-dsa-65': { publicKey: 1952, signature: 3309 },
  'slh-dsa-sha2-192s': { publicKey: 48, signature: 16224 },
  ed25519: { publicKey: 32, signature: 64 },
} as const

export type SignatureAlgorithm = keyof typeof signatureProfiles
export const dailyAlgorithm = 'ml-dsa-65'

export function isSignatureAlgorithm(value: unknown): value is SignatureAlgorithm {
  return typeof value === 'string' && Object.hasOwn(signatureProfiles, value)
}

export function acceptsPublicKeySize(length: number): boolean {
  return Object.values(signatureProfiles).some(profile => profile.publicKey === length)
}
