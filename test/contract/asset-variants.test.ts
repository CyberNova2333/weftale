// 经真实根插件、普通资源包和语言服务验证自动选择，供网页与原生契约运行器复用。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, testHost, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair } from '../helpers/packs'
import type { AcquireOptions, AssetHandle } from '../../src/core/asset/index'
import type { I18nService } from '../../src/core/text/index'
import { sha256 } from '../../src/shared/hash'
import { toBytes } from '../../src/shared/bytes'

const PATH = 'assets/demo/text/message.txt'
const RULE = `${PATH}.variants.json`
const ZH = 'assets/demo/text/message@zh.txt'
const EN = 'assets/demo/text/message@en.txt'
const rules = JSON.stringify({ format: 1, rules: [
  { as: 'text', when: { language: 'zh-CN', tier: 'unknown' }, variants: ['absent', 'zh'] },
  { as: 'text', when: { language: 'en' }, variants: ['en'] },
] })
let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

async function setup(text = true) {
  h = await startKernel({ asset: true, text, host: { ...testHost(), language: () => 'zh-CN' } })
  const notices: string[][] = []
  h.root.on('asset:on-invalidate', payload => { notices.push([...payload.vpaths]) })
  const load = async (id: string, files: Record<string, string>) => {
    const pack = await makeUnit({ ...baseManifest, id, kind: 'resourcepack', ir: '^1' }, files)
    const outcomes = await h!.control.load({ form: 'builtin', source: { files: pack } })
    expect(outcomes.map(outcome => outcome.status)).toEqual(['loaded'])
  }
  return {
    h, notices, load,
    acquire: h.root.get('asset:acquire') as (path: string, options: AcquireOptions) => Promise<AssetHandle>,
    release: h.root.get('asset:release') as (handle: AssetHandle) => void,
    exists: h.root.get('asset:exists') as (path: string) => boolean,
    list: h.root.get('asset:list') as (prefix: string) => string[],
    fingerprint: h.root.get('asset:fingerprint') as (path: string) => Promise<string>,
  }
}

describe('自动变体契约', () => {
  it('经语言服务切换和真实包叠加选用内容，原句柄保持原值，raw查询保持原义', async () => {
    const a = await setup()
    await a.load('demo.base', { [PATH]: '原文件', [ZH]: '中文', [EN]: 'English', [RULE]: rules })
    const first = await a.acquire(PATH, { as: 'text' })
    expect(first.value).toBe('中文')
    const i18n = a.h.root.get('i18n:runtime') as I18nService
    i18n.setLanguage('en')
    expect(a.notices.at(-1)).toContain(PATH)
    expect(first.value).toBe('中文')
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('English')
    expect((await a.acquire(PATH, { as: 'text', variant: 'zh' })).value).toBe('中文')
    expect((await a.acquire(PATH, { as: 'bytes' })).value).toEqual(toBytes('原文件').buffer)
    expect(a.exists(PATH)).toBe(true)
    expect(a.list('assets/demo/')).toEqual([PATH, RULE, ZH, EN].sort())
    expect(await a.fingerprint(PATH)).toBe(await sha256(toBytes('原文件')))
    await a.load('demo.override', { [EN]: '新版英文' })
    expect(a.notices.at(-1)).toContain(PATH)
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('新版英文')
    await a.h.control.unload('demo.override')
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('English')
    a.release(first)
    a.release(first)
  })

  it('语言运行时未装载时使用宿主语言；坏规则不影响显式取用', async () => {
    const a = await setup(false)
    await a.load('demo.base', { [PATH]: '原文件', [ZH]: '中文', [RULE]: rules })
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('中文')
    await a.load('demo.empty', { [RULE]: JSON.stringify({ format: 1, rules: [] }) })
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('原文件')
    await a.load('demo.invalid', { [RULE]: JSON.stringify({ format: 1, rules: [], decoder: 'custom' }) })
    await expect(a.acquire(PATH, { as: 'text' })).rejects.toMatchObject({ reason: 'unsupported' })
    expect((await a.acquire(PATH, { as: 'text', variant: 'zh' })).value).toBe('中文')
    await a.h.control.unload('demo.invalid')
    await a.h.control.unload('demo.empty')
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('中文')
  })

  it('沿用受审机制改写候选顺序，卸载后恢复自动规则', async () => {
    const a = await setup(false)
    await a.load('demo.base', { [PATH]: '原文件', [ZH]: '中文', [RULE]: rules })
    const mod = await makeUnit({
      ...baseManifest, id: 'demo.variant-order', kind: 'mod', entry: 'code/index.js', budget: {}, targets: ['asset@1'],
      writes: { hooks: [{ slot: 'asset:resolve-source-order', phase: 'after' }], intercepts: [], isolateProvides: [] },
    }, { 'code/index.js': "export function apply(ctx) { ctx['asset:resolve-source-order'].hook('after', (sources) => [...sources].reverse()) }" }, await newKeyPair())
    const outcomes = await a.h.control.load({ form: 'builtin', source: { files: mod } })
    expect(outcomes.map(outcome => outcome.status)).toEqual(['loaded'])
    expect(a.h.decisions.at(-1)?.request.consent?.trustedTargets).toContain('asset:resolve-source-order')
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('原文件')
    await a.h.control.unload('demo.variant-order')
    expect((await a.acquire(PATH, { as: 'text' })).value).toBe('中文')
  })
})
