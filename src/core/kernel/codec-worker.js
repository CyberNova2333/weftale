// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
(() => {
  const send = self.postMessage.bind(self)

  /**
   * 交出结果前先核对（设计文稿附录 D Q79）：单文件、单包上限与作业输出预算，超出即报错、不转交主页面；
   * 次序与主页面复核相同（先单文件、单包，再累计输出），主页面收到后仍照常复核，这里只拦住明显超限的结果。
   */
  function precheck(value, limits, files) {
    if (!limits || !Array.isArray(value?.packs)) return undefined
    const sizes = new Map(files.map(file => [file.path, file.size]))
    let used = 0
    for (const pack of value.packs) {
      if (!Array.isArray(pack?.files)) continue
      if (pack.files.length + 1 > limits.fileCount) return { kind: 'refused', code: 'file-count' }
      let packBytes = 0
      for (const file of pack.files) {
        const size = file?.bytes instanceof Uint8Array ? file.bytes.byteLength
          : typeof file?.copyFrom === 'string' ? sizes.get(file.copyFrom) ?? 0 : 0
        if (size > limits.fileBytes) return { kind: 'refused', code: 'file-bytes' }
        packBytes += size
        if (packBytes > limits.packBytes) return { kind: 'refused', code: 'pack-bytes' }
        if (size > limits.outputBytes - used) return { kind: 'over', used: used + size }
        used += size
      }
    }
    return undefined
  }
  const waiting = new Map()
  let started = false
  let sequence = 0

  function read(path) {
    const id = ++sequence
    return new Promise(resolve => {
      waiting.set(id, resolve)
      send({ kind: 'read', id, path })
    })
  }

  self.onmessage = async event => {
    const packet = event.data
    if (started) {
      if (packet?.kind !== 'file') return
      const pending = waiting.get(packet.id)
      if (!pending) return
      waiting.delete(packet.id)
      pending(packet.bytes)
      return
    }
    started = true
    let url
    try {
      url = URL.createObjectURL(new Blob([packet.source], { type: 'text/javascript' }))
      const codec = await import(url)
      if (!Array.isArray(codec.formats) || codec.formats.length === 0
        || codec.formats.some(format => typeof format !== 'string' || !format.trim())
        || new Set(codec.formats).size !== codec.formats.length || typeof codec.decode !== 'function') {
        throw new Error('翻译器没有导出有效的 formats 与 decode')
      }
      // 清单声明的 formats 须与导出一致（附录 D Q52）；不一致不读任何输入
      if (Array.isArray(packet.formats)) {
        const declared = new Set(packet.formats)
        if (declared.size !== codec.formats.length || codec.formats.some(format => !declared.has(format))) {
          send({ kind: 'mismatch' })
          return
        }
      }
      if (!codec.formats.includes(packet.options.format)) throw new Error('翻译器不支持请求的格式')
      const bytes = await read(packet.options.path)
      const value = await codec.decode(bytes, { ...packet.options, read })
      const refused = precheck(value, packet.limits, packet.options.files)
      if (refused) {
        send(refused)
        return
      }
      const buffers = new Set()
      if (Array.isArray(value?.packs)) {
        for (const pack of value.packs) if (Array.isArray(pack?.files)) for (const file of pack.files) {
          if (file?.bytes instanceof Uint8Array && file.bytes.buffer instanceof ArrayBuffer) buffers.add(file.bytes.buffer)
        }
      }
      send({ kind: 'result', value }, [...buffers])
    } catch (error) {
      send({ kind: 'failed', message: error instanceof Error ? error.message : '翻译器执行失败' })
    } finally {
      if (url) URL.revokeObjectURL(url)
    }
  }
})()
