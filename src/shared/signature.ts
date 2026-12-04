// SPDX-License-Identifier: AGPL-3.0-only
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_192s } from '@noble/post-quantum/slh-dsa.js'
import { toBytes, type BytesLike } from './bytes.ts'
import { verifyEd25519 } from './ed25519.ts'
import { isSignatureAlgorithm, signatureProfiles } from './signature-profile.ts'

export async function verifySignature(alg: unknown, key: Uint8Array, signature: Uint8Array, message: BytesLike): Promise<boolean> {
  if (!isSignatureAlgorithm(alg)) return false
  const profile = signatureProfiles[alg]
  if (key.length !== profile.publicKey || signature.length !== profile.signature) return false
  if (alg === 'ed25519') return verifyEd25519(key, signature, message)
  const verifier = alg === 'ml-dsa-65' ? ml_dsa65 : slh_dsa_sha2_192s
  return verifier.verify(signature, toBytes(message), key)
}
