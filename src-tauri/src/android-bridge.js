// Android 的 sourceOrigin 由 WebMessageListener 回调提供，消息中不携带可信来源声明。
// 消息以 {"id":<编号>, 开头，原生一侧失败时据此作答；原始字节转成 base64 文本传递；同时挂起的请求至多 64 个（漏洞审计报告 P2-01）。
(() => {
  if (![__SHELL_ORIGIN__, __TRUST_ORIGIN__].includes(location.origin)) return
  const MAX_PENDING = 64
  const pending = new Map()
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
  Object.defineProperty(window, '__MR_HOST_INVOKE__', { value: async (command, args, options) => {
    const bridge = window.__MR_ANDROID_HOST__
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
    const body = raw ? await toBase64(bytes) : args ?? {}
    return new Promise((resolve, reject) => {
      if (pending.size >= MAX_PENDING) return reject(new Error('宿主请求过多，请稍后再试'))
      const id = ++seq
      pending.set(id, { resolve, reject })
      try {
        const rest = JSON.stringify({ command, raw, args: body, token: options?.headers?.['mr-caller-token'] ?? '' })
        bridge.postMessage(`{"id":${id},${rest.slice(1)}`)
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  } })
})()
