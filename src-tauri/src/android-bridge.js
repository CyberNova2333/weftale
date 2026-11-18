// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Android 的 sourceOrigin 由 WebMessageListener 回调提供，消息中不携带可信来源声明。
// 消息以 {"id":<编号>, 开头，原生一侧失败时据此作答；原始字节转成 base64 文本传递；同时挂起的请求至多 64 个（漏洞审计报告 P2-01）。
(() => {
  if (![__SHELL_ORIGIN__, __TRUST_ORIGIN__].includes(location.origin)) return
  const MAX_PENDING = 64
  const pending = new Map()
  let converting = 0
  let seq = 0
  let connected = false
  const toBase64 = (bytes) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([bytes]))
  })
  Object.defineProperty(window, '__ADV_HOST_INVOKE__', { value: async (command, args, options) => {
    const bridge = window.__ADV_ANDROID_HOST__
    if (!bridge) throw new Error('此 WebView 不支持原生来源校验通道')
    if (!connected) {
      bridge.onmessage = event => {
        const reply = JSON.parse(event.data)
        const entry = pending.get(reply.id)
        if (!entry) return
        pending.delete(reply.id)
        if (reply.ok) entry.resolve(reply.result)
        else entry.reject(reply.error)
      }
      connected = true
    }
    const raw = args instanceof ArrayBuffer || ArrayBuffer.isView(args)
    const bytes = raw ? (args instanceof ArrayBuffer ? new Uint8Array(args) : new Uint8Array(args.buffer, args.byteOffset, args.byteLength)) : undefined
    // FileReader/Base64 转换期间也占用名额；否则大 Blob 可在 pending.size
    // 未增长前无限并发，绕过请求上限并制造内存峰值。
    if (pending.size + converting >= MAX_PENDING) throw new Error('宿主请求过多，请稍后再试')
    if (raw) converting++
    let body
    try {
      body = raw ? await toBase64(bytes) : args ?? {}
    } finally {
      if (raw) converting--
    }
    return new Promise((resolve, reject) => {
      if (pending.size >= MAX_PENDING) return reject(new Error('宿主请求过多，请稍后再试'))
      const id = ++seq
      pending.set(id, { resolve, reject })
      try {
        const rest = JSON.stringify({ command, raw, args: body, token: options?.headers?.['adv-caller-token'] ?? '' })
        bridge.postMessage(`{"id":${id},${rest.slice(1)}`)
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  } })
})()
