// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 归档解压会话（设计文稿 §10.4 ①③、附录 D Q52）：只在隔离环境的专用 Worker 中运行。
// 第一条消息交入 acgcore 的 wasm32 产物；此后主页面逐次交入归档的字节片段，二进制解析全部在 WASM 内完成，
// 这里只搬运字节与解析 WASM 返回的 JSON 文本。不导入任何宿主函数，没有网络与存储。
(() => {
  const send = self.postMessage.bind(self)
  const text = new TextDecoder('utf-8', { fatal: true })
  let api

  /** 调用一个导出函数：首个参数为交入的字节（指针、长度），其余为数值参数；返回载荷字节，失败即抛出 WASM 给出的说明。 */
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
    const head = new DataView(api.memory.buffer, result, 8)
    const status = head.getUint32(0, true)
    const size = head.getUint32(4, true)
    const payload = new Uint8Array(api.memory.buffer, result + 8, size).slice()
    api.acg_free(result, 8 + size)
    if (status !== 0) throw new Error(text.decode(payload))
    return payload
  }
  const json = (name, bytes, ...args) => JSON.parse(text.decode(call(name, bytes, ...args)))

  self.onmessage = async event => {
    const packet = event.data
    if (!api) {
      try {
        const { instance } = await WebAssembly.instantiate(packet.bytes, {})
        api = instance.exports
        send({ kind: 'ready' })
      } catch (error) {
        send({ kind: 'broken', message: error instanceof Error ? error.message : '无法实例化解压模块' })
      }
      return
    }
    const { id } = packet
    try {
      if (packet.kind === 'locate') send({ kind: 'reply', id, value: json('acg_zip_locate', packet.tail, BigInt(packet.size)) })
      else if (packet.kind === 'directory') send({ kind: 'reply', id, value: json('acg_zip_directory', packet.cd, packet.total, BigInt(packet.size)) })
      else if (packet.kind === 'offset') {
        send({ kind: 'reply', id, value: json('acg_zip_data_offset', packet.lfh, BigInt(packet.offset), BigInt(packet.compressed), BigInt(packet.size)) })
      } else if (packet.kind === 'file') {
        const bytes = call('acg_zip_extract', packet.bytes, packet.method, BigInt(packet.expected), packet.crc32)
        send({ kind: 'file', id, bytes }, [bytes.buffer])
      } else send({ kind: 'error', id, message: '未知的解压请求' })
    } catch (error) {
      send({ kind: 'error', id, message: error instanceof Error ? error.message : '解压失败' })
    }
  }
})()
