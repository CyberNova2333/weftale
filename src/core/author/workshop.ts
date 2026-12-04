// SPDX-License-Identifier: AGPL-3.0-only
import { fromBase64, toBytes } from '../../shared/bytes'
import { verifySignature } from '../../shared/signature'
import { sha256 } from '../../shared/hash'
import { canonicalize } from '../../shared/jcs'
import { PACK_FILE_BYTES } from '../../shared/pack-source'
import { packFilename, publishPack, type PackFormat, type PackIdentity } from '../../shared/pack-output'
import type { HostBackend } from '../../shared/host-types'
import { checkCommand, commandSource, readCommandSource, hintSource, type WorkshopCommand, type WorkshopHints } from './workshop-source'

export type WorkshopSignature = { mode: 'signed'; json: string } | { mode: 'unsigned-test' }
export interface WorkshopDraft {
  identity: PackIdentity
  command: WorkshopCommand
  source?: string
  hints?: WorkshopHints
}

const entry = 'code/index.js'

export async function verifyWorkshopSignature(json: string, manifest: string, newPublication = false) {
  try {
    const value = JSON.parse(json)
    if (value && !(newPublication && value.alg === 'ed25519') && typeof value.publicKey === 'string' && typeof value.signature === 'string'
      && Object.keys(value).length === 3 && await verifySignature(value.alg, fromBase64(value.publicKey), fromBase64(value.signature), manifest)) {
      return toBytes(canonicalize(value))
    }
  } catch { /* 无效的外部签名文件与错配签名都不能用于发布。 */ }
  throw new Error('signature.json 与这份待签清单不匹配，请核对待签清单。新发布请使用 ML-DSA-65，离线托底可使用 SLH-DSA-SHA2-192s。')
}

async function prepareUnit(identity: PackIdentity, source: string, kind: 'plugin' | 'mod', namespace: string, host?: HostBackend) {
  const filename = packFilename(identity)
  const code = toBytes(source)
  if (code.length > PACK_FILE_BYTES) throw new Error('code/index.js 超出单文件大小限制。')
  const slot = kind === 'plugin' ? 'script:command-set@1' : 'editor:resolve-node'
  const manifest = canonicalize({
    id: identity.id, version: identity.version, name: identity.name, publisher: identity.publisher, format: 1, kind, entry, files: { [entry]: await sha256(code) }, persistence: 'none', budget: {},
    targets: [kind === 'plugin' ? 'scriptplay@1' : 'author@1'],
    registers: kind === 'plugin' ? [{ slot, name: namespace }] : [],
    writes: { hooks: kind === 'mod' ? [{ slot, phase: 'after' }] : [], intercepts: [], isolateProvides: [] },
  })
  const pack = toBytes(manifest)
  if (pack.length > PACK_FILE_BYTES) throw new Error('pack.json 超出单文件大小限制。')
  return {
    id: identity.id, kind, manifest, source,
    async publish(format: PackFormat, signature: WorkshopSignature) {
      const files: Record<string, Uint8Array> = { 'pack.json': pack, [entry]: code }
      if (signature?.mode === 'signed') files['signature.json'] = await verifyWorkshopSignature(signature.json, manifest, true)
      else if (signature?.mode !== 'unsigned-test') throw new Error('请选择作者签名或显式选择未签名测试包。')
      return publishPack(files, filename, format, host)
    },
  }
}
export type WorkshopUnit = Awaited<ReturnType<typeof prepareUnit>>

export async function prepareWorkshop(draft: WorkshopDraft, host?: HostBackend): Promise<WorkshopUnit[]> {
  const { command, hints, identity, source } = structuredClone(draft)
  checkCommand(command)
  const generated = commandSource(command)
  if (source !== undefined && commandSource(readCommandSource(source)) !== generated) throw new Error('命令源码与积木尚未同步。')
  const files: { identity: PackIdentity; source: string; kind: 'plugin' | 'mod' }[] = [
    { identity, source: source ?? generated, kind: 'plugin' },
  ]
  if (hints) files.push({ identity: { ...identity, id: identity.id + '.hints', name: identity.name + ' · 节点提示' },
    source: hintSource(command, hints), kind: 'mod' })
  return Promise.all(files.map(unit => prepareUnit(unit.identity, unit.source, unit.kind, command.namespace, host)))
}
