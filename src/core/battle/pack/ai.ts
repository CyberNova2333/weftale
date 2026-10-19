// battle:ai@1 的内置默认条目（设计文稿附录 D Q96：搜索式「敌方最优解」，不训练；Q99：按期望值折算状态）。
// 对规则包给出的每个合法行动做一次只读推演（随机项取期望、带概率的异常按命中概率折算），按评估函数打分取最高；
// 同分取 options 里靠前的一个，不用随机数，同一状态必得同一行动。权重在规则表 ai 里，可由数据包调整。
import { aiGroup, type Status } from './effects'
import type { AiDecision, AiInput, EnemyMove } from './engine'
import { alive, type PackState, type UnitState } from './state'
import { turnsLeft } from './status'

/** 我方单位的威胁度：越接近放必杀、攻击越高越危险（0–2 之间）。 */
function threat(u: UnitState): number {
  const ready = u.mpCap10 > 0 ? Math.min(1, u.mp10 / Math.min(u.mpCap10, 1000)) : 0
  return ready + Math.min(1, u.atk / 10000)
}

/**
 * 这一手新施加的状态的价值（Q99）：给我方的减益与异常、给敌方自己人的增益为正，反之为负；
 * 每条按「组权重 × 幅度 × 剩余回合 × 命中概率」计；受伤害上升与强化状态（单位各异）幅度按 1 计。
 */
function statusValue(before: PackState, after: PackState): number {
  const w = before.ruleset.ai.status
  let value = 0
  for (const u of after.units) {
    if (!alive(u)) continue
    // 按身份（种类、施加方、到期、来源）比对出这一手新挂上的；数值变化（屏障被打薄、次数用掉）不算新挂上
    const id = (s: Status) => `${s.effect}|${s.key}|${s.by}|${s.expires}|${s.origin ?? ''}|${s.ailment ?? ''}`
    const old = new Map<string, number>()
    for (const s of before.units.find((x) => x.id === u.id)!.statuses) old.set(id(s), (old.get(id(s)) ?? 0) + 1)
    const fresh = u.statuses.filter((s) => {
      const n = old.get(id(s)) ?? 0
      if (n > 0 && s.weight === undefined) {
        old.set(id(s), n - 1)
        return false
      }
      return true
    })
    for (const s of fresh) {
      // 给我方的减益与异常、给敌方自己人的增益与强化状态是好事
      const good = (u.side === 'ally') === (s.effect === 'debuff' || s.effect === 'ailment')
      const magnitude = s.effect === 'ailment' ? (s.value > 0 ? s.value * 10 : 1) : s.effect === 'enhance' || s.key === 'damage-taken' ? 1 : s.value
      value += (good ? 1 : -1) * w[aiGroup(s)] * magnitude * Math.max(1, turnsLeft(after, s)) * (s.chance ?? 1) * (s.weight ?? 1)
    }
  }
  return value
}

/** 评估：击杀数 ≫ 我方总 HP 的下降 ＞ 打在高威胁单位身上的伤害 ＞ 施加的状态 ＞ 自己得到的 MP。 */
export function score(before: PackState, after: PackState, actor: string): number {
  const w = before.ruleset.ai
  let kills = 0
  let damage = 0
  let weighted = 0
  for (const u of before.units) {
    if (u.side !== 'ally') continue
    const next = after.units.find((x) => x.id === u.id)!
    const lost = u.hp - next.hp
    if (alive(u) && !alive(next)) kills++
    damage += lost / Math.max(1, u.maxHp)
    weighted += (lost / Math.max(1, u.maxHp)) * threat(u)
  }
  const self = before.units.find((u) => u.id === actor)!
  const gained = (after.units.find((u) => u.id === actor)!.mp10 - self.mp10) / 10
  return w.kill * kills + w.damage * damage + w.threat * weighted + statusValue(before, after) + w.mp * gained
}

export function searchAi(input: AiInput): AiDecision {
  const before = input.frame.data as unknown as PackState
  let best: EnemyMove | undefined
  let bestScore = -Infinity
  for (const move of input.options) {
    const value = score(before, input.preview(move), input.actor)
    if (value > bestScore) {
      best = move
      bestScore = value
    }
  }
  if (!best) throw new Error('没有可选的行动')
  return { action: best }
}
