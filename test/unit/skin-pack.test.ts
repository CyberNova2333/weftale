// SPDX-License-Identifier: AGPL-3.0-only
// Author 皮肤资源包工作区单元测试（设计文稿 §9、§18、TBD 7、Q85／Q87／Q90，doc-v1.144.0）。
import { describe, expect, it } from 'vitest'
import {
  checkBundleIdentity,
  checkSkinMeta,
  checkSkinTexturePath,
  createSkinWorkspace,
  isListSkinTarget,
  readSkinBundle,
} from '../../src/core/author/skin-pack'
import { utf8Decode, toBytes } from '../../src/shared/bytes'
import { IR_CURRENT } from '../../src/shared/contract'
import { sha256 } from '../../src/shared/hash'
import { LISTING_LIMIT, PACK_BYTES, PACK_FILE_BYTES, type PackReader } from '../../src/shared/pack-source'
import { bytesAccess, crc32, readZipDirectory, readZipEntry } from '../../src/shared/zip'

const PNG_BASE_CHUNKS = {
  adler32(data: Uint8Array): number {
    let s1 = 1
    let s2 = 0
    for (const b of data) {
      s1 = (s1 + b) % 65521
      s2 = (s2 + s1) % 65521
    }
    return ((s2 << 16) | s1) >>> 0
  },
}

/** 构造自包含的纯色 RGBA PNG 测试夹具（无外部二进制资源）。 */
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
  iv.setUint32(7 + raw.length, PNG_BASE_CHUNKS.adler32(raw), false)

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

function pngBlob(bytes: Uint8Array): Blob {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy], { type: 'image/png' })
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

function mapReader(files: Readonly<Record<string, Uint8Array>>, onRead?: (path: string) => void): PackReader {
  return {
    form: 'directory',
    async files() {
      return Object.entries(files).map(([path, data]) => ({ path, size: data.byteLength }))
    },
    async read(path) {
      onRead?.(path)
      const data = files[path]
      if (!data) throw new Error('missing: ' + path)
      return data.slice()
    },
  }
}

async function resignUnit(
  files: Record<string, Uint8Array>,
  prefix: 'units/assets/' | 'units/data/',
  mutateManifest?: (manifest: Record<string, unknown>) => void,
) {
  const manifest = JSON.parse(utf8Decode(files[prefix + 'pack.json']!)) as Record<string, unknown>
  const hashes: Record<string, string> = {}
  for (const [path, data] of Object.entries(files)) {
    if (!path.startsWith(prefix) || path === prefix + 'pack.json') continue
    hashes[path.slice(prefix.length)] = await sha256(data)
  }
  manifest.files = hashes
  mutateManifest?.(manifest)
  files[prefix + 'pack.json'] = toBytes(JSON.stringify(manifest))
}

const sampleIdentity = { id: 'demo.skin-bundle', name: '夜空皮肤包', version: '1.0.0', publisher: 'Studio' }
const texSlice = 'assets/demo/skin/textures/panel.png'
const texFill = 'assets/demo/skin/textures/button-bg.png'
const texIcon = 'assets/demo/skin/textures/icon.png'

async function buildSampleArchive(): Promise<Record<string, Uint8Array>> {
  const work = createSkinWorkspace()
  work.setMeta({ namespace: 'demo', skinKey: 'night', skinName: '夜空皮肤' })
  work.setTokenMode('themed')
  work.setToken('accent', '#1e40af', 'light')
  work.setToken('accent', '#93c5fd', 'dark')
  await work.addTexture(pngBlob(solidPng(16, 16, [20, 40, 80, 255])), texSlice)
  await work.addTexture(pngBlob(solidPng(12, 12, [10, 120, 90, 255])), texFill)
  await work.addTexture(pngBlob(solidPng(8, 8, [255, 220, 100, 255])), texIcon)
  work.setSlice('dialog.panel', { image: texSlice, slice: [4, 4, 4, 4], repeat: 'stretch' })
  work.setControl('explore.button.items', {
    background: '#1d4ed8',
    color: '#ffffff',
    fill: { image: texFill, fit: 'cover' },
    icon: texIcon,
    position: { landscape: { anchor: 'bottom-right', x: -16, y: -12 } },
  })
  work.setControl('collection.card.shop', { background: '#fef3c7', borderColor: '#d97706' })
  const output = await work.publish(sampleIdentity, 'zip')
  if (output.format !== 'zip') throw new Error('expected zip output')
  return unzipToRecord(output.bytes)
}

describe('skin-pack 元数据、路径、规则校验与标准 bundle 构造', () => {
  it('checkSkinMeta 拒绝保留命名空间与非法皮肤键名/显示名', () => {
    expect(checkSkinMeta({ namespace: 'demo', skinKey: 'dawn-1', skinName: '  黎明皮肤  ' })).toEqual({
      namespace: 'demo',
      skinKey: 'dawn-1',
      skinName: '黎明皮肤',
    })
    for (const badNs of ['core', 'sui', 'Demo', '../bad', '']) {
      expect(() => checkSkinMeta({ namespace: badNs, skinKey: 'ok', skinName: '合法' })).toThrow()
    }
    for (const badKey of ['a/b', 'BadKey', '../key', '']) {
      expect(() => checkSkinMeta({ namespace: 'demo', skinKey: badKey, skinName: '合法' })).toThrow()
    }
    expect(() => checkSkinMeta({ namespace: 'demo', skinKey: 'ok', skinName: '   ' })).toThrow()
    expect(() => checkSkinMeta({ namespace: 'demo', skinKey: 'ok', skinName: 'a'.repeat(65) })).toThrow()
  })

  it('checkSkinTexturePath 与 checkBundleIdentity 拦截安全 UI 路径、跨命名空间与超长 ID', () => {
    expect(() => checkSkinTexturePath('assets/demo/skin/panel.png', 'demo')).not.toThrow()
    expect(() => checkSkinTexturePath('assets/demo/skin/sub/btn.PNG', 'demo')).not.toThrow()
    for (const badPath of [
      'assets/sui/skin/btn.png',
      'assets/other/skin/btn.png',
      'assets/demo/image/btn.png',
      'assets/demo/skin/btn.webp',
      'assets/demo/skin/../btn.png',
    ]) {
      expect(() => checkSkinTexturePath(badPath, 'demo')).toThrow()
    }

    const maxValid = { ...sampleIdentity, id: 'a.' + 'x'.repeat(118) }
    expect(maxValid.id.length).toBe(120)
    expect(checkBundleIdentity(maxValid)).toBe(`${maxValid.id}-${maxValid.version}.zip`)
    expect(() => checkBundleIdentity({ ...sampleIdentity, id: 'a.' + 'x'.repeat(119) })).toThrow('120')
  })

  it('tokens 的 flat/themed 模式切换与非法色值/变量名隔离', () => {
    const work = createSkinWorkspace()
    expect(work.setToken('accent', '#1e40af')).toBe('#1e40af')
    expect(work.snapshot().tokens).toEqual({ light: { accent: '#1e40af' }, dark: { accent: '#1e40af' } })
    expect(work.previewData().tokensJson).toEqual({ accent: '#1e40af' })

    expect(() => work.setToken('not-allowlisted', '#000000')).toThrow()
    expect(() => work.setToken('accent', 'url(https://bad.invalid/x)')).toThrow()
    expect(work.snapshot().tokens.light.accent).toBe('#1e40af')

    work.setTokenMode('themed')
    work.setToken('accent', '#0f172a', 'dark')
    expect(work.previewData().tokensJson).toEqual({ light: { accent: '#1e40af' }, dark: { accent: '#0f172a' } })
    work.setTokenMode('flat')
    expect(work.snapshot().tokens).toEqual({ light: { accent: '#1e40af' }, dark: { accent: '#1e40af' } })
  })

  it('九宫格与控件 Q85 互斥、Q87 列表项禁 position、贴图引用保护与命名空间切换', async () => {
    const work = createSkinWorkspace()
    expect(isListSkinTarget('collection.card.shop')).toBe(true)
    expect(isListSkinTarget('explore.hotspot')).toBe(true)
    expect(isListSkinTarget('home.button.enter')).toBe(true)
    expect(isListSkinTarget('explore.button.items')).toBe(false)

    // 空工作区禁止发布
    await expect(work.publish(sampleIdentity, 'zip')).rejects.toThrow('请先设置至少一项')

    // 缺少贴图时拒绝 slices / controls.fill / controls.icon
    expect(() => work.setSlice('dialog.panel', { image: texSlice, slice: [2, 2, 2, 2] })).toThrow('PNG 贴图')
    expect(() => work.setControl('explore.button.items', { fill: { image: texFill, fit: 'cover' } })).toThrow('PNG 贴图')
    expect(() => work.setControl('explore.button.items', { icon: texIcon })).toThrow('PNG 贴图')

    // Q87：列表项与探索热区拒绝 position
    expect(() => work.setControl('collection.card.shop', {
      background: '#111111',
      position: { landscape: { anchor: 'center', x: 0, y: 0 } },
    })).toThrow('Q87')
    expect(() => work.setControl('explore.hotspot', {
      background: '#111111',
      position: { portrait: { anchor: 'top-left', x: 4, y: 4 } },
    })).toThrow('Q87')

    await work.addTexture(pngBlob(solidPng(16, 16, [1, 2, 3, 255])), texSlice)
    await work.addTexture(pngBlob(solidPng(12, 12, [4, 5, 6, 255])), texFill)
    await work.addTexture(pngBlob(solidPng(8, 8, [7, 8, 9, 255])), texIcon)

    // 已有贴图时不可更换命名空间
    expect(() => work.setMeta({ namespace: 'other', skinKey: 'k', skinName: '换名' })).toThrow('先移除现有贴图')

    // Q85：同一皮肤名不可同时存在 slices 与 control.fill
    work.setSlice('dialog.panel', { image: texSlice, slice: [3, 3, 3, 3], repeat: 'round' })
    expect(() => work.setControl('dialog.panel', { fill: { image: texFill, fit: 'stretch' } })).toThrow('Q85')
    expect(() => work.removeTexture(texSlice)).toThrow('九宫格')

    work.setControl('explore.button.items', { fill: { image: texFill, fit: 'cover' }, icon: texIcon })
    expect(() => work.setSlice('explore.button.items', { image: texSlice, slice: [2, 2, 2, 2] })).toThrow('Q85')
    expect(() => work.removeTexture(texFill)).toThrow('fill')
    expect(() => work.removeTexture(texIcon)).toThrow('icon')

    expect(work.removeControl('explore.button.items')).toBe(true)
    expect(work.removeSlice('dialog.panel')).toBe(true)
    expect(work.removeTexture(texSlice)).toBe(true)
    expect(work.removeTexture(texFill)).toBe(true)
    expect(work.removeTexture(texIcon)).toBe(true)
    expect(() => work.setMeta({ namespace: 'other', skinKey: 'k', skinName: '可换名' })).not.toThrow()
  })

  it('导出标准 bundle 并逐文件核验双子单元清单与 SHA-256 摘要', async () => {
    const files = await buildSampleArchive()
    const rootManifest = JSON.parse(utf8Decode(files['pack.json']!)) as Record<string, unknown>
    expect(rootManifest).toEqual({
      format: 1,
      kind: 'bundle',
      id: sampleIdentity.id,
      version: sampleIdentity.version,
      name: sampleIdentity.name,
      publisher: sampleIdentity.publisher,
      units: ['units/assets', 'units/data'],
    })

    const assetManifest = JSON.parse(utf8Decode(files['units/assets/pack.json']!)) as {
      kind: string
      id: string
      ir: string
      files: Record<string, string>
    }
    const dataManifest = JSON.parse(utf8Decode(files['units/data/pack.json']!)) as {
      kind: string
      id: string
      ir: string
      files: Record<string, string>
    }
    expect(assetManifest.kind).toBe('resourcepack')
    expect(assetManifest.id).toBe(`${sampleIdentity.id}.assets`)
    expect(assetManifest.ir).toBe('^' + IR_CURRENT)
    expect(dataManifest.kind).toBe('datapack')
    expect(dataManifest.id).toBe(`${sampleIdentity.id}.data`)
    expect(dataManifest.ir).toBe('^' + IR_CURRENT)

    expect(Object.keys(assetManifest.files).sort()).toEqual([
      'assets/demo/skin/controls.json',
      'assets/demo/skin/slices.json',
      'assets/demo/skin/tokens.json',
      texFill,
      texIcon,
      texSlice,
    ].sort())
    expect(Object.keys(dataManifest.files)).toEqual(['data/ui/skins/demo/night.json'])

    for (const [rel, expectedHash] of Object.entries(assetManifest.files)) {
      const actual = files[`units/assets/${rel}`]
      expect(actual).toBeDefined()
      expect(await sha256(actual!)).toBe(expectedHash)
    }
    for (const [rel, expectedHash] of Object.entries(dataManifest.files)) {
      const actual = files[`units/data/${rel}`]
      expect(actual).toBeDefined()
      expect(await sha256(actual!)).toBe(expectedHash)
    }

    const skinData = JSON.parse(utf8Decode(files['units/data/data/ui/skins/demo/night.json']!))
    expect(skinData).toEqual({
      value: {
        name: '夜空皮肤',
        tokens: 'assets/demo/skin/tokens.json',
        slices: 'assets/demo/skin/slices.json',
        controls: 'assets/demo/skin/controls.json',
      },
    })
  })
})

describe('readSkinBundle 读回核验与异常包拒绝', () => {
  it('完整读回导出 bundle 并保留 metadata、tokens、slices、controls 与贴图尺寸', async () => {
    const files = await buildSampleArchive()
    const read = await readSkinBundle(mapReader(files), () => undefined)
    expect(read.identity).toEqual(sampleIdentity)
    expect(read.meta).toEqual({ namespace: 'demo', skinKey: 'night', skinName: '夜空皮肤' })
    expect(read.tokenCount).toBe(1)
    expect(read.sliceCount).toBe(1)
    expect(read.controlCount).toBe(2)
    expect(read.textureCount).toBe(3)
    const snap = read.workspace.snapshot()
    expect(snap.tokenMode).toBe('themed')
    expect(snap.tokens).toEqual({ light: { accent: '#1e40af' }, dark: { accent: '#93c5fd' } })
    expect(snap.textures.find(t => t.path === texSlice)).toMatchObject({ width: 16, height: 16 })
  })

  it('拒绝畸形根清单、多余文件、危险 files 键、摘要篡改与非法规则包', async () => {
    const base = await buildSampleArchive()
    const clone = (): Record<string, Uint8Array> => Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v.slice()]))

    // 1. 非 bundle 根清单
    {
      const f = clone()
      const root = JSON.parse(utf8Decode(f['pack.json']!)) as Record<string, unknown>
      root.kind = 'datapack'
      f['pack.json'] = toBytes(JSON.stringify(root))
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('bundle')
    }

    // 2. 根目录包含无关文件
    {
      const f = clone()
      f['rogue.txt'] = toBytes('oops')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('无关文件')
    }

    // 3. 子单元 files 表包含 pack.json 或 signature.json
    for (const forbiddenKey of ['pack.json', 'signature.json']) {
      const f = clone()
      const m = JSON.parse(utf8Decode(f['units/data/pack.json']!)) as { files: Record<string, string> }
      m.files[forbiddenKey] = 'a'.repeat(64)
      f['units/data/pack.json'] = toBytes(JSON.stringify(m))
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('非法文件路径')
    }

    // 4. 摘要与文件内容不符
    {
      const f = clone()
      f['units/assets/assets/demo/skin/tokens.json'] = toBytes('{"accent":"#ffffff"}')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('摘要与清单不符')
    }

    // 5. 包含 assets/sui/ 安全 UI 保留路径
    {
      const f = clone()
      f['units/assets/assets/sui/skin/hack.png'] = solidPng(4, 4, [255, 0, 0, 255])
      await resignUnit(f, 'units/assets/')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('安全界面')
    }

    // 6. 包含非皮肤 JSON 或非 PNG 的多余文件
    {
      const f = clone()
      f['units/assets/assets/demo/skin/readme.txt'] = toBytes('extra')
      await resignUnit(f, 'units/assets/')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('多余文件')
    }

    // 7. 同名冲突（slices.json 与 controls.json fill 违反 Q85）
    {
      const f = clone()
      f['units/assets/assets/demo/skin/controls.json'] = toBytes(JSON.stringify({
        'dialog.panel': { fill: { image: texFill, fit: 'cover' } },
      }))
      await resignUnit(f, 'units/assets/')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('Q85')
    }

    // 8. 列表项携带 position（违反 Q87）
    {
      const f = clone()
      f['units/assets/assets/demo/skin/controls.json'] = toBytes(JSON.stringify({
        'collection.card.shop': { position: { landscape: { anchor: 'center', x: 0, y: 0 } } },
      }))
      await resignUnit(f, 'units/assets/')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('Q87')
    }

    // 9. data 子单元出现非皮肤登记路径
    {
      const f = clone()
      delete f['units/data/data/ui/skins/demo/night.json']
      f['units/data/data/other/bad.json'] = toBytes('{}')
      await resignUnit(f, 'units/data/')
      await expect(readSkinBundle(mapReader(f), () => undefined)).rejects.toThrow('非皮肤登记路径')
    }

    // 10. AbortSignal 取消读回（预设已取消 & 读取中途取消）
    {
      const ac1 = new AbortController()
      ac1.abort()
      await expect(readSkinBundle(mapReader(clone()), () => undefined, ac1.signal)).rejects.toThrow()

      const ac2 = new AbortController()
      await expect(
        readSkinBundle(
          mapReader(clone(), p => {
            if (p.includes('controls.json')) ac2.abort()
          }),
          () => undefined,
          ac2.signal,
        ),
      ).rejects.toThrow()
    }
  })
})
