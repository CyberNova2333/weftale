// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 扭蛋概率与模拟随机实现位 gacha:rng@1（设计文稿 §18 Online、§29 Phase 5 第 4 批、TBD 12，doc-v1.132.0）。
//
// - 策略：trusted、single、onUnload: fallback、default: builtin、selectPolicy: never；
// - 仅用于本地模拟抽卡（simulate），绝不替代真实抽卡的服务端权威裁定。

import { SlotError, type ImplSlot } from '../../shared/slots'
import type { GachaPoolEntry, GachaPullItem, GachaRng } from '../../shared/online-types'
import { ManagedImplSlot } from './managed-impl-slot'

export interface GachaRngCandidate {
  readonly name: string
  readonly label?: string
  readonly builtin: boolean
}

function createPrng(seed: number | undefined): () => number {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    let state = (Math.floor(seed) >>> 0) || 0x9e3779b9
    return () => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return (state >>> 0) / 4294967296
    }
  }
  return () => {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const buf = new Uint32Array(1)
      globalThis.crypto.getRandomValues(buf)
      return buf[0]! / 4294967296
    }
    return Math.random()
  }
}

export const builtinGachaRng: GachaRng = Object.freeze({
  name: 'builtin',
  label: '框架内置模拟随机实现（按卡池概率权重本地采样）',
  simulateDraw({ pool, count, seed }: {
    readonly pool: GachaPoolEntry
    readonly count: 1 | 10
    readonly seed?: number
  }): readonly GachaPullItem[] {
    const nextRand = createPrng(seed)
    const positiveRates = pool.rates.filter((r) => Number.isFinite(r.rate) && r.rate > 0)
    const tiers = positiveRates.length > 0
      ? positiveRates
      : [{ rarity: 'R', rate: 1, label: '常规角色' }]
    const totalWeight = tiers.reduce((sum, t) => sum + t.rate, 0)
    const results: GachaPullItem[] = []

    for (let i = 0; i < count; i++) {
      let pick = nextRand() * totalWeight
      let chosen = tiers[tiers.length - 1]!
      for (const tier of tiers) {
        pick -= tier.rate
        if (pick <= 0) {
          chosen = tier
          break
        }
      }
      const featuredIds = chosen.featuredIds
      const pickedId = featuredIds && featuredIds.length > 0
        ? featuredIds[Math.floor(nextRand() * featuredIds.length) % featuredIds.length]!
        : `${pool.poolId}-${chosen.rarity.toLowerCase()}-${i + 1}`
      results.push(Object.freeze({
        itemId: pickedId,
        rarity: chosen.rarity,
        label: chosen.label ? `${chosen.label}（${pickedId}）` : `${chosen.rarity} · ${pickedId}`,
        ...(featuredIds && featuredIds.includes(pickedId) ? { featured: true } : {}),
      }))
    }
    return Object.freeze(results)
  },
})

export class GachaRngSlot extends ManagedImplSlot<GachaRng, GachaRngCandidate> {
  constructor(
    decl: ConstructorParameters<typeof ImplSlot<GachaRng>>[0],
    authorizer: ConstructorParameters<typeof ImplSlot<GachaRng>>[1],
    onChanged: () => void = () => {},
  ) {
    super('扭蛋随机实现', decl, authorizer, onChanged)
  }

  protected override validateImpl(_name: string, entry: unknown, _isBuiltin: boolean): void {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new SlotError('扭蛋随机实现条目须为对象')
    }
    const raw = entry as Partial<GachaRng>
    if (typeof raw.simulateDraw !== 'function') {
      throw new SlotError('扭蛋随机实现缺少 simulateDraw 方法')
    }
  }

  protected override toCandidate(name: string, impl: GachaRng, builtin: boolean): GachaRngCandidate {
    return Object.freeze({
      name,
      ...(impl.label ? { label: impl.label } : {}),
      builtin,
    })
  }
}
