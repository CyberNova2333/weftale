// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页发布构建的两个源（设计文稿附录 D Q83、TBD 16）：外壳源与信任页源须由构建参数显式给出，没给即拒绝构建，
// 不把开发用的 localhost 写进发布版。生产子域仍按 TBD 16 待定，这里只校验形状并据此生成 CSP。

export interface WebOrigins {
  shell: string
  trust: string
}

/** 只接受 https 的纯源（不带路径、查询与片段）；两个源须不同（信任页须是独立源，TBD 16）。 */
export function parseWebOrigins(shell: string | undefined, trust: string | undefined): WebOrigins {
  const origin = (value: string | undefined, name: string): string => {
    if (!value) throw new Error(`网页发布构建须给出${name}（如 --${name === '外壳源' ? 'shell' : 'trust'}-origin=https://…）`)
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new Error(`${name}不是合法的网址：${value}`)
    }
    if (url.protocol !== 'https:') throw new Error(`${name}须为 https：${value}`)
    if (url.origin !== value.replace(/\/$/, '')) throw new Error(`${name}只能是源，不能带路径、查询或片段：${value}`)
    return url.origin
  }
  const out = { shell: origin(shell, '外壳源'), trust: origin(trust, '信任页源') }
  if (out.shell === out.trust) throw new Error('信任页源须与外壳源不同（TBD 16：信任存储放在独立源）')
  return out
}

/** 外壳页的 CSP：与开发服务器相同，不放行 unsafe-eval（§15.8）；只允许嵌入信任页源。 */
export function shellCsp(origins: WebOrigins): string {
  return [
    "default-src 'self'",
    "script-src 'self' blob:",
    "connect-src 'self'",
    `frame-src 'self' ${origins.trust}`,
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
  ].join('; ')
}

/** 信任页的 CSP：仅用随产物内置的资源（SUI1–SUI3），允许向 https 接口发起独立源请求，只许被外壳源嵌入。 */
export function trustCsp(origins: WebOrigins): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "connect-src 'self' https:",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    `frame-ancestors ${origins.shell}`,
  ].join('; ')
}
