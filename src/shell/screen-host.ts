// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 界面容器（设计文稿附录 D Q73、Q74、Q84、Q89、Q96；Phase 3 设计稿「界面导航栈与返回键流程」）。
// 导航栈只记状态（ui:navigator），这里按栈取生效条目（ui:screen@1 的注册＋选择）挂进外壳给的容器：
// core:story 挂播放区，其余挂主内容区。压栈时被盖住的界面只隐藏、不撤下，退栈时才撤下（Q96：剧情里打开战斗，
// 剧本停在指令上等结果）；每个挂上的界面各占容器里的一层，只有栈顶那层显示。栈顶的生效条目变了即撤下重挂。
// 层级、遮罩、焦点、返回键与过场归外壳；界面只在自己那一层里画。
import type { NavigatorService, ScreenEntry, ScreenState } from '../core/platform/index'

export interface ScreenHostDeps {
  navigator: NavigatorService
  resolve(screen: string): { name: string; impl: ScreenEntry; builtin?: boolean } | undefined
  /** 界面名 → 挂载它的容器。 */
  container(screen: string): HTMLElement
  /** 栈顶换成这个界面之后（外壳据此切换播放区与主内容区的显隐、返回胶囊等）。 */
  mounted(state: ScreenState): void
  /** 界面画不出来（含参数不对）：外壳记日志并提示；导航栈随即退回，保持不变（Q89）。 */
  failed(error: unknown, state: ScreenState): void
}

export interface ScreenHost {
  /** 按当前栈顶与生效条目重挂（单元装卸、用户改选实现之后调用）。 */
  sync(): void
  /** 当前是否在栈底（外壳最先打开的那个界面状态）：返回胶囊只在栈底之上出现，栈底的返回键静默吸收（Q84）。 */
  atBottom(): boolean
  current(): ScreenState | undefined
  dispose(): void
}

interface Layer {
  readonly state: ScreenState
  readonly impl: ScreenEntry
  readonly deactivate: () => void
  readonly dispose: () => void
  readonly element: HTMLElement
}

export function mountScreenHost(deps: ScreenHostDeps, bottom: { screen: string; params?: Record<string, unknown> }): ScreenHost {
  /** 按压栈顺序排列；与导航栈的前缀一一对应。 */
  const layers: Layer[] = []
  const drop = (layer: Layer) => {
    layer.deactivate()
    try {
      layer.dispose()
    } catch (error) {
      console.warn('[shell] 撤下界面时出错', error)
    }
    layer.element.remove()
  }
  /** 撤下栈里已不存在的层：退栈后，当前状态之上的各层自上而下撤下。 */
  const unwindTo = (state: ScreenState | undefined) => {
    const keep = state ? layers.findIndex((l) => l.state === state) : -1
    if (keep < 0) return
    while (layers.length > keep + 1) drop(layers.pop()!)
  }
  let announced: ScreenState | undefined
  /** 只显示栈顶那一层；栈顶换了（压栈、退栈回到被盖住的界面）即告诉外壳。 */
  const show = (top: Layer | undefined) => {
    for (const l of layers) l.element.hidden = l !== top
    if (top && top.state !== announced) {
      announced = top.state
      deps.mounted(top.state)
    }
  }
  const mount = (state: ScreenState, resolved: { impl: ScreenEntry; builtin?: boolean }): Layer | undefined => {
    const element = document.createElement('div')
    element.className = 'screen-layer'
    element.dataset.screen = state.name
    deps.container(state.name).append(element)
    let active = true
    const isBuiltin = resolved.builtin === true
    const isTop = () => active && layers.at(-1)?.state === state
    try {
      const dispose = resolved.impl.render(element, {
        params: state.params,
        navigate: (name, params) => {
          if (!active) return
          if (!isBuiltin) {
            if (!isTop()) return
            if (name.startsWith('core:')) throw new Error(`非内置界面不得直接导航到内置核心界面：${name}`)
          }
          deps.navigator.open(name, params)
        },
        back: () => (isTop() ? deps.navigator.back() : false),
      })
      return { state, impl: resolved.impl, deactivate: () => { active = false }, dispose, element }
    } catch (error) {
      active = false
      element.remove()
      deps.failed(error, state)
      if (deps.navigator.current() === state) deps.navigator.back()
      return undefined
    }
  }
  const sync = () => {
    const state = deps.navigator.current()
    unwindTo(state)
    const top = layers.at(-1)
    const resolved = state ? deps.resolve(state.name) : undefined
    if (top && top.state === state && resolved?.impl === top.impl) {
      show(top)
      return
    }
    // 栈顶就是这一层但生效条目变了，或条目已没有：撤下重挂
    if (top && top.state === state) drop(layers.pop()!)
    if (!state || !resolved) {
      show(layers.at(-1))
      return
    }
    const layer = mount(state, resolved)
    if (!layer) return
    layers.push(layer)
    announced = undefined
    show(layer)
  }
  const unsubscribe = deps.navigator.subscribe(() => sync())
  deps.navigator.open(bottom.screen, bottom.params)
  const first = deps.navigator.current()
  sync()
  return {
    sync,
    atBottom: () => deps.navigator.current() === first,
    current: () => deps.navigator.current(),
    dispose() {
      unsubscribe()
      while (layers.length) drop(layers.pop()!)
    },
  }
}
