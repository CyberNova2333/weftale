// Text 根插件入口（设计文稿 §18 Text，附录 D Q36／Q49／Q51，doc-v1.25.1）。
// 不 import cordis（D5）；lang 表经 Asset 的服务取用（只经 Cordis，不 import Asset）。
// Phase 1 只实现 text:view 与 i18n:runtime；text:style 与两个机制插槽只在契约中声明，不提供（Q49）。
import type { Context } from 'cordis'
import contract from './contract'
import { ImplSlot, type WriteAuthorizer } from '../../shared/slots'
import type { ImplSlotDecl } from '../../shared/contract-decl'
import type { IrText, TextRun } from '../../shared/ir'
import { I18nRuntime, type LangHandle, type MissingKeyNotice } from './i18n'
import { claim, paint } from './view'

export { contract }
export type { MissingKeyNotice } from './i18n'

/** i18n:runtime（Q51）。 */
export interface I18nService {
  language(): string
  setLanguage(tag: string): void
  subscribe(listener: (language: string) => void): () => void
  lookup(key: string): Promise<string | undefined>
  resolve(text: IrText): Promise<TextRun[]>
  notices(): MissingKeyNotice[]
}

/** text:view（Q51）。 */
export interface TextViewService {
  render(text: IrText, container: Element): Promise<void>
}

/** 本插件用到的 Asset 服务形状（只经 Cordis 取得，L2、L3）。 */
type Acquire = (vpath: string, opts: { as: 'json' }) => Promise<LangHandle>
type Release = (handle: LangHandle) => void
type Exists = (vpath: string) => boolean

const implDecl = (name: string): ImplSlotDecl => {
  const d = contract.implSlots.find((s) => s.name === name)
  if (!d) throw new Error(`契约未登记实现位：${name}`)
  return d
}

export const name = 'text'
export const inject = ['kernel:loader', 'asset:acquire', 'asset:release', 'asset:exists']

export function apply(ctx: Context): void {
  const auth = () => ctx.get('kernel:loader') as WriteAuthorizer | undefined
  ctx.provide('text:shaper@1', new ImplSlot<unknown>(implDecl('text:shaper@1'), auth))
  ctx.provide('i18n:resolver@1', new ImplSlot<unknown>(implDecl('i18n:resolver@1'), auth))

  const runtime = new I18nRuntime({
    exists: (vpath) => (ctx.get('asset:exists') as Exists)(vpath),
    acquire: (vpath) => (ctx.get('asset:acquire') as Acquire)(vpath, { as: 'json' }),
    release: (handle) => (ctx.get('asset:release') as Release)(handle),
    // 初始语言取宿主报告的界面语言（Q51）
    initialLanguage: globalThis.navigator?.language ?? 'und',
  })
  ctx.on('asset:on-invalidate', (p) => runtime.invalidate(p.vpaths))

  const i18n: I18nService = {
    language: () => runtime.language(),
    setLanguage: (tag) => runtime.setLanguage(tag),
    subscribe: (listener) => runtime.subscribe(listener),
    lookup: (key) => runtime.lookup(key),
    resolve: (text) => runtime.resolve(text),
    notices: () => runtime.notices(),
  }
  ctx.provide('i18n:runtime', i18n)

  const view: TextViewService = {
    async render(text, container) {
      if (typeof container?.replaceChildren !== 'function') throw new Error('text:view 需要一个容器元素')
      const current = claim(container)
      const runs = await runtime.resolve(text)
      if (current()) paint(container, runs)
    },
  }
  ctx.provide('text:view', view)
}
