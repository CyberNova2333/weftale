// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期只读取开发者提供的公钥和已签名清单，绝不生成替代密钥。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeRootPublicKey, verifySigningList, type SignedSigningList } from '../src/shared/signing-list.ts'
import { toBase64 } from '../src/shared/bytes.ts'
import type { BuildChannel } from '../src/shared/rpm.ts'

export async function readSigningConfig(directory: string, channel: BuildChannel): Promise<{ rootKey?: string; previousRootKey?: string; embedded?: SignedSigningList; registryRoot?: unknown }> {
  const keyFile = join(directory, 'root.pub')
  const listFile = join(directory, 'signing-list.json')
  const registryRootFile = join(directory, 'registry-root.json')
  let registryRoot: unknown
  if (existsSync(registryRootFile)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(registryRootFile, 'utf8'))
    } catch (error) {
      throw new Error('发布未就绪：keys/registry-root.json 格式无效', { cause: error })
    }
    const doc = parsed as { signed?: unknown; signatures?: unknown }
    const signed = doc?.signed as { schema?: unknown; type?: unknown; registry?: unknown; version?: unknown } | undefined
    const valid = Boolean(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && signed && typeof signed === 'object' && !Array.isArray(signed)
      && signed.schema === 1
      && signed.type === 'root'
      && signed.registry === 'weftale.official'
      && typeof signed.version === 'number' && Number.isInteger(signed.version) && signed.version >= 1
      && Array.isArray(doc.signatures) && doc.signatures.length > 0,
    )
    if (!valid) throw new Error('发布未就绪：keys/registry-root.json 格式无效')
    registryRoot = parsed
  }
  if (!existsSync(keyFile) && !existsSync(listFile) && channel === 'debug') {
    return registryRoot !== undefined ? { registryRoot } : {}
  }
  if (!existsSync(keyFile)) throw new Error('发布未就绪：缺少根公钥 keys/root.pub，须由开发者生成并提供')
  if (!existsSync(listFile)) throw new Error('发布未就绪：缺少内嵌签名清单 keys/signing-list.json')
  try {
    const root = decodeRootPublicKey(readFileSync(keyFile, 'utf8'))
    const embedded = await verifySigningList(JSON.parse(readFileSync(listFile, 'utf8')), root)
    const priorFile = join(directory, 'previous-root.pub')
    const previousRootKey = existsSync(priorFile) ? toBase64(decodeRootPublicKey(readFileSync(priorFile, 'utf8'))) : undefined
    return {
      rootKey: toBase64(root),
      ...(previousRootKey && { previousRootKey }),
      embedded,
      ...(registryRoot !== undefined && { registryRoot }),
    }
  } catch (error) {
    throw new Error('发布未就绪：根公钥或内嵌签名清单核验失败', { cause: error })
  }
}
