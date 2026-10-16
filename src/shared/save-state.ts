import type { FlagValue } from './ir'

export interface SaveState {
  position: { graph: string; node: string; pc: number; chapter?: string }
  flags: Record<string, FlagValue>
  rng: number
  visited: string[]
}

const named = /^[a-z0-9][a-z0-9_.-]{0,63}:[^\s#]{1,256}$/

export function copySaveState(input: unknown): SaveState {
  if (!input || typeof input !== 'object') throw new Error('存档状态须为对象')
  const state = input as SaveState
  const position = state.position
  if (!position || typeof position.graph !== 'string' || !named.test(position.graph)
    || typeof position.node !== 'string' || !/^[^\s#]{1,128}$/.test(position.node)
    || !Number.isSafeInteger(position.pc) || position.pc < 0) throw new Error('存档播放位置不合法')
  if (position.chapter !== undefined && (typeof position.chapter !== 'string' || !named.test(position.chapter))) throw new Error('存档章节身份不合法')
  if (!Number.isInteger(state.rng) || state.rng < 0 || state.rng > 0xffffffff) throw new Error('存档随机数状态不合法')
  if (!Array.isArray(state.visited) || !state.visited.every((value) => typeof value === 'string')) throw new Error('存档分支记录不合法')
  if (!state.flags || typeof state.flags !== 'object' || Array.isArray(state.flags)) throw new Error('存档旗标须为对象')
  const flags = Object.entries(state.flags)
  for (const [name, value] of flags) {
    if (!named.test(name) || !(typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))) {
      throw new Error(`存档旗标不合法：${name}`)
    }
  }
  return { position: { ...position }, flags: Object.fromEntries(flags), rng: state.rng, visited: [...state.visited] }
}
