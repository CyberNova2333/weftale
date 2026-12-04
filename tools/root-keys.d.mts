// tools/root-keys.mjs 的类型声明（脚本本身保持纯 JS，便于开发者直接用 node 运行）。
import type { KeyObject } from 'node:crypto'

export interface ListBody {
  format: 1
  seq: number
  issuedAt: number
  expiresAt: number
  publishers: Array<{ name: string; publicKey: string; fingerprint: string }>
  revoked: Array<{ fingerprint: string; revokedAt: number; reason: string }>
}
export interface SignedList { list: ListBody; alg: import('../src/shared/signature-profile.ts').SignatureAlgorithm; signature: string }

export declare function canonicalize(value: unknown): string
export declare function rawPublicKey(keyObject: KeyObject): Uint8Array
export declare function toBase64(bytes: Uint8Array): string
export declare function fingerprint(raw: Uint8Array): string
export declare function nextList(previous: ListBody | undefined, options: {
  now: number
  days: number
  addPublishers?: Array<{ name: string; publicKey: string }>
  revoke?: Array<{ fingerprint: string; reason: string }>
}): ListBody
export declare function signList(list: ListBody, privateKey: KeyObject): SignedList
export declare function verifyList(signed: unknown, keyObject: KeyObject): boolean
export declare function assertOutsideRepo(path: string, repo?: string): void
