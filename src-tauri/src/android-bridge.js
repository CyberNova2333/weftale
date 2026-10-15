// Android 的 sourceOrigin 由 WebMessageListener 回调提供，消息中不携带可信来源声明。
(() => {
  if (![__SHELL_ORIGIN__, __TRUST_ORIGIN__].includes(location.origin)) return
  const pending = new Map()
  let seq = 0
  let connected = false
  Object.defineProperty(window, '__MR_HOST_INVOKE__', { value: (command, args, options) => {
    const bridge = window.__MR_ANDROID_HOST__
    if (!bridge) return Promise.reject(new Error('此 WebView 不支持原生来源校验通道'))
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
    return new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      try {
        bridge.postMessage(JSON.stringify({ id, command, raw, args: raw ? Array.from(bytes) : args ?? {}, token: options?.headers?.['mr-caller-token'] ?? '' }))
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  } })
})()
