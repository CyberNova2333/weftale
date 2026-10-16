// 媒体处理会话（设计文稿附录 D Q56／Q57：HCA 解码、字体子集化）：只在隔离环境的专用 Worker 中运行。
// 第一条消息交入 acgcore 的 wasm32 产物；此后主页面逐次交入整份 HCA 字节与可选密钥，或字体与要保留的码位，处理全部在 WASM 内完成，
// 这里只搬运字节、按约定布局切出各声道。不导入任何宿主函数，没有网络与存储。
(() => {
  const send = self.postMessage.bind(self)
  const text = new TextDecoder('utf-8', { fatal: true })
  let api

  /** 交入两段字节的导出函数（字体与码位表）。 */
  function call2(name, a, b) {
    const pa = a.byteLength ? api.acg_alloc(a.byteLength) : 0
    const pb = b.byteLength ? api.acg_alloc(b.byteLength) : 0
    if (a.byteLength) new Uint8Array(api.memory.buffer, pa, a.byteLength).set(a)
    if (b.byteLength) new Uint8Array(api.memory.buffer, pb, b.byteLength).set(b)
    let result
    try {
      result = api[name](pa, a.byteLength, pb, b.byteLength)
    } finally {
      if (a.byteLength) api.acg_free(pa, a.byteLength)
      if (b.byteLength) api.acg_free(pb, b.byteLength)
    }
    return take(result)
  }

  function take(result) {
    const head = new DataView(api.memory.buffer, result, 8)
    const status = head.getUint32(0, true)
    const size = head.getUint32(4, true)
    const payload = new Uint8Array(api.memory.buffer, result + 8, size).slice()
    api.acg_free(result, 8 + size)
    if (status !== 0) throw new Error(text.decode(payload))
    return payload
  }

  function call(name, bytes, ...args) {
    const length = bytes.byteLength
    const pointer = length ? api.acg_alloc(length) : 0
    if (length) new Uint8Array(api.memory.buffer, pointer, length).set(bytes)
    let result
    try {
      result = api[name](pointer, length, ...args)
    } finally {
      if (length) api.acg_free(pointer, length)
    }
    return take(result)
  }

  /** acg_hca_decode 的载荷：[采样率][声道数][每声道样本数][循环起点][循环终点]（u32 LE），随后各声道 f32 LE。 */
  function hca(packet) {
    const hasKey = typeof packet.keyHi === 'number' && typeof packet.keyLo === 'number'
    const payload = call('acg_hca_decode', packet.bytes, hasKey ? packet.keyHi : 0, hasKey ? packet.keyLo : 0, hasKey ? 1 : 0)
    const view = new DataView(payload.buffer)
    const sampleRate = view.getUint32(0, true)
    const count = view.getUint32(4, true)
    const frames = view.getUint32(8, true)
    const start = view.getUint32(12, true)
    const end = view.getUint32(16, true)
    const channels = []
    for (let c = 0; c < count; c++) channels.push(new Float32Array(payload.buffer.slice(20 + c * frames * 4, 20 + (c + 1) * frames * 4)))
    return { sampleRate, channels, ...(start !== 0xffffffff ? { loop: { start, end } } : {}) }
  }

  self.onmessage = async event => {
    const packet = event.data
    if (!api) {
      try {
        const { instance } = await WebAssembly.instantiate(packet.bytes, {})
        api = instance.exports
        send({ kind: 'ready' })
      } catch (error) {
        send({ kind: 'broken', message: error instanceof Error ? error.message : '无法实例化解码模块' })
      }
      return
    }
    const { id } = packet
    try {
      if (packet.kind === 'hca') {
        const pcm = hca(packet)
        send({ kind: 'pcm', id, pcm }, pcm.channels.map((c) => c.buffer))
      } else if (packet.kind === 'font-subset') {
        const codes = new Uint8Array(new Uint32Array(packet.chars).buffer)
        const bytes = call2('acg_font_subset', packet.bytes, codes)
        send({ kind: 'bytes', id, bytes }, [bytes.buffer])
      } else send({ kind: 'error', id, message: '未知的解码请求' })
    } catch (error) {
      send({ kind: 'error', id, message: error instanceof Error ? error.message : '解码失败' })
    }
  }
})()
