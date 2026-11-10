// 使用与觉醒重启测试相同的阶段变量，单独槽位；每阶段必须终止并重新启动宿主进程。
import { expect, it } from 'vitest'
import { growthSaveHarness, loadSkillUpgrade, skillDependency } from '../helpers/growth-save-pack'
import { loadBattleSkills } from '../helpers/battle-skill-pack'
import type { BattleHost, BattleState } from '../../src/core/battle/index'
import type { PackState } from '../../src/core/battle/pack/state'

const phase = import.meta.env.VITE_GROWTH_RESTART_PHASE
const id = import.meta.env.VITE_GROWTH_RESTART_ID
it.skipIf(!phase)('进程重启后技能缺定义仍拒绝开局；另存后装回按原等级执行', async () => {
  expect(['prepare', 'missing', 'recover']).toContain(phase)
  expect(typeof id === 'string' && /^[a-z0-9-]+$/.test(id)).toBe(true)
  const first = `test-skill-restart-${id}`, second = `${first}-resaved`
  const f = await growthSaveHarness(false, phase === 'prepare')
  try {
    const spec = await loadBattleSkills(f.h)
    const host = f.h.root.get('battle:host') as BattleHost, state = f.h.root.get('battle:state') as BattleState
    if (phase === 'prepare') {
      expect(await f.backend.read(first)).toBeUndefined()
      f.items.grant('demo:stone'); f.skills.enhance('demo:hero', 'demo:focus')
      await f.slots.save(first)
      expect((await f.backend.read(first))!.growth).toMatchObject({ schema: 2, skillUps: [skillDependency] })
    } else {
      await f.slots.load(phase === 'missing' ? first : second)
      expect(() => spec()).toThrow('技能强化条目缺失')
      expect(state.snapshot()).toEqual({ status: 'idle' })
      expect(f.skills.read('demo:other', 'demo:focus').level).toBe(1)
      expect(f.flags.get(skillDependency.flag)).toBe(2)
      expect(f.items.balance('demo:stone')).toBe(0)
      if (phase === 'missing') {
        await f.slots.save(second)
        expect((await f.backend.read(second))!.growth).toMatchObject({ schema: 2, skillUps: [skillDependency] })
      } else {
        const before = f.flags.snapshot()
        let notices = 0
        f.h.root.on('growth:on-enhance', () => { notices++ })
        f.h.root.on('growth:on-awaken', () => { notices++ })
        await loadSkillUpgrade(f.h)
        await host.start(spec())
        await host.dispatch({ kind: 'immediate', action: { unit: 'a0', skill: 'burst' } })
        const current = state.snapshot()
        if (current.status === 'idle') throw new Error('战斗未开始')
        const actor = (current.frame.data as unknown as PackState).units.find(unit => unit.id === 'a0')!
        expect(actor.skills[0]).toMatchObject({ cooldown: 2, remaining: 2 })
        expect(actor.statuses).toContainEqual(expect.objectContaining({ key: 'atk', value: 0.4 }))
        expect(f.flags.snapshot()).toEqual(before)
        expect(notices).toBe(0)
        await f.slots.remove(first); await f.slots.remove(second)
      }
    }
  } finally { await f.h.dispose() }
})
