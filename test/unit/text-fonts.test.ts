// 台词子集字体的数据部分（设计文稿附录 D Q67，doc-v1.56.0）：不起 Kernel、不碰 DOM。
import { describe, expect, it } from 'vitest'
import { ChapterFonts, chapterChars, matches, validateFontEntry, type ChapterFontDeps } from '../../src/core/text/fonts'
import type { IrText, ScriptGraph, TextRun } from '../../src/shared/ir'

const resolve = async (t: IrText): Promise<TextRun[]> => (typeof t === 'string' ? [{ text: t }] : Array.isArray(t) ? t : [{ text: `〔${t.key}〕` }])

const a: ScriptGraph = {
  ir: '1.0', id: 'demo:a', entry: 's',
  nodes: {
    s: { body: [{ op: 'core:say', args: { speaker: '甲', text: '你好\n世界' } }, { op: 'core:choice', args: { prompt: '选', options: [{ text: [{ text: '左', bold: true }], edge: 'e1' }] } }] },
    t: { body: [{ op: 'core:say', args: { speaker: null, text: { key: 'demo:k' } } }] },
  },
  edges: [{ id: 'e1', from: 's', to: 't', when: { flag: 'demo:x', op: 'set' }, unmet: 'disable', unmetText: '锁' }, { id: 'e2', from: 't', to: 'demo:b#n' }],
}
const b: ScriptGraph = { ir: '1.0', id: 'demo:b', entry: 'n', nodes: { n: { body: [{ op: 'core:say', args: { text: 'Bb' } }] } }, edges: [] }
const c: ScriptGraph = { ir: '1.0', id: 'demo:c', entry: 'n', nodes: { n: { body: [{ op: 'core:say', args: { text: '不可达' } }] } }, edges: [] }
const graphs: Record<string, ScriptGraph> = { 'demo:a': a, 'demo:b': b, 'demo:c': c }

describe('本章字符（Q67 D2）', () => {
  it('入口图与跨图出边可达的图：台词、说话人、选项、提示文本，取词后去重、按码位排序，不含换行', async () => {
    const chars = await chapterChars('demo:a', (id) => graphs[id], resolve)
    expect(chars).toBe([...new Set('甲你好世界选左锁〔demo:k〕Bb')].sort((x, y) => x.codePointAt(0)! - y.codePointAt(0)!).join(''))
    expect(chars).not.toContain('不')
  })
})

describe('text:fonts 条目与语言匹配（Q67 C）', () => {
  it('校验字段；没写 languages 即通用，否则按标签或其前缀匹配', () => {
    expect(validateFontEntry({ asset: 'assets/demo/font/a.otf' })).toBeUndefined()
    expect(validateFontEntry({ asset: 'assets/demo/font/a.otf', languages: ['zh-Hans', 'ja'] })).toBeUndefined()
    // 旧正则末段为 \S，放过了 .. 段；改用与 Asset 同一份 VPath 判定
    for (const asset of ['assets/demo/font/../../code/x.otf', 'assets/demo/font', 'code/demo/font/a.otf']) expect(validateFontEntry({ asset })).toBeDefined()
    expect(validateFontEntry({ asset: 'data/a.otf' })).toBeDefined()
    expect(validateFontEntry({ asset: 'assets/demo/font/a.otf', extra: 1 })).toBeDefined()
    expect(validateFontEntry({ asset: 'assets/demo/font/a.otf', languages: ['中文'] })).toBeDefined()
    expect(matches({ asset: 'x' }, 'en')).toBe(true)
    expect(matches({ asset: 'x', languages: ['zh'] }, 'zh-Hans-CN')).toBe(true)
    expect(matches({ asset: 'x', languages: ['zh-Hant'] }, 'zh-Hans')).toBe(false)
  })
})

describe('子集字体的更替（Q67 D1／D3／D4）', () => {
  function setup(fonts = [{ asset: 'assets/demo/font/zh.otf', languages: ['zh'] }, { asset: 'assets/demo/font/any.otf' }]) {
    let chapter: { id: string; entry: string } | undefined = { id: 'demo:c1', entry: 'demo:a' }
    let language = 'zh-Hans'
    let fail = false
    const log: string[] = []
    let n = 0
    const deps: ChapterFontDeps = {
      chapter: () => chapter,
      graph: (id) => graphs[id],
      fonts: () => fonts,
      language: () => language,
      resolve,
      acquire: async (vpath, chars) => {
        if (fail) throw new Error('坏字体')
        const family = `f${++n}`
        log.push(`acquire ${vpath} ${chars.length}`)
        return { face: { family }, release: () => void log.push(`release ${family}`) }
      },
      install: (face) => void log.push(`install ${face.family}`),
      uninstall: (face) => void log.push(`uninstall ${face.family}`),
      warn: (m) => void log.push(`warn ${m}`),
    }
    const fontsMgr = new ChapterFonts(deps)
    return { fontsMgr, log, set: (c: typeof chapter, l = language) => { chapter = c; language = l }, failNext: () => { fail = true } }
  }

  it('同章同语言复用；换语言或换章即装入新的、撤下旧的；不在章节里不装', async () => {
    const t = setup()
    expect(await t.fontsMgr.family()).toBe('f1')
    expect(await t.fontsMgr.family()).toBe('f1')
    t.set({ id: 'demo:c1', entry: 'demo:a' }, 'en')
    expect(await t.fontsMgr.family()).toBe('f2')
    t.set(undefined)
    expect(await t.fontsMgr.family()).toBeUndefined()
    expect(t.log.filter((l) => !l.startsWith('acquire'))).toEqual(['install f1', 'install f2', 'uninstall f1', 'release f1', 'uninstall f2', 'release f2'])
    expect(t.log.filter((l) => l.startsWith('acquire')).map((l) => l.split(' ')[1])).toEqual(['assets/demo/font/zh.otf', 'assets/demo/font/any.otf'])
  })

  it('没有匹配的条目不装；取用失败只告警、返回 undefined', async () => {
    const none = setup([{ asset: 'assets/demo/font/ja.otf', languages: ['ja'] }])
    expect(await none.fontsMgr.family()).toBeUndefined()
    expect(none.log).toEqual([])
    const bad = setup()
    bad.failNext()
    expect(await bad.fontsMgr.family()).toBeUndefined()
    expect(bad.log).toHaveLength(1)
    expect(bad.log[0]).toMatch(/^warn /)
  })

  it('宿主安装新字体抛错时释放新句柄并保留旧字体', async () => {
    const t = setup()
    expect(await t.fontsMgr.family()).toBe('f1')
    const deps: ChapterFontDeps = {
      chapter: () => ({ id: 'demo:c1', entry: 'demo:a' }),
      graph: (id) => graphs[id],
      fonts: () => [{ asset: 'assets/demo/font/any.otf' }],
      language: () => 'en',
      resolve,
      acquire: async () => ({ face: { family: 'f2' }, release: () => void t.log.push('release f2') }),
      install: (face) => { throw new Error(`install ${face.family}`) },
      uninstall: (face) => void t.log.push(`uninstall ${face.family}`),
      warn: (m) => void t.log.push(`warn ${m}`),
    }
    // 另起一个管理器来触发安装失败，不改动第一个管理器的依赖对象
    const manager = new ChapterFonts(deps)
    expect(await manager.family()).toBeUndefined()
    expect(t.log).toContain('release f2')
  })

  it('替换字体安装失败时仍保留上一章的字体作为回退', async () => {
    let language = 'zh-Hans'
    let failInstall = false
    let n = 0
    const log: string[] = []
    const deps: ChapterFontDeps = {
      chapter: () => ({ id: 'demo:c1', entry: 'demo:a' }),
      graph: (id) => graphs[id],
      fonts: () => [{ asset: 'assets/demo/font/zh.otf', languages: ['zh'] }, { asset: 'assets/demo/font/any.otf' }],
      language: () => language,
      resolve,
      acquire: async (asset) => {
        const family = `f${++n}`
        return { face: { family }, release: () => void log.push(`release ${family}`) }
      },
      install: (face) => { if (failInstall) throw new Error(`install ${face.family}`); log.push(`install ${face.family}`) },
      uninstall: (face) => void log.push(`uninstall ${face.family}`),
      warn: (m) => void log.push(`warn ${m}`),
    }
    const manager = new ChapterFonts(deps)
    expect(await manager.family()).toBe('f1')
    language = 'en'
    failInstall = true
    expect(await manager.family()).toBeUndefined()
    expect(log).not.toContain('uninstall f1')
    expect(log).not.toContain('release f1')
  })

  it('旧章节的空字符异步结果不应卸载后来安装的字体', async () => {
    let chapter: { id: string; entry: string } | undefined = { id: 'empty', entry: 'empty' }
    let releaseEmpty!: () => void
    const emptyDone = new Promise<void>((resolve) => { releaseEmpty = resolve })
    const empty: ScriptGraph = {
      ir: '1.0', id: 'empty', entry: 'n',
      nodes: { n: { body: [{ op: 'core:say', args: { text: '等待' } }] } }, edges: [],
    }
    const log: string[] = []
    let n = 0
    const deps: ChapterFontDeps = {
      chapter: () => chapter,
      graph: (id) => id === 'empty' ? empty : graphs[id],
      fonts: () => [{ asset: 'assets/demo/font/any.otf' }],
      language: () => 'en',
      resolve: async (t) => {
        if (t === '等待') { await emptyDone; return [{ text: '' }] }
        return resolve(t)
      },
      acquire: async () => {
        const family = `f${++n}`
        return { face: { family }, release: () => void log.push(`release ${family}`) }
      },
      install: (face) => void log.push(`install ${face.family}`),
      uninstall: (face) => void log.push(`uninstall ${face.family}`),
      warn: (m) => void log.push(`warn ${m}`),
    }
    const manager = new ChapterFonts(deps)
    const old = manager.family()
    chapter = { id: 'new', entry: 'demo:a' }
    expect(await manager.family()).toBe('f1')
    releaseEmpty()
    expect(await old).toBeUndefined()
    expect(await manager.family()).toBe('f1')
    expect(log).toEqual(['install f1'])
  })
})
