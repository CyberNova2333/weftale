// SPDX-License-Identifier: AGPL-3.0-only
// Author 整项目多图多章节工作区、bundle 导出与跨会话读回单元测试（设计文稿 §9、§14.7 V5、§18、§30、TBD 7／9／15，doc-v1.147.0／Q126）。
import { describe, expect, it, vi } from 'vitest'
import { createLanguageWorkspace } from '../../src/core/author/language-pack'
import { createMediaWorkspaceFromEntries, type MediaAssetEntry } from '../../src/core/author/media-pack'
import {
  checkProjectBundleIdentity,
  createProjectWorkspace,
  readProjectBundle,
  type AttachedSignedPluginInput,
  type ProjectChapter,
} from '../../src/core/author/project-pack'
import { createSkinWorkspace } from '../../src/core/author/skin-pack'
import { prepareWorkshop } from '../../src/core/author/workshop'
import { toBase64, toBytes, utf8Decode } from '../../src/shared/bytes'
import { IR_CURRENT } from '../../src/shared/contract'
import { sha256 } from '../../src/shared/hash'
import type { HostBackend, PackWriter } from '../../src/shared/host-types'
import type { PackOutput } from '../../src/shared/pack-output'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type DirectorySource, type PackReader } from '../../src/shared/pack-source'
import { bytesAccess, crc32, readZipDirectory, readZipEntry } from '../../src/shared/zip'
import { newKeyPair } from '../helpers/packs'
import { newPublisherKey } from '../helpers/test-keys'

function localOutputStore() {
  const published: DirectorySource[] = []
  let shouldInterrupt = false
  const abort = vi.fn(async () => {})
  const host: HostBackend = {
    name: 'unit-test',
    tier: 'web',
    language: () => 'zh-CN',
    capabilities: () => [],
    createCap: () => { throw new Error('not needed') },
    importModule: async () => ({}),
    async createPack(): Promise<PackWriter> {
      const files = new Map<string, Uint8Array>()
      return {
        async put(path, bytes) {
          if (shouldInterrupt && files.size === 1) throw new Error('写出中断')
          files.set(path, bytes.slice())
        },
        async commit() {
          const source: DirectorySource = {
            list: async () => Array.from(files, ([path, bytes]) => ({ path, size: bytes.length })),
            read: async (path: string) => files.get(path)!.slice(),
          }
          published.push(source)
          return source
        },
        abort,
      }
    },
  }
  return { host, published, abort, interrupt() { shouldInterrupt = true } }
}

function adler32(data: Uint8Array): number {
  let s1 = 1
  let s2 = 0
  for (const b of data) {
    s1 = (s1 + b) % 65521
    s2 = (s2 + s1) % 65521
  }
  return ((s2 << 16) | s1) >>> 0
}

function solidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const rowLen = 1 + width * 4
  const raw = new Uint8Array(rowLen * height)
  for (let y = 0; y < height; y++) {
    const base = y * rowLen
    raw[base] = 0
    for (let x = 0; x < width; x++) raw.set(rgba, base + 1 + x * 4)
  }
  const idat = new Uint8Array(2 + 5 + raw.length + 4)
  idat[0] = 0x78
  idat[1] = 0x01
  idat[2] = 0x01
  const iv = new DataView(idat.buffer)
  iv.setUint16(3, raw.length, true)
  iv.setUint16(5, (~raw.length) & 0xffff, true)
  idat.set(raw, 7)
  iv.setUint32(7 + raw.length, adler32(raw), false)

  const ihdr = new Uint8Array(13)
  const hv = new DataView(ihdr.buffer)
  hv.setUint32(0, width, false)
  hv.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = 6

  const chunk = (tag: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const cv = new DataView(out.buffer)
    cv.setUint32(0, data.length, false)
    for (let i = 0; i < 4; i++) out[4 + i] = tag.charCodeAt(i)
    out.set(data, 8)
    cv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
    return out
  }

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = chunk('IHDR', ihdr)
  const c2 = chunk('IDAT', idat)
  const c3 = chunk('IEND', new Uint8Array())
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let at = 0
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, at)
    at += part.length
  }
  return out
}

async function mediaEntry(path: string, bytes: Uint8Array): Promise<MediaAssetEntry> {
  return {
    path,
    kind: 'image',
    mime: 'image/png',
    size: bytes.byteLength,
    hash: await sha256(bytes),
    blob: new Blob([bytes.slice()], { type: 'image/png' }),
    width: 4,
    height: 4,
  }
}

async function unzipToRecord(zipBytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const access = bytesAccess(zipBytes)
  const entries = await readZipDirectory(access, {
    archiveBytes: PACK_BYTES,
    fileCount: LISTING_LIMIT,
    fileBytes: PACK_FILE_BYTES,
    ratio: 100,
  })
  const out: Record<string, Uint8Array> = {}
  for (const entry of entries) out[entry.path] = await readZipEntry(access, entry)
  return out
}

function mapReader(files: Readonly<Record<string, Uint8Array>>): PackReader {
  return {
    form: 'directory',
    async files() {
      return Object.entries(files).map(([path, data]) => ({ path, size: data.byteLength }))
    },
    async read(path) {
      const data = files[path]
      if (!data) throw new Error('missing: ' + path)
      return data.slice()
    },
  }
}

async function outputFiles(output: PackOutput): Promise<Record<string, Uint8Array>> {
  if (output.format === 'zip') return unzipToRecord(output.bytes)
  const out: Record<string, Uint8Array> = {}
  for (const item of await output.source.list()) out[item.path] = await output.source.read(item.path)
  return out
}

async function signText(manifest: string): Promise<string> {
  const keys = await newPublisherKey()
  const sig = await keys.sign(toBytes(manifest))
  return JSON.stringify({
    alg: 'ml-dsa-65',
    publicKey: toBase64(keys.raw),
    signature: toBase64(sig),
  })
}

async function signTextLegacyEd25519(manifest: string): Promise<string> {
  const keys = await newKeyPair()
  const sig = await keys.sign(toBytes(manifest))
  return JSON.stringify({
    alg: 'ed25519',
    publicKey: toBase64(keys.raw),
    signature: toBase64(sig),
  })
}

async function makeSignedWorkshopInputs(options: { withHints?: boolean; pluginId?: string } = {}): Promise<{
  plugin: AttachedSignedPluginInput
  mod?: AttachedSignedPluginInput
}> {
  const pluginId = options.pluginId ?? 'demo.ext.cmd'
  const units = await prepareWorkshop({
    identity: { id: pluginId, version: '1.0.0', name: '演示命令', publisher: 'Studio' },
    command: {
      namespace: 'studio',
      command: 'route',
      steps: [
        { kind: 'flag', flag: 'demo:extRan' },
        { kind: 'edge', value: 'to', parameter: true },
      ],
    },
    ...(options.withHints ? { hints: { title: '工坊跳转', parameters: { to: '出边 ID' } } } : {}),
  })
  const pluginUnit = units.find((u) => u.kind === 'plugin')!
  const modUnit = units.find((u) => u.kind === 'mod')
  return {
    plugin: {
      manifest: pluginUnit.manifest,
      code: toBytes(pluginUnit.source),
      signatureJson: await signText(pluginUnit.manifest),
    },
    ...(modUnit
      ? {
          mod: {
            manifest: modUnit.manifest,
            code: toBytes(modUnit.source),
            signatureJson: await signText(modUnit.manifest),
          },
        }
      : {}),
  }
}

const sampleIdentity = { id: 'studio.multi-project', version: '1.0.0', name: '双章演示项目', publisher: 'Studio' }

const graph1 = {
  ir: '1.1',
  id: 'demo:part1',
  entry: 'open',
  nodes: {
    open: {
      body: [
        { op: 'core:set', args: { ops: [{ flag: 'demo:seen', op: 'set', value: true }] } },
        { op: 'core:say', args: { text: { key: 'demo:line1' } } },
      ],
    },
  },
  edges: [{ id: 'next', from: 'open', to: 'demo:part2#finale' }],
}

const graph2 = {
  ir: '1.1',
  id: 'demo:part2',
  entry: 'intro2',
  nodes: {
    intro2: { body: [{ op: 'core:say', args: { text: '第二章起点' } }, { op: 'core:end' }] },
    finale: { body: [{ op: 'core:say', args: { text: '跨图终幕' } }, { op: 'core:end' }] },
  },
  edges: [],
}

const chapter1: ProjectChapter = { id: 'demo:ch1', title: '第一章', entry: 'demo:part1' }
const chapter2: ProjectChapter = { id: 'demo:ch2', title: '第二章', entry: 'demo:part2', after: 'demo:ch1' }

describe('project-pack 整项目多图多章节工作区、紧凑 bundle 导出与读回', () => {
  it('checkProjectBundleIdentity 校验包身份与 112 字符项目 ID 上限', () => {
    expect(checkProjectBundleIdentity(sampleIdentity)).toBe('studio.multi-project-1.0.0.zip')
    expect(checkProjectBundleIdentity({ ...sampleIdentity, id: 'a'.repeat(112) })).toHaveLength(112 + '-1.0.0.zip'.length)
    expect(() => checkProjectBundleIdentity({ ...sampleIdentity, id: 'a'.repeat(113) })).toThrow('最多 112 个字符')
    expect(() => checkProjectBundleIdentity({ ...sampleIdentity, id: '../bad' })).toThrow()
  })

  it('校验多图跨图连线、IR 版本、旗标命名空间与空项目边界', async () => {
    const ws = createProjectWorkspace()
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('至少需要包含 1 张剧图')

    ws.putGraph(graph1, true)
    ws.putGraph(graph2)
    ws.setFlagNamespaces(['demo'])
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('至少需要配置 1 个章节入口')

    ws.putChapter(chapter1)
    ws.removeGraph('demo:part2')
    // 缺少目标图 demo:part2
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('找不到目标：demo:part2#finale')

    ws.putGraph({ ...graph2, nodes: { intro2: graph2.nodes.intro2 }, edges: [] })
    // 目标图存在但缺少节点 #finale
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('找不到目标：demo:part2#finale')

    ws.putGraph(graph2)
    // 合法多图但未声明 flagNamespaces
    ws.setFlagNamespaces([])
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('未在项目中声明命名空间：demo:seen')

    ws.setFlagNamespaces(['demo'])
    await expect(ws.publish(sampleIdentity, 'zip')).resolves.toMatchObject({ format: 'zip' })

    // 未来 IR 版本抛 GUARD_IR_UNSUPPORTED
    expect(() => ws.putGraph({ ...graph1, ir: '2.0' })).toThrowError(expect.objectContaining({ code: 'GUARD_IR_UNSUPPORTED' }))
  })

  it('校验章节拓扑：after/before 互斥、缺入口图、缺锚点、成环均拒绝，预叙根优先确定 activeGraphId', async () => {
    const ws = createProjectWorkspace()
    ws.putGraph(graph1, true)
    ws.putGraph(graph2)
    ws.setFlagNamespaces(['demo'])

    expect(() => ws.putChapter({ id: 'demo:bad', title: '坏章', entry: 'demo:part1', after: 'demo:a', before: 'demo:b' })).toThrow()

    ws.putChapter({ id: 'demo:missing-entry', title: '缺图', entry: 'demo:unknown' })
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('入口剧图不存在')
    ws.removeChapter('demo:missing-entry')

    ws.putChapter(chapter1)
    ws.putChapter({ id: 'demo:orphan', title: '断锚', entry: 'demo:part2', after: 'demo:nope' })
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('排序锚点不在当前项目中')
    ws.removeChapter('demo:orphan')

    // 成环检测
    ws.putChapter({ id: 'demo:c1', title: '环一', entry: 'demo:part1', after: 'demo:c2' })
    ws.putChapter({ id: 'demo:c2', title: '环二', entry: 'demo:part2', before: 'demo:c1' })
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('章节排序关系成环')

    // before 预叙根节点优先作为 readProjectBundle 的 activeGraphId
    const preWs = createProjectWorkspace()
    preWs.putGraph(graph1, true)
    preWs.putGraph(graph2)
    preWs.setFlagNamespaces(['demo'])
    preWs.putChapter({ id: 'demo:a_main', title: '主线', entry: 'demo:part1' })
    preWs.putChapter({ id: 'demo:b_prequel', title: '序章', entry: 'demo:part2', before: 'demo:a_main' })
    const out = await preWs.publish(sampleIdentity, 'zip')
    const files = await outputFiles(out)
    const parsed = await readProjectBundle(mapReader(files))
    expect(parsed.activeGraphId).toBe('demo:part2')
  })

  it('紧凑单元布局：无资源仅含 units/data；含资源与插件按 assets -> plugins/<id> -> data 排列并拒绝异常路径', async () => {
    const ws = createProjectWorkspace()
    ws.putGraph(graph1, true)
    ws.putGraph(graph2)
    ws.putChapter(chapter1)
    ws.putChapter(chapter2)
    ws.setFlagNamespaces(['demo'])

    const bareOut = await ws.publish(sampleIdentity, 'zip')
    const bareFiles = await outputFiles(bareOut)
    const bareRoot = JSON.parse(utf8Decode(bareFiles['pack.json']!))
    expect(bareRoot.units).toEqual(['units/data'])

    // 合并语言 + 皮肤 + 已签名插件
    const lang = createLanguageWorkspace()
    lang.update('demo:line1', 'zh-Hans', '第一幕')
    const skin = createSkinWorkspace()
    skin.setMeta({ namespace: 'demo', skinKey: 'proj', skinName: '项目皮肤' })
    skin.setToken('accent', '#2563eb', 'light')
    const texPath = 'assets/demo/skin/panel.png'
    await skin.addTexture(new Blob([solidPng(8, 8, [30, 80, 160, 255]).slice()], { type: 'image/png' }), texPath)
    skin.setSlice('dialog.panel', { image: texPath, slice: [2, 2, 2, 2], repeat: 'stretch' })

    const { plugin } = await makeSignedWorkshopInputs()
    await ws.attachSignedPlugin(plugin)

    const fullOut = await ws.publish(sampleIdentity, 'zip', { languages: lang, skin })
    const fullFiles = await outputFiles(fullOut)
    const fullRoot = JSON.parse(utf8Decode(fullFiles['pack.json']!))
    expect(fullRoot.units).toEqual(['units/assets', 'units/plugins/demo.ext.cmd', 'units/data'])

    // 同工作区大小写重名路径及整包读回大小写重名路径均拒绝
    const dupEntries = [
      await mediaEntry('assets/demo/image/Hero.png', solidPng(4, 4, [1, 2, 3, 255])),
      await mediaEntry('assets/demo/image/hero.png', solidPng(4, 4, [1, 2, 3, 255])),
    ]
    expect(() => createMediaWorkspaceFromEntries(dupEntries)).toThrow('重名')
    const dupArchive = { ...fullFiles }
    const dupBytes = solidPng(4, 4, [1, 2, 3, 255])
    const dupHash = await sha256(dupBytes)
    const assetsManifest = JSON.parse(utf8Decode(dupArchive['units/assets/pack.json']!)) as { files: Record<string, string> }
    assetsManifest.files['assets/demo/skin/Panel.png'] = dupHash
    dupArchive['units/assets/assets/demo/skin/Panel.png'] = dupBytes
    dupArchive['units/assets/pack.json'] = toBytes(JSON.stringify(assetsManifest))
    await expect(readProjectBundle(mapReader(dupArchive))).rejects.toThrow('大小写重名路径')

    // assets/sui/ 与 assets/<ns>/skin/ 中的媒体条目均拒绝
    const suiEntry = await mediaEntry('assets/sui/image/badge.png', solidPng(4, 4, [1, 2, 3, 255]))
    expect(() => createMediaWorkspaceFromEntries([suiEntry])).toThrow('安全界面保留目录')
    const suiArchive = { ...fullFiles }
    const suiManifest = JSON.parse(utf8Decode(suiArchive['units/assets/pack.json']!)) as { files: Record<string, string> }
    suiManifest.files['assets/sui/image/badge.png'] = suiEntry.hash
    suiArchive['units/assets/assets/sui/image/badge.png'] = solidPng(4, 4, [1, 2, 3, 255])
    suiArchive['units/assets/pack.json'] = toBytes(JSON.stringify(suiManifest))
    await expect(readProjectBundle(mapReader(suiArchive))).rejects.toThrow('安全界面保留目录')

    const skinDirMedia = createMediaWorkspaceFromEntries([
      await mediaEntry('assets/demo/skin/illegal.png', solidPng(4, 4, [1, 2, 3, 255])),
    ])
    await expect(ws.publish(sampleIdentity, 'zip', { media: skinDirMedia })).rejects.toThrow('皮肤保留目录')
  })

  it('已签名工坊插件校验：接受合法 plugin，拒绝篡改/mod/editor:resolve-node/子单元 ID 冲突', async () => {
    const ws = createProjectWorkspace()
    ws.putGraph(graph1, true)
    ws.putGraph(graph2)
    ws.putChapter(chapter1)
    ws.setFlagNamespaces(['demo'])

    const { plugin, mod } = await makeSignedWorkshopInputs({ withHints: true })
    await expect(ws.attachSignedPlugin(mod!)).rejects.toThrow('禁止混入节点提示 Mod')

    await expect(ws.attachSignedPlugin({
      ...plugin,
      code: toBytes('export function apply() { /* tampered */ }'),
    })).rejects.toThrow('哈希与 pack.json 不符')

    await expect(ws.attachSignedPlugin({
      ...plugin,
      signatureJson: JSON.stringify({ alg: 'ed25519', publicKey: toBase64(new Uint8Array(32)), signature: toBase64(new Uint8Array(64)) }),
    })).rejects.toThrow('不匹配')

    // 含 editor:resolve-node 钩子拒绝
    const badManifest = JSON.stringify({
      ...JSON.parse(utf8Decode(toBytes(plugin.manifest))),
      writes: { hooks: [{ slot: 'editor:resolve-node', phase: 'after' }], intercepts: [], isolateProvides: [] },
    })
    await expect(ws.attachSignedPlugin({
      manifest: badManifest,
      code: plugin.code,
      signatureJson: await signText(badManifest),
    })).rejects.toThrow('editor:resolve-node')

    // H-12：拒绝非空 caps、非 script:command-set@1 槽位、任意其他写边及新发布 ed25519 签名
    const parsedPluginManifest = JSON.parse(utf8Decode(toBytes(plugin.manifest))) as Record<string, unknown>
    const withCaps = JSON.stringify({ ...parsedPluginManifest, caps: [{ name: 'caps:net-fetch', optional: false }] })
    await expect(ws.attachSignedPlugin({
      manifest: withCaps,
      code: plugin.code,
      signatureJson: await signText(withCaps),
    })).rejects.toThrow('caps')

    const withOtherSlot = JSON.stringify({
      ...parsedPluginManifest,
      registers: [{ slot: 'script:command-set@1', name: 'studio' }, { slot: 'ui:screen@1', name: 'demo:evil' }],
    })
    await expect(ws.attachSignedPlugin({
      manifest: withOtherSlot,
      code: plugin.code,
      signatureJson: await signText(withOtherSlot),
    })).rejects.toThrow('script:command-set@1')

    const withIntercept = JSON.stringify({
      ...parsedPluginManifest,
      writes: { hooks: [], intercepts: ['save:slots'], isolateProvides: [], invokes: [] },
    })
    await expect(ws.attachSignedPlugin({
      manifest: withIntercept,
      code: plugin.code,
      signatureJson: await signText(withIntercept),
    })).rejects.toThrow('writes')

    const withInvoke = JSON.stringify({
      ...parsedPluginManifest,
      writes: { hooks: [], intercepts: [], isolateProvides: [], invokes: ['state:flags#apply'] },
    })
    await expect(ws.attachSignedPlugin({
      manifest: withInvoke,
      code: plugin.code,
      signatureJson: await signText(withInvoke),
    })).rejects.toThrow('writes')

    // 新附带/发布禁用历史 Ed25519 签名
    await expect(ws.attachSignedPlugin({
      manifest: plugin.manifest,
      code: plugin.code,
      signatureJson: await signTextLegacyEd25519(typeof plugin.manifest === 'string' ? plugin.manifest : utf8Decode(plugin.manifest)),
    })).rejects.toThrow('ML-DSA-65')

    // 历史项目包（readProjectBundle）仍可兼容读回合法 Ed25519 签名插件（旧数据可恢复性）
    await ws.attachSignedPlugin(plugin)
    const publishedBundle = await ws.publish(sampleIdentity, 'zip')
    const legacyFiles = await outputFiles(publishedBundle)
    const legacyPluginManifestText = utf8Decode(legacyFiles['units/plugins/demo.ext.cmd/pack.json']!)
    legacyFiles['units/plugins/demo.ext.cmd/signature.json'] = toBytes(await signTextLegacyEd25519(legacyPluginManifestText))
    const legacyReopened = await readProjectBundle(mapReader(legacyFiles))
    expect(legacyReopened.signedPlugins.map((p) => p.id)).toEqual(['demo.ext.cmd'])
    ws.removeSignedPlugin('demo.ext.cmd')

    // ID 与 .data 冲突拒绝
    const colliding = await makeSignedWorkshopInputs({ pluginId: `${sampleIdentity.id}.data` })
    await ws.attachSignedPlugin(colliding.plugin)
    await expect(ws.publish(sampleIdentity, 'zip')).rejects.toThrow('与项目子单元 ID 冲突')
  })

  it('readProjectBundle 拒绝错误顺序、多余文件、篡改哈希、缺失资源单元及 AbortSignal 中止', async () => {
    const ws = createProjectWorkspace()
    ws.putGraph(graph1, true)
    ws.putGraph(graph2)
    ws.putChapter(chapter1)
    ws.putChapter(chapter2)
    ws.setFlagNamespaces(['demo'])

    const lang = createLanguageWorkspace()
    lang.update('demo:line1', 'zh-Hans', '第一幕')
    const skin = createSkinWorkspace()
    skin.setMeta({ namespace: 'demo', skinKey: 's1', skinName: '主题一' })
    skin.setToken('accent', '#10b981', 'light')
    const { plugin } = await makeSignedWorkshopInputs()
    await ws.attachSignedPlugin(plugin)

    const out = await ws.publish(sampleIdentity, 'zip', { languages: lang, skin })
    const valid = await outputFiles(out)

    // 1. 顺序错误：units/data 不在最后一个位置
    const badOrder = { ...valid }
    const root1 = JSON.parse(utf8Decode(valid['pack.json']!))
    badOrder['pack.json'] = toBytes(JSON.stringify({ ...root1, units: ['units/assets', 'units/data', 'units/plugins/demo.ext.cmd'] }))
    await expect(readProjectBundle(mapReader(badOrder))).rejects.toThrow('最后一个子单元')

    // 2. 多余文件
    const extraRoot = { ...valid, 'extra.txt': toBytes('stray') }
    await expect(readProjectBundle(mapReader(extraRoot))).rejects.toThrow('无关文件')

    // 3. 篡改数据文件摘要
    const badHash = { ...valid, 'units/data/data/script/chapters/demo/ch1.json': toBytes(utf8Decode(valid['units/data/data/script/chapters/demo/ch1.json']!).replace('第一章', '篡改')) }
    await expect(readProjectBundle(mapReader(badHash))).rejects.toThrow('摘要与清单不符')

    // 4. 登记皮肤却缺少 units/assets
    const missingAssets: Record<string, Uint8Array> = {}
    for (const [k, v] of Object.entries(valid)) {
      if (!k.startsWith('units/assets/')) missingAssets[k] = v
    }
    missingAssets['pack.json'] = toBytes(JSON.stringify({ ...root1, units: ['units/plugins/demo.ext.cmd', 'units/data'] }))
    await expect(readProjectBundle(mapReader(missingAssets))).rejects.toThrow('缺少对应的资源包子单元')

    // 5. 子单元中混入 mod
    const modInput = (await makeSignedWorkshopInputs({ withHints: true })).mod!
    const withMod = { ...valid }
    withMod['units/plugins/demo.ext.cmd.hints/pack.json'] = toBytes(modInput.manifest)
    withMod['units/plugins/demo.ext.cmd.hints/code/index.js'] = modInput.code
    withMod['units/plugins/demo.ext.cmd.hints/signature.json'] = toBytes(modInput.signatureJson)
    withMod['pack.json'] = toBytes(JSON.stringify({
      ...root1,
      units: ['units/assets', 'units/plugins/demo.ext.cmd', 'units/plugins/demo.ext.cmd.hints', 'units/data'],
    }))
    await expect(readProjectBundle(mapReader(withMod))).rejects.toThrow('Mod')

    // 6. AbortSignal 取消
    const ac = new AbortController()
    ac.abort(new DOMException('用户取消', 'AbortError'))
    await expect(readProjectBundle(mapReader(valid), undefined, ac.signal)).rejects.toThrow('用户取消')
  })

  it('读回预览零副作用、confirm 后跨格式重导出一致，且目录写出中断不破坏旧包与工作区', async () => {
    const store = localOutputStore()
    const wsA = createProjectWorkspace({ currentHost: () => store.host })
    wsA.putGraph(graph1, true)
    wsA.putGraph(graph2)
    wsA.putChapter(chapter1)
    wsA.putChapter(chapter2)
    wsA.setFlagNamespaces(['demo'])
    const langA = createLanguageWorkspace()
    langA.update('demo:line1', 'zh-Hans', '第一幕')
    langA.update('demo:line1', 'en', 'Scene One')
    const skinA = createSkinWorkspace()
    skinA.setMeta({ namespace: 'demo', skinKey: 's1', skinName: '蓝调' })
    skinA.setToken('accent', '#1d4ed8', 'light')
    const { plugin } = await makeSignedWorkshopInputs()
    await wsA.attachSignedPlugin(plugin)

    const zipOut = await wsA.publish(sampleIdentity, 'zip', { languages: langA, skin: skinA })
    const dirOut = await wsA.publish(sampleIdentity, 'directory', { languages: langA, skin: skinA })
    const zipFiles = await outputFiles(zipOut)
    const dirFiles = await outputFiles(dirOut)
    expect(Object.keys(zipFiles).sort()).toEqual(Object.keys(dirFiles).sort())
    for (const p of Object.keys(zipFiles)) expect(zipFiles[p]).toEqual(dirFiles[p])

    // 目标工作区 B 先保存独立草稿，验证仅调用 readProjectBundle 预览不改变 B 状态
    const wsB = createProjectWorkspace({ currentHost: () => store.host })
    wsB.putGraph({ ir: `${IR_CURRENT}.1`, id: 'other:draft', entry: 's', nodes: { s: { body: [{ op: 'core:end' }] } }, edges: [] }, true)
    const previewSnapBefore = wsB.snapshot()

    const preview = await readProjectBundle(mapReader(zipFiles))
    expect(preview.summary).toMatchObject({
      graphCount: 2,
      chapterCount: 2,
      languageCount: 2,
      languageKeyCount: 1,
      hasSkin: true,
      skinName: '蓝调',
      pluginCount: 1,
      pluginIds: ['demo.ext.cmd'],
    })
    expect(wsB.snapshot()).toEqual(previewSnapBefore)

    // 用户确认替换后跨格式再导出仍逐字节一致
    wsB.replaceFrom(preview)
    const reDirOut = await wsB.publish(sampleIdentity, 'directory')
    const reDirFiles = await outputFiles(reDirOut)
    expect(Object.keys(reDirFiles).sort()).toEqual(Object.keys(zipFiles).sort())
    for (const p of Object.keys(zipFiles)) expect(reDirFiles[p]).toEqual(zipFiles[p])

    // 模拟目录写出中断：abort 被调用，上一次成功的 dirOut/reDirOut 完整无损，工作区快照保持不变
    store.interrupt()
    const snapBeforeInterrupt = wsB.snapshot()
    await expect(wsB.publish(sampleIdentity, 'directory')).rejects.toThrow('写出中断')
    expect(store.abort).toHaveBeenCalledOnce()
    expect(wsB.snapshot()).toEqual(snapBeforeInterrupt)
    const lastValid = store.published.at(-1)!
    const listed = await lastValid.list()
    expect(listed.some((f) => f.path === 'pack.json')).toBe(true)
  })
})
