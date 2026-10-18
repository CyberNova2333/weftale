// 界面语言运行时（设计文稿附录 D Q58）：等表期间切换语言不回写旧语言结果；文本段只认自身字段（复核审计报告 P2-35、P2-40）。
import { describe, expect, it } from 'vitest'
import { I18nRuntime, type I18nDeps } from '../../src/core/text/i18n'

function deps(tables: Record<string, Record<string, string>>, gate?: Promise<void>): I18nDeps {
  return {
    initialLanguage: 'ja',
    exists: (vpath) => Object.hasOwn(tables, vpath),
    acquire: async (vpath) => {
      if (vpath.endsWith('/ja.json')) await gate
      return { value: tables[vpath] } as never
    },
    release: () => undefined,
  }
}

describe('I18nRuntime', () => {
  it('等表期间切换语言：旧语言的结果作废，按新语言重查', async () => {
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const i18n = new I18nRuntime(deps({
      'assets/demo/lang/ja.json': { hello: 'こんにちは' },
      'assets/demo/lang/zh.json': { hello: '你好' },
    }, gate))
    const pending = i18n.lookup('demo:hello')
    i18n.setLanguage('zh')
    open()
    expect(await pending).toBe('你好')
    expect(await i18n.lookup('demo:hello')).toBe('你好')
  })
  it('文本段只认自身字段：原型上继承来的 text、bold、color 不算', async () => {
    const i18n = new I18nRuntime(deps({}))
    const inherited = Object.create({ text: '继承的文本', bold: true }) as object
    const own = Object.assign(Object.create({ bold: true, color: 'accent' }) as object, { text: '自己的文本' })
    expect(await i18n.resolve([inherited, own, { text: '粗体', bold: true }] as never)).toEqual([{ text: '自己的文本' }, { text: '粗体', bold: true }])
  })
})
