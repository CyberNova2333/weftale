// 测试用最小 ZIP 写入器：只为构造夹具，不进产物。支持 store／deflate，可注入各种畸形以测读取器的拒绝路径。
import { concatBytes, toBytes } from '../../src/shared/bytes'
import { crc32 } from '../../src/shared/zip'

export interface ZipInput {
  path: string
  data: Uint8Array | string
  method?: 0 | 8
  /** 畸形注入：覆盖写进目录的值。 */
  flags?: number
  rawMethod?: number
  declaredSize?: number
  crc?: number
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function buildZip(inputs: ZipInput[]): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const e of inputs) {
    const data = toBytes(e.data)
    const method = e.method ?? 8
    const body = method === 8 ? await deflateRaw(data) : data
    const name = enc.encode(e.path)
    const flags = e.flags ?? 0x800
    const crc = e.crc ?? crc32(data)
    const size = e.declaredSize ?? data.length
    const lh = new DataView(new ArrayBuffer(30))
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, flags, true); lh.setUint16(8, e.rawMethod ?? method, true)
    lh.setUint32(14, crc, true); lh.setUint32(18, body.length, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true)
    const local = concatBytes([new Uint8Array(lh.buffer), name, body])
    const ch = new DataView(new ArrayBuffer(46))
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, flags, true); ch.setUint16(10, e.rawMethod ?? method, true)
    ch.setUint32(16, crc, true); ch.setUint32(20, body.length, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true)
    ch.setUint32(42, offset, true)
    centrals.push(concatBytes([new Uint8Array(ch.buffer), name]))
    locals.push(local)
    offset += local.length
  }
  const cd = concatBytes(centrals)
  const eocd = new DataView(new ArrayBuffer(22))
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, inputs.length, true); eocd.setUint16(10, inputs.length, true)
  eocd.setUint32(12, cd.length, true); eocd.setUint32(16, offset, true)
  return concatBytes([...locals, cd, new Uint8Array(eocd.buffer)])
}
