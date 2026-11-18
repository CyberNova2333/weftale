// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 主动技能重抽：跳过普通发牌的单位优先级，候选不足一手时复制完整候选池。
import type { RedrawEffect } from './effects'
import type { Engine } from './engine'
import { log, shuffleTake } from './kit'
import { sideOf, type HandCard, type UnitState } from './state'
import { controlled } from './status'

export function redraw(e: Engine, actor: UnitState, effect: RedrawEffect): void {
  if (actor.side !== 'ally') throw new Error('重抽只允许我方主动技能使用')
  const candidates: HandCard[] = sideOf(e.state, 'ally')
    .filter((u) => !controlled(u) && (effect.mode !== 'self' || u.id === actor.id))
    .flatMap((u) => u.cards.flatMap((card, index) => effect.mode === 'kind' && card.kind !== effect.card ? [] : [{ owner: u.id, card: index }]))
  // 在消费随机数之前拒绝；调用方的原子提交同时撤销前面的其他技能效果。
  if (candidates.length === 0) throw new Error('重抽没有可用候选卡')
  const pool = [...candidates]
  const count = e.state.ruleset.deal.hand
  while (pool.length < count) pool.push(...candidates)
  e.state.hand = shuffleTake(e, pool, count)
  log(e, { t: 'redraw', hand: e.state.hand })
}
