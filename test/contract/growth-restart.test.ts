// 分三次启动真实宿主执行；同一测试源与槽位，阶段之间必须终止并重启应用进程。
// 显式设置 VITE_GROWTH_RESTART_PHASE=prepare|missing|recover 与 VITE_GROWTH_RESTART_ID；普通回归跳过。
import { expect, it } from 'vitest'
import { awakeningDependency, growthSaveHarness, loadAwakening } from '../helpers/growth-save-pack'

const phase = import.meta.env.VITE_GROWTH_RESTART_PHASE
const id = import.meta.env.VITE_GROWTH_RESTART_ID

it.skipIf(!phase)('进程重启后觉醒依赖仍可诊断；缺包另存与装回恢复', async () => {
  expect(['prepare', 'missing', 'recover']).toContain(phase)
  expect(typeof id === 'string' && /^[a-z0-9-]+$/.test(id)).toBe(true)
  const first = `test-growth-restart-${id}`, second = `${first}-resaved`
  const f = await growthSaveHarness(phase === 'prepare')
  try {
    if (phase === 'prepare') {
      expect(await f.backend.read(first)).toBeUndefined()
      f.items.grant('demo:stone')
      f.stats.awaken('demo:hero')
      await f.slots.save(first)
      expect((await f.backend.read(first))!.growth!.awakenings).toEqual([awakeningDependency])
    } else {
      await f.slots.load(phase === 'missing' ? first : second)
      expect(() => f.stats.read('demo:hero')).toThrow('已觉醒条目缺失')
      expect(f.stats.read('demo:other').tier).toBe(0)
      expect(f.flags.get(awakeningDependency.flag)).toBe(true)
      expect(f.items.balance('demo:stone')).toBe(0)
      if (phase === 'missing') {
        await f.slots.save(second)
        expect((await f.backend.read(second))!.growth!.awakenings).toEqual([awakeningDependency])
      } else {
        const before = f.flags.snapshot()
        let notices = 0
        f.h.root.on('growth:on-awaken', () => { notices++ })
        await loadAwakening(f.h)
        expect(f.stats.read('demo:hero')).toMatchObject({ tier: 1, stats: { power: 30 } })
        expect(f.flags.snapshot()).toEqual(before)
        expect(notices).toBe(0)
        await f.slots.remove(first); await f.slots.remove(second)
      }
    }
  } finally { await f.h.dispose() }
})
