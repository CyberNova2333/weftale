// RPM 生成（构建期，Node）与启动校验（运行期，浏览器）必须对同一份 RPM 算出同一个 manifestHash（TBD 1、TBD 4）。
import { describe, expect, it } from 'vitest'
import { finishRpm, loadContracts, rpmBody } from '../../build/rpm-plugin'
import { defineContract, validateContractDecl, validateDeprecatedSlotTargets } from '../../src/shared/contract-decl'
import { computeManifestHash, isRpmShape } from '../../src/shared/rpm'

describe('RPM 生成', () => {
  it('扫描到的契约都通过 §21 校验，且含 Asset、Audio、Battle、Collection、Explore、Extra、Growth、Kernel、Online、Platform、Save、ScriptPlay、Stage、Text 与 Translate', async () => {
    const contracts = await loadContracts()
    expect(contracts.map((c) => c.id)).toEqual(['asset', 'audio', 'battle', 'collection', 'explore', 'extra', 'growth', 'kernel', 'online', 'platform', 'save', 'scriptplay', 'stage', 'text', 'translate'])
  })
  it('构建目标：游戏运行时不含 Author，editor 目标含 Author（附录 D Q54）', async () => {
    expect((await loadContracts('runtime')).map((c) => c.id)).not.toContain('author')
    expect((await loadContracts('editor')).map((c) => c.id)).toEqual(['asset', 'audio', 'author', 'battle', 'collection', 'explore', 'extra', 'growth', 'kernel', 'online', 'platform', 'save', 'scriptplay', 'stage', 'text', 'translate'])
  })
  it('RPM 列出各大插件登记的 registry（TBD 5）', async () => {
    const contracts = await loadContracts()
    const hashes = Object.fromEntries(contracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const rpm = finishRpm(rpmBody(contracts, 'debug', '2026.10.16-test', hashes))
    expect(rpm.registries).toEqual([
      { owner: 'battle', id: 'battle:encounters', policy: 'public' },
      { owner: 'battle', id: 'battle:sequences', policy: 'public' },
      { owner: 'battle', id: 'battle:units', policy: 'public' },
      { owner: 'battle', id: 'battle:rulesets', policy: 'public' },
      { owner: 'battle', id: 'battle:formations', policy: 'public' },
      { owner: 'battle', id: 'battle:rewards', policy: 'public' },
      { owner: 'battle', id: 'battle:growth-links', policy: 'public' },
      { owner: 'collection', id: 'archive:entries', policy: 'public' },
      { owner: 'collection', id: 'quest:definitions', policy: 'public' },
      { owner: 'collection', id: 'vendor:items', policy: 'public' },
      { owner: 'explore', id: 'explore:maps', policy: 'public' },
      { owner: 'explore', id: 'explore:presentations', policy: 'public' },
      { owner: 'explore', id: 'explore:items', policy: 'public' },
      { owner: 'growth', id: 'growth:profiles', policy: 'public' },
      { owner: 'growth', id: 'growth:tables', policy: 'public' },
      { owner: 'growth', id: 'growth:items', policy: 'public' },
      { owner: 'growth', id: 'growth:awakenings', policy: 'public' },
      { owner: 'growth', id: 'growth:equipments', policy: 'public' },
      { owner: 'growth', id: 'growth:skill-ups', policy: 'public' },
      { owner: 'platform', id: 'ui:skins', policy: 'public' },
      { owner: 'platform', id: 'ui:screen-defaults', policy: 'public' },
      { owner: 'save', id: 'save:inheritance', policy: 'trusted' },
      { owner: 'scriptplay', id: 'script:graphs', policy: 'public' },
      { owner: 'scriptplay', id: 'script:chapters', policy: 'public' },
      { owner: 'text', id: 'text:fonts', policy: 'public' },
      { owner: 'translate', id: 'translate:rules', policy: 'public' },
    ])
    // 同名的只读查询服务另作为服务登记，承载其 policy（§18 Translate）
    expect(rpm.services.find((s) => s.id === 'translate:rules')).toEqual({ owner: 'translate', id: 'translate:rules', policy: 'trusted' })
  })
  it('构建期与运行期的 manifestHash 一致，形状合格', async () => {
    const contracts = await loadContracts()
    const hashes = Object.fromEntries(contracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const rpm = finishRpm(rpmBody(contracts, 'debug', '2026.10.15-test', hashes))
    expect(isRpmShape(rpm)).toBe(true)
    expect(await computeManifestHash(rpm)).toBe(rpm.manifestHash)
    expect(rpm.slots.find((s) => s.id === 'kernel:pack-reader@1')).toEqual({ owner: 'kernel', id: 'kernel:pack-reader@1', policy: 'public', kind: 'registry' })
    expect(rpm.services.find((s) => s.id === 'guard:report')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'growth:save')).toEqual({ owner: 'growth', id: 'growth:save', policy: 'closed' })
  })

  it('构建期 RPM 携带细粒度策略元数据：phasePolicies / methods / isolatedOnly / decodePath / selectPolicy', async () => {
    const contracts = await loadContracts()
    const hashes = Object.fromEntries(contracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const rpm = finishRpm(rpmBody(contracts, 'debug', '2026.11.17-test', hashes))
    expect(isRpmShape(rpm)).toBe(true)
    expect(rpm.slots.find((s) => s.id === 'text:resolve-style')?.phasePolicies).toEqual({ before: 'public', after: 'public', replace: 'trusted' })
    expect(rpm.slots.find((s) => s.id === 'translate:codec@1')).toMatchObject({ isolatedOnly: true, exclusiveUnit: true, selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'host:backend@1')).toEqual({ owner: 'platform', id: 'host:backend@1', policy: 'public', kind: 'registry', selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'input:scheme@1')).toEqual({ owner: 'platform', id: 'input:scheme@1', policy: 'public', kind: 'registry', selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'net:transport@1')).toEqual({ owner: 'online', id: 'net:transport@1', policy: 'trusted', kind: 'registry', selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'gacha:rng@1')).toEqual({ owner: 'online', id: 'gacha:rng@1', policy: 'trusted', kind: 'registry', selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'payment:provider@1')).toEqual({ owner: 'online', id: 'payment:provider@1', policy: 'trusted', kind: 'registry', selectPolicy: 'never' })
    expect(rpm.slots.find((s) => s.id === 'online:resolve-endpoint')).toEqual({ owner: 'online', id: 'online:resolve-endpoint', policy: 'trusted', kind: 'mechanism' })
    expect(rpm.slots.find((s) => s.id === 'gacha:resolve-pool')).toEqual({ owner: 'online', id: 'gacha:resolve-pool', policy: 'trusted', kind: 'mechanism' })
    expect(rpm.services.find((s) => s.id === 'account:auth')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'account:auth')?.methods?.find((m) => m.name === 'session')).toEqual({ name: 'session', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'account:auth')?.methods?.find((m) => m.name === 'login')).toEqual({ name: 'login', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'update:hotfix')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'update:hotfix')?.methods?.find((m) => m.name === 'status')).toEqual({ name: 'status', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'update:hotfix')?.methods?.find((m) => m.name === 'apply')).toEqual({ name: 'apply', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'liveops:schedule')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'liveops:schedule')?.methods?.find((m) => m.name === 'activeEvents')).toEqual({ name: 'activeEvents', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'liveops:schedule')?.methods?.find((m) => m.name === 'refresh')).toEqual({ name: 'refresh', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'liveops:mail')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'liveops:mail')?.methods?.find((m) => m.name === 'unreadCount')).toEqual({ name: 'unreadCount', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'liveops:mail')?.methods?.find((m) => m.name === 'claim')).toEqual({ name: 'claim', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'social:friends')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'social:friends')?.methods?.find((m) => m.name === 'list')).toEqual({ name: 'list', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'social:friends')?.methods?.find((m) => m.name === 'block')).toEqual({ name: 'block', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'social:profile')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'social:profile')?.methods?.find((m) => m.name === 'mine')).toEqual({ name: 'mine', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'social:profile')?.methods?.find((m) => m.name === 'updateProfile')).toEqual({ name: 'updateProfile', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'gacha:pools')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'gacha:pools')?.methods?.find((m) => m.name === 'list')).toEqual({ name: 'list', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'gacha:pools')?.methods?.find((m) => m.name === 'refresh')).toEqual({ name: 'refresh', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'gacha:draw')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'gacha:draw')?.methods?.find((m) => m.name === 'history')).toEqual({ name: 'history', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'gacha:draw')?.methods?.find((m) => m.name === 'draw')).toEqual({ name: 'draw', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'gacha:draw')?.methods?.find((m) => m.name === 'simulate')).toEqual({ name: 'simulate', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'payment:catalog')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'payment:catalog')?.methods?.find((m) => m.name === 'products')).toEqual({ name: 'products', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'payment:catalog')?.methods?.find((m) => m.name === 'refreshBalances')).toEqual({ name: 'refreshBalances', mode: 'admin', policy: 'closed', async: true })
    expect(rpm.services.find((s) => s.id === 'payment:orders')?.policy).toBe('closed')
    expect(rpm.services.find((s) => s.id === 'payment:orders')?.methods?.find((m) => m.name === 'list')).toEqual({ name: 'list', mode: 'read', policy: 'public', async: true })
    expect(rpm.services.find((s) => s.id === 'payment:orders')?.methods?.find((m) => m.name === 'checkout')).toEqual({ name: 'checkout', mode: 'admin', policy: 'closed', async: true })
    expect(contracts.find((c) => c.id === 'online')?.notifySlots).toEqual([
      { name: 'account:on-login' },
      { name: 'update:on-progress' },
      { name: 'liveops:on-event' },
      { name: 'social:on-update' },
      { name: 'gacha:on-result' },
      { name: 'payment:on-order' },
    ])
    expect(rpm.slots.find((s) => s.id === 'asset:decoder@1')?.decodePath).toBe(true)
    expect(rpm.slots.find((s) => s.id === 'asset:resolve-decoding')?.decodePath).toBe(true)
    expect(rpm.services.find((s) => s.id === 'save:slots')?.methods).toEqual([
      { name: 'list', mode: 'read', policy: 'public', async: true },
      { name: 'save', mode: 'write', policy: 'ask-on-use', async: true },
      { name: 'load', mode: 'write', policy: 'ask-on-use', async: true },
      { name: 'previewInheritance', mode: 'read', policy: 'trusted', async: true },
      { name: 'inherit', mode: 'write', policy: 'ask-on-use', async: true },
      { name: 'remove', mode: 'admin', policy: 'trusted', async: true },
    ])
    expect(rpm.services.find((s) => s.id === 'platform:host')?.methods?.find((m) => m.name === 'select')).toEqual({ name: 'select', mode: 'admin', policy: 'closed' })
  })

  it('Author 仅进入 editor RPM：包含 ops:console、telemetry:sink 方法策略与 telemetry:sink-impl@1，且 runtime 目标零包含', async () => {
    const runtimeContracts = await loadContracts('runtime')
    const runtimeHashes = Object.fromEntries(runtimeContracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const runtimeRpm = finishRpm(rpmBody(runtimeContracts, 'release', '2026.12.01-test', runtimeHashes))
    expect(runtimeRpm.services.some((s) => s.owner === 'author' || s.id === 'ops:console' || s.id === 'telemetry:sink')).toBe(false)
    expect(runtimeRpm.slots.some((s) => s.owner === 'author' || s.id === 'telemetry:sink-impl@1')).toBe(false)

    const editorContracts = await loadContracts('editor')
    const editorHashes = Object.fromEntries(editorContracts.map((c) => [c.id, `sha256:${'0'.repeat(64)}`]))
    const editorRpm = finishRpm(rpmBody(editorContracts, 'debug', '2026.12.01-test', editorHashes))
    expect(editorRpm.services.find((s) => s.id === 'ops:console')?.methods?.find((m) => m.name === 'validatePayload')).toEqual({
      name: 'validatePayload', mode: 'read', policy: 'public',
    })
    expect(editorRpm.services.find((s) => s.id === 'ops:console')?.methods?.find((m) => m.name === 'publishHotfix')).toEqual({
      name: 'publishHotfix', mode: 'admin', policy: 'closed', async: true,
    })
    expect(editorRpm.services.find((s) => s.id === 'telemetry:sink')?.methods).toEqual([
      { name: 'status', mode: 'read', policy: 'public', async: true },
      { name: 'auditLog', mode: 'read', policy: 'public', async: true },
      { name: 'record', mode: 'write', policy: 'trusted', async: true },
      { name: 'setEnabled', mode: 'admin', policy: 'closed', async: true },
      { name: 'clear', mode: 'admin', policy: 'closed', async: true },
      { name: 'exportSanitized', mode: 'admin', policy: 'closed', async: true },
      { name: 'selectSink', mode: 'admin', policy: 'closed', async: true },
    ])
    expect(editorRpm.slots.find((s) => s.id === 'telemetry:sink-impl@1')).toEqual({
      owner: 'author', id: 'telemetry:sink-impl@1', policy: 'public', kind: 'registry', selectPolicy: 'never',
    })
    const editorDocMethods = editorRpm.services.find((s) => s.id === 'editor:doc')?.methods ?? []
    for (const method of ['projectSnapshot', 'listGraphs', 'listChapters']) {
      expect(editorDocMethods.find((m) => m.name === method)).toEqual({
        name: method,
        mode: 'read',
        policy: 'public',
      })
    }
    expect(runtimeRpm.services.find((s) => s.id === 'editor:doc')).toBeUndefined()
  })

  it('TBD 20：弃用实现位的 replacedBy / deprecatedSince 校验、跨根核对与 RPM 透传进 manifestHash', async () => {
    const valid = defineContract({
      id: 'demo',
      contract: 'demo@2',
      services: [],
      mechanismSlots: [],
      notifySlots: [],
      implSlots: [
        { name: 'demo:old@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin', deprecated: true, replacedBy: 'demo:next@2', deprecatedSince: 'demo@2' },
        { name: 'demo:next@2', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
      ],
    })
    expect(validateContractDecl(valid)).toEqual([])
    expect(validateDeprecatedSlotTargets([valid])).toEqual([])

    const baseRpm = finishRpm(rpmBody([valid], 'debug', '2026.12.02-test', { demo: `sha256:${'a'.repeat(64)}` }))
    expect(isRpmShape(baseRpm)).toBe(true)
    expect(baseRpm.slots.find((s) => s.id === 'demo:old@1')).toEqual({
      owner: 'demo',
      id: 'demo:old@1',
      policy: 'public',
      kind: 'registry',
      deprecated: true,
      replacedBy: 'demo:next@2',
      deprecatedSince: 'demo@2',
    })

    // 取消 deprecated 相关字段会改变 manifestHash，且缺少 deprecated: true 的 RPM 元数据将被 isRpmShape 拒绝
    const active = defineContract({
      ...valid,
      implSlots: [
        { name: 'demo:old@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
        valid.implSlots[1]!,
      ],
    })
    const activeRpm = finishRpm(rpmBody([active], 'debug', '2026.12.02-test', { demo: `sha256:${'a'.repeat(64)}` }))
    expect(activeRpm.manifestHash).not.toBe(baseRpm.manifestHash)

    const forged = structuredClone(baseRpm) as unknown as { slots: Array<Record<string, unknown>> }
    delete forged.slots[0]!.deprecated
    expect(isRpmShape(forged)).toBe(false)

    // 单契约校验拒绝未标 deprecated 却填替代/版本字段、自指与非法语法
    const missingFlag = defineContract({
      ...valid,
      implSlots: [
        { name: 'demo:old@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin', replacedBy: 'demo:next@2', deprecatedSince: 'demo@2' },
        valid.implSlots[1]!,
      ],
    })
    expect(validateContractDecl(missingFlag).join('\n')).toContain('未标记 deprecated: true')

    const selfRef = defineContract({
      ...valid,
      implSlots: [
        { name: 'demo:old@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin', deprecated: true, replacedBy: 'demo:old@1', deprecatedSince: 'bad-ver' },
      ],
    })
    const selfErr = validateContractDecl(selfRef).join('\n')
    expect(selfErr).toContain('不能指向自身')
    expect(selfErr).toContain('deprecatedSince')

    // 跨根/同根目标不存在或自身亦被弃用均须拒绝
    expect(validateDeprecatedSlotTargets([{
      ...valid,
      implSlots: [valid.implSlots[0]!],
    }]).join('\n')).toContain('未声明')
    expect(validateDeprecatedSlotTargets([
      valid,
      defineContract({
        id: 'other',
        contract: 'other@1',
        services: [],
        mechanismSlots: [],
        notifySlots: [],
        implSlots: [{ name: 'other:v1@1', policy: 'public', cardinality: 'single', onUnload: 'vacant', deprecated: true, replacedBy: 'demo:old@1' }],
      }),
    ]).join('\n')).toContain('自身亦已弃用')
  })
})
