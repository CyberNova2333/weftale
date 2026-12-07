// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// boot 私有的一次性受管装载许可（§15.3 商店 P2）；不接 URL、窗口消息或插件服务。
import { MANAGED_ZIP_BYTES, type ManagedLoadBinding, type ManagedLoadFacts, type ManagedLoadLease, type ManagedUnitFact } from '../shared/managed-load'
import type { TaggedHash } from '../shared/hash'
import { isSafeRelativePath } from '../shared/paths'

const HASH = /^sha256:[0-9a-f]{64}$/

function rejected(): never {
  throw new Error('受管装载许可无效、已使用或与本次内容不符。')
}

function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return rejected()
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return rejected()
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const keys = Reflect.ownKeys(descriptors)
  if (keys.some(key => typeof key !== 'string' || !required.includes(key) && !optional.includes(key))) return rejected()
  const out: Record<string, unknown> = Object.create(null)
  for (const key of required) if (!Object.hasOwn(descriptors, key)) return rejected()
  for (const key of keys as string[]) {
    const descriptor = descriptors[key]!
    if (!Object.hasOwn(descriptor, 'value')) return rejected()
    out[key] = descriptor.value
  }
  return out
}

function hash(value: unknown): TaggedHash {
  if (typeof value !== 'string' || !HASH.test(value)) return rejected()
  return value as TaggedHash
}

function nonempty(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return rejected()
  return value
}

/** 同一字段顺序的深快照；不把调用方对象、访问器或额外字段保存在许可里。 */
function snapshot(input: ManagedLoadFacts): ManagedLoadFacts {
  const value = record(input, ['zipHash', 'zipBytes', 'units'])
  if (!Number.isSafeInteger(value.zipBytes) || (value.zipBytes as number) < 1 || (value.zipBytes as number) > MANAGED_ZIP_BYTES) return rejected()
  if (!Array.isArray(value.units) || value.units.length < 1 || value.units.length > 100_000) return rejected()
  const ids = new Set<string>()
  const dirs = new Set<string>()
  const units = value.units.map((raw): ManagedUnitFact => {
    const unit = record(raw, ['dir', 'id', 'version', 'kind', 'archiveHash', 'signatureState'], ['fingerprint'])
    const dir = nonempty(unit.dir)
    if (dir !== '.' && !isSafeRelativePath(dir)) return rejected()
    const id = nonempty(unit.id)
    if (ids.has(id) || dirs.has(dir)) return rejected()
    ids.add(id)
    dirs.add(dir)
    if (!['plugin', 'mod', 'datapack', 'resourcepack'].includes(unit.kind as string)) return rejected()
    if (unit.signatureState !== 'valid' && unit.signatureState !== 'unsigned') return rejected()
    if (unit.signatureState === 'valid' ? !Object.hasOwn(unit, 'fingerprint') : Object.hasOwn(unit, 'fingerprint')) return rejected()
    return Object.freeze({
      dir, id, version: nonempty(unit.version), kind: unit.kind as ManagedUnitFact['kind'],
      archiveHash: hash(unit.archiveHash), signatureState: unit.signatureState,
      ...(unit.signatureState === 'valid' ? { fingerprint: hash(unit.fingerprint) } : {}),
    })
  })
  return Object.freeze({ zipHash: hash(value.zipHash), zipBytes: value.zipBytes as number, units: Object.freeze(units) })
}

export interface ManagedLoadAuthority {
  readonly binding: ManagedLoadBinding
  /** 只能由已持有真实互斥并核对当前意图的受信协调者调用；签发本身不证明这些前置条件。 */
  issue(expectedFacts: ManagedLoadFacts, lease: ManagedLoadLease): object
}

export function createManagedLoadAuthority(): ManagedLoadAuthority {
  const permits = new WeakMap<object, { expected: string; lease: ManagedLoadLease }>()
  const binding: ManagedLoadBinding = Object.freeze({
    async authorize(permit: object, facts: ManagedLoadFacts): Promise<ManagedLoadLease> {
      const entry = permits.get(permit)
      if (!entry) return rejected()
      // 在任何异步等待前消费；失败也不能拿同一许可换字节重试。
      permits.delete(permit)
      if (entry.expected !== JSON.stringify(snapshot(facts))) return rejected()
      entry.lease.assertCurrent()
      await entry.lease.recheck()
      entry.lease.assertCurrent()
      return entry.lease
    },
  })
  return Object.freeze({
    binding,
    issue(expectedFacts: ManagedLoadFacts, lease: ManagedLoadLease): object {
      const expected = JSON.stringify(snapshot(expectedFacts))
      const recheck = lease.recheck
      const assertCurrent = lease.assertCurrent
      if (typeof recheck !== 'function' || typeof assertCurrent !== 'function') return rejected()
      // 固定原函数与接收者；安全代次可由原函数读取其私有状态，事后替换方法不能换掉检查。
      const fixed: ManagedLoadLease = Object.freeze({
        recheck: () => recheck.call(lease),
        assertCurrent: () => {
          if (assertCurrent.call(lease) !== undefined) throw new Error('执行前安全检查必须同步完成。')
        },
      })
      const permit: object = Object.freeze(Object.create(null))
      permits.set(permit, { expected, lease: fixed })
      return permit
    },
  })
}
