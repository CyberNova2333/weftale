// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 可恢复的伪随机数（mulberry32，TBD 11、附录 D Q71、Q93）：状态就是一个 32 位整数，随存档或 BattleFrame 保存，
// 从同一状态起抽出的序列完全相同。剧本 VM 与 Battle 规则共用这一条算法；不从时间或 Math.random 取种子。

/** 从 state 抽一个 [0, 1) 的数，返回新的状态；state 不变的输入总得到同一结果。 */
export function nextRandom(state: number): { value: number; state: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0
  let mixed = Math.imul(nextState ^ (nextState >>> 15), nextState | 1)
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
  return { value: ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296, state: nextState }
}
