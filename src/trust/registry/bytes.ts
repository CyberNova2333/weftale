// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内部字节视图校验：只读内建槽位，拒绝 SharedArrayBuffer 与伪装自有属性。

import { fail } from './errors'

const typed = Object.getPrototypeOf(Uint8Array.prototype) as object
const typedBuffer = Object.getOwnPropertyDescriptor(typed, 'buffer')!.get!
const typedOffset = Object.getOwnPropertyDescriptor(typed, 'byteOffset')!.get!
const typedLength = Object.getOwnPropertyDescriptor(typed, 'byteLength')!.get!
const dataBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')!.get!
const dataOffset = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')!.get!
const dataLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')!.get!
const arrayLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!

/** 返回同内存的独立 Uint8Array 视图；调用方在首个 await 前必须复制副本。 */
export function strictByteView(input: unknown): Uint8Array {
  try {
    if (!ArrayBuffer.isView(input)) {
      const len = arrayLength.call(input as ArrayBuffer) as number
      return new Uint8Array(input as ArrayBuffer, 0, len)
    }
    let buffer: ArrayBuffer
    let offset: number
    let length: number
    try {
      buffer = typedBuffer.call(input) as ArrayBuffer
      offset = typedOffset.call(input) as number
      length = typedLength.call(input) as number
    } catch {
      buffer = dataBuffer.call(input) as ArrayBuffer
      offset = dataOffset.call(input) as number
      length = dataLength.call(input) as number
    }
    arrayLength.call(buffer)
    return new Uint8Array(buffer, offset, length)
  } catch {
    fail('INVALID_INPUT', '输入须为未分离的 ArrayBuffer 或非共享字节视图')
  }
}

export function copyPlainBytes(input: unknown, maxBytes = Number.POSITIVE_INFINITY): Uint8Array {
  const view = strictByteView(input)
  if (view.byteLength > maxBytes) fail('INVALID_INPUT', '输入字节数超过预算上限')
  return new Uint8Array(view)
}
