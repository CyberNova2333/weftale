import { afterEach, describe, expect, it, vi } from 'vitest'
import { copySaveRecord, copyProvenance, jsonCodec, blockLocation, type Provenance, type SaveRecord } from '../../src/core/save/data'
import { SaveManager, type SaveDependencies, type SaveUnit } from '../../src/core/save/manager'
import { copyGcConfig, DEFAULT_GC_CONFIG, type GcConfig } from '../../src/core/save/gc'
import type { SaveStorage } from '../../src/core/save/storage'
import { copySaveState, VISITED_ENTRY_BYTES, VISITED_LIMIT, type SaveState } from '../../src/shared/save-state'
import { createGrowthProgress } from '../../src/core/growth/progress'

afterEach(() => vi.restoreAllMocks())

describe('Save 的觉醒依赖交界', () => {
  function setup() {
    const f = fixture()
    const progress = createGrowthProgress({
      entries: { ids: () => ['demo:first'], get: () => ({ profile: 'demo:hero', tier: 1, table: 'demo:next', level: 'demo:level', flag: 'demo:awake', cost: [] }) },
      skills: { ids: () => ['demo:training'], get: () => ({ target: 'demo:hero', skill: 'demo:focus', level: 'demo:skill-level', cap: 2, costs: { 1: [{ item: 'demo:stone', count: 1 }] } }) },
      units: () => [{ id: 'demo.story', version: '1.0.0' }], flag: name => f.state().flags[name],
    })
    f.dependencies.growth = () => progress.save
    return { ...f, progress }
  }
  it('依赖快照依据字段机制处理后的保存值，不修改运行中的旗标', async () => {
    const f = setup()
    f.state().flags['demo:awake'] = false
    f.dependencies.resolveField = ({ name, value }) => name === 'demo:awake' ? true : value
    await f.manager.save('filtered')
    expect(f.slots.get('filtered')!.growth!.awakenings).toEqual([{ id: 'demo:first', profile: 'demo:hero', tier: 1, flag: 'demo:awake' }])
    expect(f.state().flags['demo:awake']).toBe(false)
    f.dependencies.resolveField = () => 123
    await expect(f.manager.save('bad-flag')).rejects.toThrow('觉醒旗标')
    expect(f.slots.has('bad-flag')).toBe(false)
  })
  it('编解码器剥离依赖字段时拒绝写盘，不覆盖原槽位', async () => {
    const f = setup()
    f.state().flags['demo:awake'] = true
    await f.manager.save('kept')
    const before = structuredClone(f.slots.get('kept'))
    f.dependencies.codec = () => ({ encode: jsonCodec.encode, decode: text => { const record = jsonCodec.decode(text); delete record.growth; return record } })
    await expect(f.manager.save('kept')).rejects.toThrow('未保留完整状态')
    expect(f.slots.get('kept')).toEqual(before)
  })
  it('已知依赖存在时服务缺失拒绝读取与另存，保留当前 VM', async () => {
    const f = setup()
    f.state().flags['demo:awake'] = true
    await f.manager.save('kept')
    const before = f.state()
    f.dependencies.growth = () => undefined
    await expect(f.manager.load('kept')).rejects.toThrow('养成依赖服务不可用')
    await expect(f.manager.save('other')).rejects.toThrow('不能丢弃保护记录')
    expect(f.state()).toEqual(before)
    expect(f.slots.has('other')).toBe(false)
  })
  it('技能依赖以机制处理后的等级保存；剥离技能记录或非法等级不覆盖槽位', async () => {
    const f = setup()
    f.state().flags['demo:skill-level'] = 2
    f.dependencies.resolveField = ({ name, value }) => name === 'demo:skill-level' ? 1 : value
    await f.manager.save('skills')
    expect(f.slots.get('skills')).toMatchObject({ flags: { 'demo:skill-level': 1 }, growth: { schema: 2,
      skillUps: [{ id: 'demo:training', target: 'demo:hero', skill: 'demo:focus', flag: 'demo:skill-level' }] } })
    expect(f.state().flags['demo:skill-level']).toBe(2)
    const saved = structuredClone(f.slots.get('skills'))
    f.dependencies.codec = () => ({ encode: jsonCodec.encode, decode(text) {
      const record = jsonCodec.decode(text)
      if (record.growth?.schema === 2) record.growth.skillUps = []
      return record
    } })
    await expect(f.manager.save('skills')).rejects.toThrow('未保留完整状态')
    f.dependencies.codec = () => jsonCodec
    f.dependencies.resolveField = ({ name, value }) => name === 'demo:skill-level' ? false : value
    await expect(f.manager.save('skills')).rejects.toThrow('技能等级旗标')
    expect(f.slots.get('skills')).toEqual(saved)
  })
})

function fixture() {
  let state: SaveState = { position: { graph: 'demo:story', node: 'start', pc: 2 }, flags: { 'demo:route': 'left' }, rng: 123, visited: ['demo:story#left'] }
  let records: Provenance[] = []
  let gcCfg: GcConfig = copyGcConfig(DEFAULT_GC_CONFIG)
  const publicPayloads = new Map<string, Uint8Array | string>()
  let units: SaveUnit[] = [{ id: 'demo.story', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'closed' }]
  const slots = new Map<string, SaveRecord>()
  const backend = {
    list: async () => [...slots.keys()],
    read: async (slot: string) => slots.has(slot) ? copySaveRecord(slots.get(slot)) : undefined,
    write: async (slot: string, record: SaveRecord) => { slots.set(slot, copySaveRecord(record)) },
    remove: async (slot: string) => { slots.delete(slot) },
  }
  const storage: SaveStorage = {
    backend,
    records: async () => records.map(copyProvenance),
    record: async (next) => {
      for (const entry of next) {
        records = records.filter((old) => !(old.unitId === entry.unitId && old.blockId === entry.blockId))
        records.push(copyProvenance(entry))
      }
    },
    commit: async (data, next) => {
      slots.set(data.slot, copySaveRecord(data))
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== data.slot)
      records.push(...next.map(copyProvenance))
    },
    replaceRecords: async (backend, slot, next) => {
      records = records.filter((entry) => {
        const [name, savedSlot] = blockLocation(entry.blockId)
        return name !== backend || savedSlot !== slot
      })
      records.push(...next.map(copyProvenance))
    },
    remove: async (slot) => {
      slots.delete(slot)
      records = records.filter((entry) => blockLocation(entry.blockId)[1] !== slot)
    },
    gcConfig: async () => copyGcConfig(gcCfg),
    saveGcConfig: async (config) => { gcCfg = copyGcConfig(config) },
    removeProvenance: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
    },
    commitSlotAndPurgeProvenance: async (data, purge) => {
      slots.set(data.slot, copySaveRecord(data))
      records = records.filter((r) => !purge.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
    },
    writePublicBlock: async (record, payload) => {
      records = records.filter((old) => !(old.unitId === record.unitId && old.blockId === record.blockId))
      records.push(copyProvenance(record))
      publicPayloads.set(`${record.unitId}\0${record.blockId}`, payload instanceof Uint8Array ? payload.slice() : payload)
    },
    readPublicBlock: async (unitId, blockId) => publicPayloads.get(`${unitId}\0${blockId}`),
    removePublicBlocks: async (entries) => {
      records = records.filter((r) => !entries.some((e) => e.unitId === r.unitId && e.blockId === r.blockId))
      for (const e of entries) publicPayloads.delete(`${e.unitId}\0${e.blockId}`)
    },
  }
  const emit = vi.fn()
  const dependencies: SaveDependencies = {
    storage, backend: () => ({ name: 'indexeddb', impl: backend }), codec: () => jsonCodec,
    units: () => units,
    vm: () => ({ snapshot: () => copySaveState(state), restore: (saved) => { state = copySaveState(saved) }, stop: async () => {} }),
    resolveField: ({ value }) => value, emit,
  }
  return { manager: new SaveManager(dependencies), dependencies, storage, slots, emit,
    state: () => state, setState: (next: SaveState) => { state = next },
    setUnits: (next: SaveUnit[]) => { units = next },
    corruptRecords: () => { records = [{ schema: 99 } as unknown as Provenance] },
  }
}

describe('舞台快照（Q56／Q61）', () => {
  const S1 = { bg: 'assets/demo/image/bg.png', cast: [{ id: 'hero', asset: 'assets/demo/image/hero.png', position: 'left' as const, layer: 0 }], camera: { zoom: 1.5, x: 0.5, y: 0.5 } }
  it('Stage 在场：存档带可选字段 stage，读档在恢复 VM 之后依快照还原舞台', async () => {
    const harness = fixture()
    const order: string[] = []
    const restore = vi.fn(async () => void order.push('stage'))
    harness.dependencies.stage = () => ({ snapshot: () => structuredClone(S1), restore })
    await harness.manager.save('s')
    expect(harness.slots.get('s')!.stage).toEqual(S1)
    const vm = harness.dependencies.vm()
    harness.dependencies.vm = () => ({ ...vm, restore: (saved) => { order.push('vm'); vm.restore(saved) } })
    await harness.manager.load('s')
    expect(restore).toHaveBeenCalledWith(S1)
    expect(order).toEqual(['vm', 'stage'])
  })
  it('没有 Stage 或旧存档不带 stage：不写该字段、不还原舞台；舞台还原失败不影响读档', async () => {
    const harness = fixture()
    await harness.manager.save('old')
    expect(harness.slots.get('old')!.stage).toBeUndefined()
    const restore = vi.fn(async () => {})
    harness.dependencies.stage = () => ({ snapshot: () => S1, restore })
    await harness.manager.load('old')
    expect(restore).not.toHaveBeenCalled()
    await harness.manager.save('s')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    harness.dependencies.stage = () => ({ snapshot: () => S1, restore: async () => { throw new Error('没有播放区') } })
    await expect(harness.manager.load('s')).resolves.toMatchObject({ slot: 's' })
  })
  it('存档里的舞台快照形状不对即视为损坏', () => {
    const base = { format: 1, slot: 'x', savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 1, visited: [], units: [] }
    expect(() => copySaveRecord({ ...base, stage: { ...S1, camera: { zoom: 0, x: 0.5, y: 0.5 } } })).toThrow()
    expect(() => copySaveRecord({ ...base, stage: { ...S1, cast: [S1.cast[0], S1.cast[0]] } })).toThrow()
    expect(copySaveRecord({ ...base, stage: S1 }).stage).toEqual(S1)
  })
  it('立绘可带 params 随快照保存并原样复制；params 不是对象即视为损坏（Q68）', () => {
    const base = { format: 1, slot: 'x', savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 1, visited: [], units: [] }
    const params = { motion: 2, face: 'smile' }
    const withParams = { ...S1, cast: [{ ...S1.cast[0]!, params }] }
    const copied = copySaveRecord({ ...base, stage: withParams }).stage!
    expect(copied).toEqual(withParams)
    expect(copied.cast[0]!.params).not.toBe(params)
    expect(() => copySaveRecord({ ...base, stage: { ...S1, cast: [{ ...S1.cast[0]!, params: [1] }] } })).toThrow()
    expect(() => copySaveRecord({ ...base, stage: { ...S1, cast: [{ ...S1.cast[0]!, params: 'x' }] } })).toThrow()
  })
  it('立绘的纵向位置与缩放随快照保存并原样复制；越界即视为损坏（Q97）', () => {
    const base = { format: 1, slot: 'x', savedAt: 1, position: { graph: 'demo:story', node: 'start', pc: 0 }, flags: {}, rng: 1, visited: [], units: [] }
    const placed = { ...S1, cast: [{ ...S1.cast[0]!, y: 0.7, scale: 1.5 }] }
    expect(copySaveRecord({ ...base, stage: placed }).stage).toEqual(placed)
    expect(() => copySaveRecord({ ...base, stage: { ...S1, cast: [{ ...S1.cast[0]!, y: 1.2 }] } })).toThrow()
    expect(() => copySaveRecord({ ...base, stage: { ...S1, cast: [{ ...S1.cast[0]!, scale: 0 }] } })).toThrow()
  })
})

describe('存档与归属登记', () => {
  it('读档先等旧运行停止，再恢复；章节身份经编解码保留', async () => {
    const harness = fixture()
    harness.state().position.chapter = 'demo:chapter'
    await harness.manager.save('saved')
    const restore = vi.fn()
    let finish!: () => void
    const stop = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    harness.dependencies.vm = () => ({ snapshot: harness.state, restore, stop })
    const pending = harness.manager.load('saved')
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
    expect(restore).not.toHaveBeenCalled()
    finish()
    await pending
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ position: expect.objectContaining({ chapter: 'demo:chapter' }) }))
    expect(jsonCodec.decode(jsonCodec.encode(harness.slots.get('saved')!)).position.chapter).toBe('demo:chapter')
  })
  it('保存位置、旗标、随机状态及分支记录；读取副本不会改动持久数据', async () => {
    const harness = fixture()
    const before = copySaveState(harness.state())
    const summary = await harness.manager.save('manual-1')
    summary.position.pc = 999
    harness.setState({ ...before, rng: 1, visited: [], flags: {} })
    expect(await harness.manager.load('manual-1')).toEqual({ slot: 'manual-1', missingUnits: [] })
    expect(harness.state()).toEqual(before)
    expect((await harness.manager.list())[0]!.position.pc).toBe(2)
    expect(harness.emit.mock.calls.map(([event]) => event)).toEqual(['save:on-save', 'save:on-load'])
    const records = await harness.manager.orphans()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ unitId: 'demo.story', version: '1.0.0', cleanable: 'closed', orphan: false })
    expect(records[0]!.bytes).toBe(new TextEncoder().encode(JSON.stringify(before.flags)).length)
  })

  it('卸载保留进度；缺失包读档只提示，另存仍保留其旗标与归属', async () => {
    const harness = fixture()
    await harness.manager.save('original')
    harness.setUnits([])
    expect((await harness.manager.orphans())[0]!.orphan).toBe(true)
    expect((await harness.manager.load('original')).missingUnits).toEqual([{ id: 'demo.story', version: '1.0.0' }])
    await harness.manager.save('copy')
    expect(harness.slots.get('copy')!.flags).toEqual({ 'demo:route': 'left' })
    expect(harness.slots.get('copy')!.units).toEqual([{ id: 'demo.story', version: '1.0.0' }])
    expect((await harness.manager.orphans()).map((record) => record.orphan)).toEqual([true, true])
    harness.state().flags['unknown:new'] = true
    await expect(harness.manager.save('bad')).rejects.toThrow('没有已装载的所有者')
    expect(harness.slots.has('bad')).toBe(false)
  })

  it('同一稳定身份升级复用数据块；装载不刷新认领时间，实际读档才刷新', async () => {
    const time = vi.spyOn(Date, 'now').mockReturnValue(100)
    const harness = fixture()
    await harness.manager.save('1')
    harness.setUnits([])
    time.mockReturnValue(200)
    harness.setUnits([{ id: 'demo.story', version: '2.0.0', flagNamespaces: ['demo'], persistence: 'closed' }])
    expect((await harness.manager.orphans())[0]).toMatchObject({ firstWrittenAt: 100, lastClaimedAt: 100, orphan: false })
    await harness.manager.load('1')
    expect((await harness.manager.orphans())[0]).toMatchObject({ firstWrittenAt: 100, lastClaimedAt: 200, version: '2.0.0' })
    time.mockReturnValue(300)
    await harness.manager.save('1')
    expect(await harness.manager.orphans()).toHaveLength(1)
    expect((await harness.manager.orphans())[0]).toMatchObject({ firstWrittenAt: 100, lastClaimedAt: 300 })
  })

  it('修改旗标的机制不能更改归属与可清理性；不合法的返回值拒绝保存', async () => {
    const harness = fixture()
    harness.setUnits([{ id: 'demo.story', version: '1.0.0', flagNamespaces: ['demo'], persistence: 'public' }])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    harness.dependencies.resolveField = () => 'changed'
    await harness.manager.save('1')
    expect(harness.slots.get('1')!.flags['demo:route']).toBe('changed')
    expect((await harness.manager.orphans())[0]).toMatchObject({ unitId: 'demo.story', cleanable: 'closed' })
    expect(warn).toHaveBeenCalled()
    harness.dependencies.resolveField = () => Infinity
    await expect(harness.manager.save('2')).rejects.toThrow('旗标不合法')
    expect(harness.slots.has('2')).toBe(false)
  })

  it('写入失败不广播保存成功，后续重试仍可成功；损坏归属拒绝写入和删除', async () => {
    const harness = fixture()
    const commit = harness.storage.commit
    harness.storage.commit = async () => { throw new Error('空间不足') }
    await expect(harness.manager.save('1')).rejects.toThrow('空间不足')
    expect(harness.slots.size).toBe(0)
    expect(harness.emit).not.toHaveBeenCalled()
    harness.storage.commit = commit
    await harness.manager.save('1')
    harness.corruptRecords()
    await expect(harness.manager.save('1')).rejects.toThrow('归属登记')
    await expect(harness.manager.orphans()).rejects.toThrow('归属登记')
    expect(harness.slots.get('1')!.flags['demo:route']).toBe('left')
  })

  it('损坏状态与改变内容的编解码器不覆盖运行状态或已存进度', async () => {
    const harness = fixture()
    await harness.manager.save('1')
    const before = copySaveState(harness.state())
    harness.slots.get('1')!.rng = -1
    await expect(harness.manager.load('1')).rejects.toThrow('随机数状态')
    expect(harness.state()).toEqual(before)
    harness.dependencies.codec = () => ({ ...jsonCodec, decode: (text) => ({ ...jsonCodec.decode(text), rng: 999 }) })
    await expect(harness.manager.save('2')).rejects.toThrow('未保留完整状态')
    expect(harness.slots.has('2')).toBe(false)
  })

  it('显式删除一个槽位，只移除该槽位的数据与归属', async () => {
    const harness = fixture()
    await harness.manager.save('1')
    await harness.manager.save('2')
    await harness.manager.remove('1')
    expect((await harness.manager.list()).map((slot) => slot.slot)).toEqual(['2'])
    expect(await harness.manager.orphans()).toHaveLength(1)
  })
})

describe('存档分支记录的预算（附录 D Q82）', () => {
  const base = { position: { graph: 'demo:ch1', node: 'start', pc: 0 }, flags: {}, rng: 1 }
  it('至多 1,000,000 条、每条至多 1 KiB；稀疏数组与非字符串一律拒绝', () => {
    expect([VISITED_LIMIT, VISITED_ENTRY_BYTES]).toEqual([1_000_000, 1024])
    expect(copySaveState({ ...base, visited: ['demo:ch1#a', '中'.repeat(341)] }).visited).toHaveLength(2)
    expect(() => copySaveState({ ...base, visited: ['中'.repeat(342)] })).toThrow('存档分支记录不合法')
    expect(() => copySaveState({ ...base, visited: new Array(VISITED_LIMIT + 1).fill('x') })).toThrow('存档分支记录不合法')
    const sparse: string[] = []
    sparse[2] = 'demo:ch1#a'
    expect(() => copySaveState({ ...base, visited: sparse })).toThrow('存档分支记录不合法')
    expect(() => copySaveState({ ...base, visited: [1] })).toThrow('存档分支记录不合法')
  })
})
