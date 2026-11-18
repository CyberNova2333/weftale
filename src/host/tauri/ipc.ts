// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 调用 Tauri 宿主路由（设计文稿 TBD 3 C1–C2）：带上本源的口令。口令由宿主的初始化脚本只交给对应源。
// 使用宿主注入的原生来源校验桥；不经 Tauri 默认 IPC（TBD 3，doc-v1.7.0）。

type HostInvoke = (cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>

export function hasTauri(): boolean {
  return '__TAURI_INTERNALS__' in globalThis || '__ADV_HOST_INVOKE__' in globalThis
}

export function invoke<T>(cmd: string, args?: unknown): Promise<T> {
  const g = globalThis as unknown as { __ADV_HOST_INVOKE__?: HostInvoke; __ADV_CALLER_TOKEN__?: string }
  if (!g.__ADV_HOST_INVOKE__) return Promise.reject(new Error('宿主原生来源校验通道不可用'))
  return g.__ADV_HOST_INVOKE__(cmd, args ?? {}, { headers: { 'adv-caller-token': g.__ADV_CALLER_TOKEN__ ?? '' } }) as Promise<T>
}

/** 自定义协议源：Windows 与 Android 为 http://<scheme>.localhost，其余为 <scheme>://localhost（与 Rust 侧 origin() 一致）。 */
export function tauriOrigin(scheme: string): string {
  return location.protocol === 'http:' || location.protocol === 'https:' ? `${location.protocol}//${scheme}.localhost` : `${scheme}://localhost`
}
