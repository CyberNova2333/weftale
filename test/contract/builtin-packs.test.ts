// 内置包（设计文稿 PK2、A2、附录 D Q42）：两端各跑一遍。
import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import { inspect } from '../../src/core/kernel/inspect'
import { builtinForm } from '../../src/core/kernel/packs/reader'
import type { TaggedHash } from '../../src/shared/hash'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })

const builtin = (files: FileMap) => ({ form: 'builtin', source: { files } })
const archiveHashOf = async (files: FileMap): Promise<TaggedHash> => {
  const r = await inspect(await builtinForm.open({ files }))
  if (!r.ok || r.kind !== 'unit') throw new Error('夹具检视失败')
  return r.unit.archiveHash
}
const skin = () => makeUnit({ ...baseManifest, id: 'core.skin', kind: 'resourcepack', ir: '^1' }, { 'assets/core/text/title.txt': '标题' })

describe('内置包', () => {
  it('归档 hash 与 RPM 登记一致 → 免 UA 批准直接装载；其余判定照常', async () => {
    const files = await skin()
    h = await startKernel({ builtinPacks: [{ id: 'core.skin', archiveHash: await archiveHashOf(files) }] })
    const outcome = await h.control.loadBuiltin('core.skin', builtin(files))
    expect(outcome.status).toBe('loaded')
    expect(h.decisions).toEqual([])
    expect(h.control.units().map((u) => u.id)).toEqual(['core.skin'])
  })
  it('内容被改、未登记、或登记的是代码单元 → GUARD_RPM_HASH_MISMATCH', async () => {
    const files = await skin()
    const hash = await archiveHashOf(files)
    const code = await makeUnit({ ...baseManifest, id: 'core.code', kind: 'plugin', entry: 'code/index.js', budget: {} }, { 'code/index.js': 'export function apply() {}' })
    h = await startKernel({ builtinPacks: [{ id: 'core.skin', archiveHash: hash }, { id: 'core.code', archiveHash: await archiveHashOf(code) }] })
    const tampered = await makeUnit({ ...baseManifest, id: 'core.skin', kind: 'resourcepack', ir: '^1' }, { 'assets/core/text/title.txt': '被改过' })
    const code1 = await h.control.loadBuiltin('core.skin', builtin(tampered))
    expect(code1.status === 'rejected' && code1.code).toBe('GUARD_RPM_HASH_MISMATCH')
    const code2 = await h.control.loadBuiltin('other.pack', builtin(files))
    expect(code2.status === 'rejected' && code2.code).toBe('GUARD_RPM_HASH_MISMATCH')
    const code3 = await h.control.loadBuiltin('core.code', builtin(code))
    expect(code3.status === 'rejected' && code3.code).toBe('GUARD_RPM_HASH_MISMATCH')
    expect(h.control.units()).toEqual([])
  })
  it('经普通入口装载同一内容仍按未签名单元走 UA 批准', async () => {
    const files = await skin()
    h = await startKernel({ builtinPacks: [{ id: 'core.skin', archiveHash: await archiveHashOf(files) }] })
    await h.control.load(builtin(files))
    expect(h.decisions.map((d) => d.codes)).toEqual([['GUARD_UNSIGNED_UNAPPROVED']])
  })
})
