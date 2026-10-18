// 界面容器（设计文稿附录 D Q73、Q74、Q84、Q89；Phase 3 设计稿「界面导航栈与返回键流程」）。
// 导航栈只记状态（ui:navigator），这里按栈顶界面取生效条目（ui:screen@1 的注册＋选择）挂进外壳给的容器：
// core:story 挂播放区，其余挂主内容区。同一时刻只挂一个界面；栈顶或生效条目变了即撤下旧的、挂上新的。
// 层级、遮罩、焦点、返回键与过场归外壳；界面只在容器里画。
import type { NavigatorService, ScreenEntry, ScreenState } from '../core/platform/index'

export interface ScreenHostDeps {
  navigator: NavigatorService
  resolve(screen: string): { name: string; impl: ScreenEntry } | undefined
  /** 界面名 → 挂载它的容器。 */
  container(screen: string): HTMLElement
  /** 挂上一个界面之后（外壳据此切换播放区与主内容区的显隐、返回胶囊等）。 */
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

export function mountScreenHost(deps: ScreenHostDeps, bottom: { screen: string; params?: Record<string, unknown> }): ScreenHost {
  let mounted: { state: ScreenState; impl: ScreenEntry; dispose: () => void; container: HTMLElement } | undefined
  const unmount = () => {
    const was = mounted
    mounted = undefined
    if (!was) return
    try {
      was.dispose()
    } catch (error) {
      console.warn('[shell] 撤下界面时出错', error)
    }
    was.container.replaceChildren()
  }
  const sync = () => {
    const state = deps.navigator.current()
    const resolved = state ? deps.resolve(state.name) : undefined
    if (mounted && state === mounted.state && resolved?.impl === mounted.impl) return
    unmount()
    if (!state || !resolved) return
    const container = deps.container(state.name)
    try {
      const dispose = resolved.impl.render(container, {
        params: state.params,
        navigate: (name, params) => deps.navigator.open(name, params),
        back: () => deps.navigator.back(),
      })
      mounted = { state, impl: resolved.impl, dispose, container }
    } catch (error) {
      container.replaceChildren()
      deps.failed(error, state)
      if (deps.navigator.current() === state) deps.navigator.back()
      return
    }
    deps.mounted(state)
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
      unmount()
    },
  }
}
