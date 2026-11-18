// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 宿主注入的协议桥：Origin 由 WebView 生成，前端只提供路由参数和本源口令。
// 同时挂起的请求至多 64 个，再多即直接拒绝（漏洞审计报告 P2-01）。
(() => {
  if (![__SHELL_ORIGIN__, __TRUST_ORIGIN__].includes(location.origin)) return
  const MAX_PENDING = 64
  let inflight = 0
  Object.defineProperty(window, '__ADV_HOST_INVOKE__', { value: async (command, args, options) => {
    if (inflight >= MAX_PENDING) throw new Error('宿主请求过多，请稍后再试')
    inflight++
    try {
      const raw = args instanceof ArrayBuffer || ArrayBuffer.isView(args)
      const response = await fetch(__IPC_URL__, {
        method: 'POST',
        headers: {
          'Content-Type': raw ? 'application/octet-stream' : 'application/json',
          'adv-command': command,
          'adv-caller-token': options?.headers?.['adv-caller-token'] ?? '',
        },
        body: raw ? args : JSON.stringify(args ?? {}),
      })
      const reply = await response.json()
      if (!reply.ok) throw reply.error
      return reply.result
    } finally {
      inflight--
    }
  } })
})()
