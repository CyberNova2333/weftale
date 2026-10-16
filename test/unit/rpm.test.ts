// RPM 生成（构建期，Node）与启动校验（运行期，浏览器）必须对同一份 RPM 算出同一个 manifestHash（TBD 1、TBD 4）。
import { describe, expect, it } from 'vitest'
import { finishRpm, loadContracts, rpmBody } from '../../build/rpm-plugin'
import { computeManifestHash, isRpmShape } from '../../src/shared/rpm'

describe('RPM 生成', () => {
  it('扫描到的契约都通过 §21 校验，且含 Asset、Kernel、Platform、ScriptPlay 与 Text', async () => {
    const contracts = await loadContracts()
    expect(contracts.map((c) => c.id)).toEqual(['asset', 'kernel', 'platform', 'save', 'scriptplay', 'text'])
  })
  it('RPM 列出各大插件登记的 registry（TBD 5）', async () => {
    const contracts = await loadContracts()
    const hashes = Object.fromEntries(contracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const rpm = finishRpm(rpmBody(contracts, 'debug', '2026.10.16-test', hashes))
    expect(rpm.registries).toEqual([
      { owner: 'scriptplay', id: 'script:graphs', policy: 'public' },
      { owner: 'scriptplay', id: 'script:chapters', policy: 'public' },
    ])
  })
  it('构建期与运行期的 manifestHash 一致，形状合格', async () => {
    const contracts = await loadContracts()
    const hashes = Object.fromEntries(contracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const rpm = finishRpm(rpmBody(contracts, 'debug', '2026.10.15-test', hashes))
    expect(isRpmShape(rpm)).toBe(true)
    expect(await computeManifestHash(rpm)).toBe(rpm.manifestHash)
    expect(rpm.slots.find((s) => s.id === 'kernel:pack-reader@1')).toEqual({ owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' })
    expect(rpm.services.find((s) => s.id === 'guard:report')?.policy).toBe('closed')
  })
})
