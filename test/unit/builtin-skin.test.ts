// 内置默认皮肤（附录 D Q73、Q92）：三份文件逐项都要合格，用到的皮肤名都要落在内置界面登记的名字上，
// 否则首启套用时会悄悄少掉一部分、只在日志里留降级。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBuiltinPacks } from '../../build/builtin-packs'
import { inspect } from '../../src/core/kernel/inspect'
import { builtinForm } from '../../src/core/kernel/packs/reader'
import { parseControls, parseSlices, parseThemedTokens, validateSkinEntry } from '../../src/shared/skin'
import { SKIN_NAMES } from '../../src/shared/skin-names'

const ROOT = resolve(import.meta.dirname, '../../builtin')
const read = (pack: string, path: string) => JSON.parse(readFileSync(resolve(ROOT, pack, path), 'utf8')) as unknown
const entry = (read('framework.sample', 'data/ui/skins/framework/default.json') as { value: { tokens: string; slices: string; controls: string } }).value

/** 某个皮肤名（可带状态）能否落到登记的名字上：名字本身或其同类名已登记，状态在其中某个名字的状态里。 */
function reachable(key: string): boolean {
  const [name, state] = key.split(':') as [string, string | undefined]
  return [...SKIN_NAMES].some(([registered, meta]) => (registered === name || registered.startsWith(`${name}.`)) && (state === undefined || meta.states.includes(state as never)))
}

describe('内置默认皮肤', () => {
  it('登记条目合格，资源包按内置包规则核验', async () => {
    expect(validateSkinEntry(entry)).toBeUndefined()
    const pack = readBuiltinPacks('builtin').find((p) => p.id === 'framework.skins')!
    expect(pack).toBeDefined()
    const result = await inspect(await builtinForm.open({ files: pack.files }))
    expect(result.ok && result.kind === 'unit' && result.unit.archiveHash).toBe(pack.archiveHash)
  })

  it('三份文件逐项合格', () => {
    const tokens = parseThemedTokens(read('framework.skins', entry.tokens))
    const slices = parseSlices(read('framework.skins', entry.slices))
    const controls = parseControls(read('framework.skins', entry.controls))
    expect([...tokens.rejected, ...slices.rejected, ...controls.rejected]).toEqual([])
    expect(Object.keys(tokens.value.light).length).toBeGreaterThan(0)
    expect(Object.keys(tokens.value.dark).length).toBeGreaterThan(0)
  })

  it('用到的皮肤名都落在内置界面登记的名字上，贴图都在包里', () => {
    const slices = parseSlices(read('framework.skins', entry.slices)).value
    const controls = parseControls(read('framework.skins', entry.controls)).value
    const keys = [...Object.keys(slices), ...Object.keys(controls)]
    expect(keys.filter((k) => !reachable(k))).toEqual([])
    const files = Object.keys((read('framework.skins', 'pack.json') as { files: Record<string, string> }).files)
    const images = [...Object.values(slices).map((s) => s.image), ...Object.values(controls).flatMap((c) => [c.fill?.image, c.icon].filter((v): v is string => !!v))]
    expect(images.filter((i) => !files.includes(i))).toEqual([])
  })
})
