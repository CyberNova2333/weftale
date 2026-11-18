// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Extra 根插件：受控的玩法模块生命周期（附录 D Q110）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, MechanismSlot, type WriteAuthorizer } from '../../shared/slots'
import { notify } from '../../shared/notify'

export { contract }
export const name = 'extra'
export const inject = ['kernel:loader']

export interface GameplayModule {
  mount(container: HTMLElement, params?: unknown): () => void
}

export interface ExtraModules {
  list(): string[]
  enter(id: string, container: HTMLElement, params?: unknown): void
  exit(container: HTMLElement): void
}

interface ActiveModule {
  readonly id: string
  readonly child: HTMLElement
  readonly dispose: () => void
}

declare module 'cordis' {
  interface Events {
    'extra:on-module-enter'(payload: { readonly id: string }): void
    'extra:on-module-exit'(payload: { readonly id: string }): void
  }
}

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  const active = new Map<HTMLElement, ActiveModule>()
  const exit = (container: HTMLElement): void => {
    const current = active.get(container)
    if (!current) return
    active.delete(container)
    try {
      current.dispose()
    } finally {
      current.child.remove()
      notify(ctx, 'extra:on-module-exit', Object.freeze({ id: current.id }))
    }
  }
  const modules = new ImplSlot<GameplayModule>(contract.implSlots[0]!, auth, () => {
    for (const [container, current] of [...active]) if (!modules.has(current.id)) exit(container)
  })
  const resolver = new MechanismSlot<Readonly<{ id: string }>, string>(contract.mechanismSlots[0]!, auth)
  const service: ExtraModules = Object.freeze({
    list: () => modules.names(),
    enter(id: string, container: HTMLElement, params?: unknown) {
      if (!id) throw new Error('玩法模块 ID 不能为空')
      if (active.has(container)) throw new Error('这个容器已有活动玩法模块，请先退出')
      if (!container || typeof container.append !== 'function' || typeof container.ownerDocument?.createElement !== 'function') throw new Error('玩法模块需要有效的 DOM 容器')
      const resolved = resolver.run(Object.freeze({ id }), input => input.id)
      const entry = typeof resolved === 'string' && resolved ? modules.get(resolved) : undefined
      if (!entry) throw new Error(`没有已登记的玩法模块：${resolved}`)
      const child = container.ownerDocument.createElement('div')
      const copied = params === undefined ? undefined : structuredClone(params)
      let dispose: unknown
      try {
        dispose = entry.mount(child, copied)
        if (typeof dispose !== 'function') throw new Error('玩法模块 mount 必须同步返回撤销函数')
        container.append(child)
      } catch (error) {
        if (typeof dispose === 'function') {
          try { (dispose as () => void)() } catch { /* 保留进入时的原错误 */ }
        }
        child.remove()
        throw error
      }
      active.set(container, { id: resolved, child, dispose: dispose as () => void })
      notify(ctx, 'extra:on-module-enter', Object.freeze({ id: resolved }))
    },
    exit,
  })
  ctx.provide('extra:modules', service)
  ctx.provide('extra:resolve-module', resolver)
  ctx.provide('gameplay:module@1', modules)
  ctx.effect(() => () => {
    const errors: unknown[] = []
    for (const container of [...active.keys()]) {
      try { exit(container) } catch (error) { errors.push(error) }
    }
    if (errors.length) throw new AggregateError(errors, '退出玩法模块时清理失败')
  })
}
