// 测试用包构造与签名：只在测试里生成临时密钥（TBD 18 J4：测试用临时密钥只存在于测试代码里）。
import { toBase64, toBytes } from '../../src/shared/bytes'
import { sha256 } from '../../src/shared/hash'
import { canonicalize } from '../../src/shared/jcs'
import type { TestKeyPair } from './test-keys'
export { newKeyPair } from './test-keys'

export type FileMap = Record<string, Uint8Array>

export async function rawPublicKey(pair: TestKeyPair): Promise<Uint8Array> {
  return pair.raw.slice()
}

/** 按清单与内容文件组装一个单元的全部文件；files 表自动计算；给了密钥就签名。 */
export async function makeUnit(manifest: Record<string, unknown>, content: Record<string, string | Uint8Array> = {}, keys?: TestKeyPair): Promise<FileMap> {
  const out: FileMap = {}
  const files: Record<string, string> = {}
  for (const [path, data] of Object.entries(content)) {
    out[path] = toBytes(data)
    files[path] = await sha256(out[path]!)
  }
  const pack = { ...manifest, files }
  out['pack.json'] = toBytes(JSON.stringify(pack))
  if (keys) {
    const sig = await keys.sign(toBytes(canonicalize(pack)))
    out['signature.json'] = toBytes(JSON.stringify({ alg: 'ed25519', publicKey: toBase64(await rawPublicKey(keys)), signature: toBase64(sig) }))
  }
  return out
}

export const baseManifest = {
  format: 1, id: 'demo.unit', version: '1.0.0', name: '演示单元', publisher: 'Tester',
  // 代码单元必须声明可清理性（doc-v1.17.0）；数据单元带上也无妨
  persistence: 'none',
} as const
