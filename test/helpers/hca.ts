// 测试用的最小合成 HCA（全静音）：每块所有声道的缩放因子位数为 0，解码结果全为 0。
// 与 acgcore/src/hca.rs 单元测试里的构造相同；仓库不放任何真实音频。

/** CRC-16（多项式 0x8005、初值 0、高位在前）。 */
function crc16(data: Uint8Array): number {
  let crc = 0
  for (const b of data) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

export function silentHca(options: { blocks: number; delay?: number; padding?: number; loop?: [number, number, number, number]; ciph?: number }): Uint8Array {
  const head: number[] = []
  const u16 = (v: number) => head.push((v >> 8) & 0xff, v & 0xff)
  const u32 = (v: number) => head.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff)
  const tag = (s: string) => head.push(...[...s].map((c) => c.charCodeAt(0)))
  tag('HCA\0'); u16(0x0200); u16(0)
  tag('fmt\0'); head.push(2, 0x00, 0xac, 0x44); u32(options.blocks); u16(options.delay ?? 0); u16(options.padding ?? 0)
  tag('comp'); u16(16); head.push(1, 15, 1, 0, 32, 32, 0, 0, 0, 0)
  if (options.loop) { tag('loop'); u32(options.loop[0]); u32(options.loop[1]); u16(options.loop[2]); u16(options.loop[3]) }
  tag('ciph'); u16(options.ciph ?? 0)
  const offset = head.length + 2
  head[6] = offset >> 8
  head[7] = offset & 0xff
  const crc = crc16(Uint8Array.from(head))
  head.push(crc >> 8, crc & 0xff)
  const out = new Uint8Array(offset + options.blocks * 16)
  out.set(head)
  for (let b = 0; b < options.blocks; b++) {
    const block = new Uint8Array(16)
    block[0] = 0xff
    block[1] = 0xff
    const c = crc16(block.subarray(0, 14))
    block[14] = c >> 8
    block[15] = c & 0xff
    out.set(block, offset + b * 16)
  }
  return out
}
