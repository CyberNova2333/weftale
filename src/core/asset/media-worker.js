// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 媒体处理会话（设计文稿附录 D Q56／Q57：HCA 解码、字体子集化）：只在隔离环境的专用 Worker 中运行。
// 第一条消息交入 acgcore 的 wasm32 产物；此后主页面逐次交入整份 HCA 字节与可选密钥，或字体与要保留的码位，处理全部在 WASM 内完成，
// 这里只搬运字节、按约定布局切出各声道。不导入任何宿主函数，没有网络与存储。
// HCA 先只读文件头（主页面据此算出解码后大小、过预算），解码时再交入批准的字节数，由 WASM 在分配前核对（复核审计报告 P1-03）。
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

  /** 读出结果缓冲区：成功时把载荷交给 read（在 WASM 内存上直接取，不先整体复制），失败抛出说明；读完即释放。 */
  function take(result, read = (memory, at, size) => new Uint8Array(memory, at, size).slice()) {
    const head = new DataView(api.memory.buffer, result, 8)
    const status = head.getUint32(0, true)
    const size = head.getUint32(4, true)
    try {
      if (status !== 0) throw new Error(text.decode(new Uint8Array(api.memory.buffer, result + 8, size)))
      return read(api.memory.buffer, result + 8, size)
    } finally {
      api.acg_free(result, 8 + size)
    }
  }

  function call(name, bytes, args, read) {
    const length = bytes.byteLength
    const pointer = length ? api.acg_alloc(length) : 0
    if (length) new Uint8Array(api.memory.buffer, pointer, length).set(bytes)
    let result
    try {
      result = api[name](pointer, length, ...args)
    } finally {
      if (length) api.acg_free(pointer, length)
    }
    return take(result, read)
  }

  /** acg_hca_probe 的载荷为 JSON：{ channels, sampleRate, frames, encrypted }。 */
  const probe = packet => JSON.parse(text.decode(call('acg_hca_probe', packet.head, [BigInt(packet.total)])))

  /** acg_hca_decode 的载荷：[采样率][声道数][每声道样本数][循环起点][循环终点]（u32 LE），随后各声道 f32 LE；各声道直接从 WASM 内存切出。 */
  function hca(packet) {
    const hasKey = typeof packet.keyHi === 'number' && typeof packet.keyLo === 'number'
    const args = [hasKey ? packet.keyHi : 0, hasKey ? packet.keyLo : 0, hasKey ? 1 : 0, BigInt(packet.limit)]
    return call('acg_hca_decode', packet.bytes, args, (memory, at) => {
      const view = new DataView(memory, at, 20)
      const sampleRate = view.getUint32(0, true)
      const count = view.getUint32(4, true)
      const frames = view.getUint32(8, true)
      const start = view.getUint32(12, true)
      const end = view.getUint32(16, true)
      const channels = []
      for (let c = 0; c < count; c++) channels.push(new Float32Array(memory.slice(at + 20 + c * frames * 4, at + 20 + (c + 1) * frames * 4)))
      return { sampleRate, channels, ...(start !== 0xffffffff ? { loop: { start, end } } : {}) }
    })
  }

  // 请求先进内部队列、逐个处理，处理之间让出：取消消息能插进来，未开始的请求不再做（设计文稿附录 D Q82）
  const queue = []
  let pumping = false
  const pump = () => {
    pumping = false
    const packet = queue.shift()
    if (!packet) return
    handle(packet)
    schedule()
  }
  const schedule = () => {
    if (!pumping && queue.length > 0) {
      pumping = true
      setTimeout(pump, 0)
    }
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
    if (packet.kind === 'cancel') {
      // 还在队列里的直接拿掉；已经处理完的不必理会（主页面丢弃迟到的结果）
      const at = queue.findIndex((p) => p.id === packet.id)
      if (at >= 0) queue.splice(at, 1)
      return
    }
    queue.push(packet)
    schedule()
  }

  function handle(packet) {
    const { id } = packet
    try {
      if (packet.kind === 'hca-probe') {
        send({ kind: 'reply', id, value: probe(packet) })
      } else if (packet.kind === 'hca') {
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
