// Explore 数据与默认路径（Q112）：引用、资源位置、几何与稳定顺序。
import { describe, expect, it } from 'vitest'
import { validateAction, validateItem, validateMap, validatePresentation } from '../../src/core/explore/data'
import { findPath } from '../../src/core/explore/logic'

const map = {
  start: 'entry',
  nodes: {
    entry: { presentation: 'demo:room', hotspots: [
      { id: 'east', action: { type: 'move', node: 'east' } },
      { id: 'south', action: { type: 'move', node: 'south' } },
    ] },
    east: { presentation: 'demo:room', hotspots: [{ id: 'end', action: { type: 'move', node: 'end' } }] },
    south: { presentation: 'demo:room', hotspots: [{ id: 'end', action: { type: 'move', node: 'end' } }] },
    end: { presentation: 'demo:room' },
  },
} as const

describe('Explore 数据校验', () => {
  it('接受四类动作，并拒绝未知字段、不存在的移动目标与资源路径冒充稳定 ID', () => {
    expect(validateMap(map)).toBeUndefined()
    for (const action of [
      { type: 'flags', ops: [{ flag: 'demo:seen', op: 'set', value: true }] },
      { type: 'script', chapter: 'demo:chapter' },
      { type: 'inspect', text: '调查文本' },
    ]) expect(validateAction(action)).toBeUndefined()
    expect(validateMap({ ...map, nodes: { entry: { presentation: 'demo:room', hotspots: [{ id: 'move', action: { type: 'move', node: 'missing' } }] } } })).toContain('目标不存在')
    expect(validateMap({ ...map, nodes: { entry: { presentation: 'assets/demo/image/room.png' } } })).toContain('稳定表现 ID')
    expect(validateMap({ ...map, extra: true })).toContain('不认识的字段')
    expect(validateAction({ type: 'flags', ops: [] })).toContain('1–')
  })

  it('表现条目分管 VPath 与几何；道具图标只引用表现 ID', () => {
    expect(validatePresentation({ background: 'assets/demo/image/room.png', hotspots: { entry: { x: 0, y: 0, width: 1, height: 1 } } })).toBeUndefined()
    for (const presentation of [
      {}, { background: 'demo:room' }, { hotspots: { entry: { x: 0, y: 0, width: 0, height: 1 } } },
      { hotspots: { entry: { x: 0.5, y: 0, width: 0.6, height: 1 } } },
      { hotspots: { entry: { x: -0.1, y: 0, width: 0.5, height: 1 } } },
    ]) expect(validatePresentation(presentation)).toBeDefined()
    expect(validateItem({ name: '调查手册', description: '一本手册', icon: 'demo:icon', consumable: true })).toBeUndefined()
    expect(validateItem({ name: '调查手册', icon: 'assets/demo/image/icon.png' })).toContain('稳定表现 ID')
    expect(validateItem({ description: '缺少名字' })).toBeDefined()
  })
})

describe('Explore 默认寻路', () => {
  it('按节点与热区声明顺序做广度优先搜索，包含起终点', () => {
    expect(findPath(map, 'entry', 'end')).toEqual(['entry', 'east', 'end'])
    expect(findPath(map, 'entry', 'entry')).toEqual(['entry'])
    expect(findPath(map, 'end', 'entry')).toEqual([])
    expect(findPath(map, 'entry', 'missing')).toEqual([])
  })
})
