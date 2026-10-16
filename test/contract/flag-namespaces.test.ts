import { afterEach, describe, expect, it } from 'vitest'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'
import type { FlagsService } from '../../src/core/scriptplay/flags'

let harness: Harness | undefined
afterEach(async () => { await harness?.dispose(); harness = undefined })

const pack = async (id: string, flagNamespaces: string[]) => ({ form: 'builtin', source: { files: await makeUnit({
  ...baseManifest, id, kind: 'datapack', ir: '^1', persistence: 'closed', flagNamespaces,
}, {}) } })

describe('旗标命名空间归属', () => {
  it('保留命名空间拒绝；同一命名空间只归属一个单元，卸载后允许重新声明', async () => {
    harness = await startKernel({ scriptplay: true })
    for (const namespace of ['core', 'sui']) {
      expect((await harness.control.load(await pack(`demo.${namespace}`, [namespace])))[0]).toMatchObject({ code: 'GUARD_POLICY_CLOSED' })
    }
    expect((await harness.control.load(await pack('demo.owner', ['demo'])))[0]!.status).toBe('loaded')
    expect((await harness.control.load(await pack('demo.other', ['demo'])))[0]).toMatchObject({ code: 'LOADER_MANIFEST_INVALID' })
    const unit = harness.control.units().find((entry) => entry.id === 'demo.owner')!
    expect(unit).toMatchObject({ flagNamespaces: ['demo'], persistence: 'closed' })
    expect(() => (unit.flagNamespaces as string[]).push('forged')).toThrow()
    await harness.control.unload('demo.owner')
    expect((await harness.control.load(await pack('demo.other', ['demo'])))[0]!.status).toBe('loaded')
  })

  it('并行装载不能抢占正在判定的命名空间', async () => {
    harness = await startKernel({ scriptplay: true })
    const sources = await Promise.all([pack('demo.first', ['shared']), pack('demo.second', ['shared'])])
    const results = (await Promise.all(sources.map((source) => harness!.control.load(source)))).flat()
    expect(results.filter((result) => result.status === 'loaded')).toHaveLength(1)
    expect(harness.control.units().filter((unit) => unit.flagNamespaces?.includes('shared'))).toHaveLength(1)
  })

  it('有所有者才可新写入；失去所有者后保留旧旗标并拒绝修改', async () => {
    harness = await startKernel({ scriptplay: true })
    const flags = harness.root.get('state:flags') as FlagsService
    expect(() => flags.apply({ flag: 'demo:route', op: 'set', value: true })).toThrow('没有已装载的所有者')
    await harness.control.load(await pack('demo.owner', ['demo']))
    flags.apply({ flag: 'demo:route', op: 'set', value: 'left' })
    await harness.control.unload('demo.owner')
    expect(flags.get('demo:route')).toBe('left')
    expect(() => flags.apply({ flag: 'demo:route', op: 'unset' })).toThrow('没有已装载的所有者')
    flags.restore({ 'missing:old': true })
    expect(flags.get('missing:old')).toBe(true)
  })
})
