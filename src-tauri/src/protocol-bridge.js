// 宿主注入的协议桥：Origin 由 WebView 生成，前端只提供路由参数和本源口令。
(() => {
  if (![__SHELL_ORIGIN__, __TRUST_ORIGIN__].includes(location.origin)) return
  Object.defineProperty(window, '__MR_HOST_INVOKE__', { value: async (command, args, options) => {
    const raw = args instanceof ArrayBuffer || ArrayBuffer.isView(args)
    const response = await fetch(__IPC_URL__, {
      method: 'POST',
      headers: {
        'Content-Type': raw ? 'application/octet-stream' : 'application/json',
        'mr-command': command,
        'mr-caller-token': options?.headers?.['mr-caller-token'] ?? '',
      },
      body: raw ? args : JSON.stringify(args ?? {}),
    })
    const reply = await response.json()
    if (!reply.ok) throw reply.error
    return reply.result
  } })
})()
