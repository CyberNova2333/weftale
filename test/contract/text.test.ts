// Text 的 i18n 运行时（设计文稿 §18 Text，附录 D Q36／Q51，doc-v1.25.1）：两端各跑一遍。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import type { I18nService } from '../../src/core/text/index'
import { languageChain } from '../../src/core/text/i18n'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const pack = (id: string, files: Record<string, unknown>) =>
  makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }, Object.fromEntries(Object.entries(files).map(([p, v]) => [p, JSON.stringify(v)])))

async function setup(language = 'zh-Hans-CN') {
  h = await startKernel({ text: true })
  const i18n = h.root.get('i18n:runtime') as I18nService
  i18n.setLanguage(language)
  return { h, i18n }
}

describe('i18n:runtime', () => {
  it('语言标签逐级回退：zh-Hans-CN → zh-Hans → zh', async () => {
    expect(languageChain('zh-Hans-CN')).toEqual(['zh-Hans-CN', 'zh-Hans', 'zh'])
    const { h, i18n } = await setup()
    await h.control.load(builtin(await pack('demo.lang', {
      'assets/demo/lang/zh.json': { hello: '你好', bye: '再见' },
      'assets/demo/lang/zh-Hans.json': { hello: '您好' },
    })))
    expect(await i18n.lookup('demo:hello')).toBe('您好')
    expect(await i18n.lookup('demo:bye')).toBe('再见')
    expect(await i18n.lookup('demo:none')).toBeUndefined()
    expect(await i18n.lookup('不合规')).toBeUndefined()
  })

  it('resolve：字符串与文本段原样，键查表；查不到原样显示键名并记降级记录', async () => {
    const { h, i18n } = await setup('zh')
    await h.control.load(builtin(await pack('demo.lang', { 'assets/demo/lang/zh.json': { hello: '你好' } })))
    expect(await i18n.resolve('直接文本')).toEqual([{ text: '直接文本' }])
    expect(await i18n.resolve([{ text: '强调', bold: true, color: 'accent' }, { text: '杂', color: 'pink' as never }])).toEqual([{ text: '强调', bold: true, color: 'accent' }, { text: '杂' }])
    expect(await i18n.resolve({ key: 'demo:hello' })).toEqual([{ text: '你好' }])
    expect(await i18n.resolve({ key: 'demo:missing' })).toEqual([{ text: 'demo:missing' }])
    expect(i18n.notices().map((n) => [n.key, n.language])).toEqual([['demo:missing', 'zh']])
  })

  it('切换语言通知订阅者；汉化包遮住原表后立即生效、卸载即还原', async () => {
    const { h, i18n } = await setup('ja')
    await h.control.load(builtin(await pack('demo.base', { 'assets/demo/lang/ja.json': { hello: 'こんにちは' }, 'assets/demo/lang/zh.json': { hello: '你好' } })))
    const seen: string[] = []
    i18n.subscribe((tag) => void seen.push(tag))
    expect(await i18n.lookup('demo:hello')).toBe('こんにちは')
    i18n.setLanguage('zh')
    expect(seen).toEqual(['zh'])
    expect(await i18n.lookup('demo:hello')).toBe('你好')
    await h.control.load(builtin(await pack('demo.cn', { 'assets/demo/lang/zh.json': { hello: '你好呀' } })))
    expect(await i18n.lookup('demo:hello')).toBe('你好呀')
    await h.control.unload('demo.cn')
    expect(await i18n.lookup('demo:hello')).toBe('你好')
    expect(() => i18n.setLanguage('不是标签')).toThrow()
  })

  it('新包首次提供某张表（此前无人提供）也能查到', async () => {
    const { h, i18n } = await setup('zh')
    expect(await i18n.lookup('demo:hello')).toBeUndefined()
    await h.control.load(builtin(await pack('demo.lang', { 'assets/demo/lang/zh.json': { hello: '你好' } })))
    expect(await i18n.lookup('demo:hello')).toBe('你好')
  })
})
