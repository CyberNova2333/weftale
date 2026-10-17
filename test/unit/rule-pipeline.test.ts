import { describe, expect, it } from 'vitest'
import { RulePipeline } from '../../src/shared/rule-pipeline'

interface State { readonly value: number }
interface Action { readonly name: string }
interface Event { readonly type: string; readonly value?: number }

const pipeline = () => new RulePipeline<State, Action, Event>(['validate', 'resolve', 'commit'])

describe('通用规则管线', () => {
  it('按阶段、优先级、登记顺序执行，并累积状态、行动与事件', () => {
    const rules = pipeline()
    rules.register({
      id: 'commit-late', phase: 'commit', priority: 10,
      run: ({ state, events }) => ({ state: { value: state.value + events.length }, events: [{ type: 'committed' }] }),
    })
    rules.register({
      id: 'resolve-first', phase: 'resolve', priority: 0,
      run: ({ state }) => ({ state: { value: state.value + 1 }, action: { name: 'resolved' }, events: [{ type: 'resolved', value: state.value + 1 }] }),
    })
    rules.register({
      id: 'resolve-second', phase: 'resolve', priority: 0,
      run: ({ state, action, events }) => ({ state: { value: state.value + 1 }, action: { name: `${action.name}!` }, events: [{ type: `${events[0]!.type}-again` }] }),
    })
    rules.register({
      id: 'validate', phase: 'validate',
      run: ({ state }) => ({ events: [{ type: 'validated', value: state.value }] }),
    })

    expect(rules.rules()).toEqual(['validate', 'resolve-first', 'resolve-second', 'commit-late'])
    expect(rules.run({ state: { value: 1 }, action: { name: 'start' } })).toEqual({
      state: { value: 6 }, action: { name: 'resolved!' },
      events: [
        { type: 'validated', value: 1 },
        { type: 'resolved', value: 2 },
        { type: 'validated-again' },
        { type: 'committed' },
      ],
    })
  })

  it('登记返回可撤销函数，撤销后不再执行规则', () => {
    const rules = pipeline()
    const temporary = { id: 'temporary', phase: 'resolve', run: () => ({ events: [{ type: 'temporary' }] }) }
    const dispose = rules.register(temporary)
    temporary.id = 'changed-after-register'
    expect(rules.rules()).toEqual(['temporary'])
    dispose()
    dispose()
    expect(rules.rules()).toEqual([])
    expect(rules.run({ state: { value: 0 }, action: { name: 'start' } }).events).toEqual([])
  })

  it('冻结阶段、上下文与输出容器', () => {
    const rules = pipeline()
    let contextEvents: readonly Event[] | undefined
    rules.register({
      id: 'inspect', phase: 'validate',
      run: (context) => {
        contextEvents = context.events
        expect(Object.isFrozen(context)).toBe(true)
        expect(Object.isFrozen(context.events)).toBe(true)
        return { events: [{ type: 'inspected' }] }
      },
    })

    const output = rules.run({ state: { value: 0 }, action: { name: 'start' } })
    expect(Object.isFrozen(rules.phases())).toBe(true)
    expect(Object.isFrozen(rules.rules())).toBe(true)
    expect(Object.isFrozen(contextEvents)).toBe(true)
    expect(Object.isFrozen(output)).toBe(true)
    expect(Object.isFrozen(output.events)).toBe(true)
  })

  it('拒绝重复阶段、未知阶段、重复规则与非法效果', () => {
    expect(() => new RulePipeline(['resolve', 'resolve'])).toThrow('阶段名不得重复')
    const rules = pipeline()
    expect(() => rules.register({ id: 'bad-phase', phase: 'other', run: () => undefined })).toThrow('阶段未登记')
    rules.register({ id: 'same', phase: 'resolve', run: () => undefined })
    expect(() => rules.register({ id: 'same', phase: 'resolve', run: () => undefined })).toThrow('规则已登记')
    rules.register({ id: 'bad-events', phase: 'commit', run: () => ({ events: 'bad' as never }) })
    expect(() => rules.run({ state: { value: 0 }, action: { name: 'start' } })).toThrow('events 须为数组')
  })
})
