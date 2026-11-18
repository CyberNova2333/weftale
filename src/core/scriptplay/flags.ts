// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 旗标 state:flags（设计文稿 IR5、TBD 11 旗标操作，附录 D Q36）。
// 旗标名带命名空间；值只允许布尔、有限数字、字符串；core 命名空间只由框架内部写（once 边的走过记录）。
// 写入通知订阅者，Save 据此登记归属（TBD 22：旗标按命名空间归属到声明该命名空间的单元）。
import type { FlagOp, FlagValue } from '../../shared/ir'

export interface FlagsService {
  get(name: string): FlagValue | undefined
  has(name: string): boolean
  /** 剧本与单元的写入入口；core 命名空间拒绝。 */
  apply(op: FlagOp): void
  snapshot(): Record<string, FlagValue>
  restore(data: Record<string, FlagValue>): void
  subscribe(listener: (name: string) => void): () => void
}

const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/
const valid = (v: unknown): v is FlagValue => typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))

export class FlagError extends Error {}

export function createFlags(checkWrite?: (name: string) => void): FlagsService & { setInternal(name: string, value: FlagValue): void } {
  const store = new Map<string, FlagValue>()
  const listeners = new Set<(name: string) => void>()
  const changed = (name: string) => {
    for (const l of [...listeners]) {
      try {
        l(name)
      } catch {
        // 订阅者错误不影响剧本
      }
    }
  }
  const write = (name: string, value: FlagValue | undefined) => {
    if (value === undefined) store.delete(name)
    else store.set(name, value)
    changed(name)
  }
  return {
    get: (name) => store.get(name),
    has: (name) => store.has(name),
    apply(op) {
      if (!NAME.test(op.flag)) throw new FlagError(`旗标名不合法：${op.flag}`)
      if (op.flag.startsWith('core:')) throw new FlagError(`core 命名空间的旗标只由框架写入：${op.flag}`)
      if (op.flag.startsWith('sui:')) throw new FlagError(`sui 命名空间的旗标只由框架写入：${op.flag}`)
      checkWrite?.(op.flag)
      switch (op.op) {
        case 'set':
          if (!valid(op.value)) throw new FlagError(`旗标值不合法：${op.flag}`)
          return write(op.flag, op.value)
        case 'add': {
          const cur = store.get(op.flag) ?? 0
          if (typeof cur !== 'number' || typeof op.value !== 'number') throw new FlagError(`add 只用于数字旗标：${op.flag}`)
          if (!Number.isFinite(cur + op.value)) throw new FlagError(`add 的结果须为有限数字：${op.flag}`)
          return write(op.flag, cur + op.value)
        }
        case 'toggle':
          return write(op.flag, !(store.get(op.flag) === true))
        case 'unset':
          return write(op.flag, undefined)
      }
    },
    setInternal(name, value) {
      write(name, value)
    },
    snapshot: () => Object.fromEntries(store),
    restore(data) {
      store.clear()
      for (const [k, v] of Object.entries(data)) if (NAME.test(k) && valid(v)) store.set(k, v)
      for (const k of Object.keys(data)) changed(k)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
