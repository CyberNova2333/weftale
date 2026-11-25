// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// explore:map 剧本指令（Q112）：打开地图并等待退栈，不写额外结果旗标；中止关闭地图、取消等待。
import type { MapLogic } from './logic'

const REF = /^[a-z0-9][a-z0-9_.-]{0,63}:[a-z0-9][a-z0-9_./-]{0,127}$/
const LOCAL = /^[a-z][a-z0-9-]{0,31}$/
interface Navigator {
  open(name: string, params?: Record<string, unknown>): void
  back(): boolean
  current(): { readonly name: string } | undefined
  subscribe(listener: () => void): () => void
}
export interface ExploreCommandDeps {
  logic: MapLogic
  navigator(): Navigator | undefined
}

export function exploreCommandSet(deps: ExploreCommandDeps) {
  async function map(args: Record<string, unknown>, vm: { readonly signal: AbortSignal }): Promise<void> {
    for (const key of Object.keys(args)) if (key !== 'map' && key !== 'at') throw new Error(`explore:map 不认识的参数：${key}`)
    const id = args.map
    if (typeof id !== 'string' || !REF.test(id)) throw new Error('explore:map 的 map 须为 <ns>:<名>')
    if (args.at !== undefined && (typeof args.at !== 'string' || !LOCAL.test(args.at))) throw new Error('explore:map 的 at 须为本地节点 ID')
    const navigator = deps.navigator()
    if (!navigator) throw new Error('导航服务不可用，不能打开地图界面')
    const previous = deps.logic.snapshot()
    let restored = false
    const restoreSession = () => {
      if (restored) return
      restored = true
      if (!previous) deps.logic.close()
      else {
        try { deps.logic.open(previous.map, previous.node) }
        catch { deps.logic.close() }
      }
    }
    deps.logic.open(id, args.at)
    const below = navigator.current()
    try {
      navigator.open('core:explore', { map: id, ...(args.at === undefined ? {} : { at: args.at }) })
      if (navigator.current() === below) throw new Error('地图界面未能打开')
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          off()
          vm.signal.removeEventListener('abort', aborted)
        }
        const off = navigator.subscribe(() => {
          if (navigator.current() !== below) return
          done()
          restoreSession()
          resolve()
        })
        const aborted = () => {
          done()
          for (let index = 0; index < 8 && navigator.current() !== below && navigator.current() !== undefined; index++) if (!navigator.back()) break
          restoreSession()
          reject(vm.signal.reason ?? new Error('剧本已停止'))
        }
        if (vm.signal.aborted) aborted()
        else vm.signal.addEventListener('abort', aborted, { once: true })
      })
    } finally {
      restoreSession()
    }
  }
  return Object.freeze({ ns: 'explore', commands: Object.freeze({ map }) })
}
