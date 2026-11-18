// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 依赖浏览器自带解码器的三个内置解码器（设计文稿 §19.8 S1、附录 D Q56／Q57，doc-v1.45.0）：
// image（标准图像 → ImageBitmap）、font（→ 未装入文档的 FontFace）、audio（标准音频经 decodeAudioData → 整段 PCM）。
// 二进制格式（HCA、字体子集）一律走隔离环境里的 acgcore（S1、Q57），见下方的两个内置变体生成器。
import { toHex } from '../../shared/bytes'
import { sha256Bytes } from '../../shared/hash'
import { AssetError, type Decoder, type Pcm, type VariantProducer } from './pipeline'
import type { IsolatedMedia } from './isolated'

const missing = (api: string) => new AssetError('unsupported', `当前环境没有 ${api}`)

/** image：交浏览器解码；句柄副本由管线经 createImageBitmap(主份) 另做（Q56）。 */
export const imageDecoder: Decoder = {
  version: '1',
  async decode(bytes) {
    if (typeof createImageBitmap !== 'function') throw missing('createImageBitmap')
    return createImageBitmap(new Blob([bytes.slice()]))
  },
}

/** font：family 按字体字节的 sha256 摘要生成（Q57，doc-v1.45.0），解码时即 load()，坏字体在取用时报错。 */
export const fontDecoder: Decoder = {
  version: '1',
  async decode(bytes) {
    if (typeof FontFace !== 'function') throw missing('FontFace')
    const family = `asset-${toHex(await sha256Bytes(bytes)).slice(0, 12)}`
    const face = new FontFace(family, bytes.slice())
    await face.load()
    return face
  },
}

/** decodeAudioData 会重采样到上下文的采样率；取 48 kHz，Web Audio 播放时再按设备采样率换算。 */
const AUDIO_DECODE_RATE = 48000

/** audio：标准音频格式经浏览器 decodeAudioData 整段解码（Q56）。 */
export const audioDecoder: Decoder = {
  version: '1',
  async decode(bytes): Promise<Pcm> {
    if (typeof OfflineAudioContext !== 'function') throw missing('OfflineAudioContext')
    const ctx = new OfflineAudioContext(1, 1, AUDIO_DECODE_RATE)
    const buffer = await ctx.decodeAudioData(bytes.slice().buffer)
    const channels: Float32Array[] = []
    for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i).slice())
    return { sampleRate: buffer.sampleRate, channels }
  },
}

export const MEDIA_DECODERS: Readonly<Record<'image' | 'font' | 'audio', Decoder>> = {
  image: imageDecoder,
  font: fontDecoder,
  audio: audioDecoder,
}

/**
 * 内置变体生成器 hca-pcm（Q56／Q57）：源文件为 HCA 时在隔离环境的常驻会话里用 acgcore 整段解码为 PCM，循环点随之交付。
 * 密钥取自与源文件同一资源包内的 <VPath>.meta.json（{ "hcaKey": "<16 位十六进制>" }）；仓库不含任何密钥。
 */
export function hcaProducer(media: IsolatedMedia, checkDecoded: (vpath: string, size: number) => void = () => {}): VariantProducer {
  return {
    version: '1',
    async produce({ vpath, bytes }, { meta, signal }) {
      const info = (await meta()) as { hcaKey?: unknown } | undefined
      let key: bigint | undefined
      if (info !== undefined && info !== null && typeof info === 'object' && info.hcaKey !== undefined) {
        if (typeof info.hcaKey !== 'string' || !/^[0-9a-fA-F]{16}$/.test(info.hcaKey)) throw new AssetError('unsupported', `meta.json 的 hcaKey 须为 16 位十六进制：${vpath}`)
        key = BigInt(`0x${info.hcaKey}`)
      }
      // 解码后大小在分配之前按预算判定（复核审计报告 P1-03）；解出后管线仍照常复核
      return media.hca(bytes, key, signal, (info) => checkDecoded(vpath, info.channels * info.frames * 4))
    },
  }
}

/**
 * 内置变体生成器 font-subset（Q56／Q57）：按 { subset } 的字符在隔离环境里用 acgcore 生成子集字体，
 * 再交 font 解码器做成 FontFace（每个句柄重新解码一份，family 按子集字节摘要）。
 */
export function fontSubsetProducer(media: IsolatedMedia): VariantProducer {
  return {
    version: '1',
    async produce({ vpath, variant, bytes }, { decode, signal }) {
      if (typeof variant !== 'object' || variant === null || typeof variant.subset !== 'string') throw new AssetError('unsupported', `font-subset 须给出 { subset }：${vpath}`)
      const chars = Array.from(variant.subset, (c) => c.codePointAt(0)!)
      return decode('font', await media.fontSubset(bytes, chars, signal))
    },
  }
}

/** 纹理的句柄副本（Q56）。 */
export function copyTexture(master: unknown): Promise<unknown> {
  if (typeof createImageBitmap !== 'function') return Promise.reject(missing('createImageBitmap'))
  return createImageBitmap(master as ImageBitmap)
}
