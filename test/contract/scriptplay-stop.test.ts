import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScriptVm, type ChoiceRenderer, type CommandSet, type DialogRenderer, type VmContext, type VmDeps } from '../../src/core/scriptplay/vm'
import { createFlags } from '../../src/core/scriptplay/flags'
import { CORE_COMMAND_SET } from '../../src/core/scriptplay/core-commands'
import { MechanismSlot } from '../../src/shared/slots'
import type { ScriptGraph } from '../../src/shared/ir'

afterEach(() => vi.useRealTimers())

function deferred<Value>() {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((done) => { resolve = done })
  return { promise, resolve }
}

function setup(body: ScriptGraph['nodes'][string]['body'], options: { dialog?: DialogRenderer; choice?: ChoiceRenderer; commands?: CommandSet; graph?: ScriptGraph } = {}) {
  const graph: ScriptGraph = options.graph ?? { ir: '1.0', id: 'demo:test', entry: 'start', nodes: { start: { body }, end: { body: [{ op: 'core:end' }] } }, edges: [{ id: 'next', from: 'start', to: 'end' }] }
  const slot = <Input, Output>(name: string) => new MechanismSlot<Input, Output>({ name, policy: 'trusted' }, () => undefined)
  const flags = createFlags()
  const events: string[] = []
  const deps: VmDeps = {
    graph: () => graph, flags,
    commandSet: (name) => name === 'core' ? CORE_COMMAND_SET : options.commands,
    resolveCommand: slot('script:resolve-command'), resolveCondition: slot('script:resolve-condition'),
    resolvePresentation: slot('script:resolve-presentation'), resolveFlow: slot('script:resolve-flow'),
    dialog: () => options.dialog, choice: () => options.choice,
    emit: (event) => { events.push(event) },
  }
  const vm = new ScriptVm(deps)
  vm.start(graph.id, 7)
  return { vm, flags, events, deps }
}

describe('出边选择（复核审计报告 P2-43）', () => {
  const graph: ScriptGraph = {
    ir: '1.0', id: 'demo:test', entry: 'start',
    nodes: { start: { body: [] }, end: { body: [{ op: 'core:end' }] }, secret: { body: [{ op: 'core:end' }] } },
    edges: [{ id: 'next', from: 'start', to: 'end' }, { id: 'hidden', from: 'secret', to: 'end' }],
  }
  it('resolve-flow 交回不在候选内的边：告警并按默认规则选择，不跳到伪造的去处', async () => {
    const { vm, deps } = setup([], { graph })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    deps.resolveFlow = { run: () => ({ from: 'start', to: 'secret' }) } as unknown as VmDeps['resolveFlow']
    const result = await vm.play()
    expect(result).toMatchObject({ status: 'ended', at: { node: 'end' } })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
  it('交回候选边的副本照样采用', async () => {
    const { vm, deps } = setup([], { graph })
    deps.resolveFlow = { run: (input: { candidates: readonly object[] }) => ({ ...input.candidates[0]! }) } as unknown as VmDeps['resolveFlow']
    expect(await vm.play()).toMatchObject({ status: 'ended', at: { node: 'end' } })
  })
})

describe('可中断的剧本运行', () => {
  it('未处理 signal 的旧对话渲染器也不会阻止停止；迟到兑现不再推进', async () => {
    const waiting = deferred<void>()
    const entered = deferred<void>()
    let signal: AbortSignal | undefined
    const { vm, events } = setup([{ op: 'core:say', args: { text: '等待' } }], { dialog: { say: (_, current) => { signal = current; entered.resolve(); return waiting.promise } } })
    const running = vm.play()
    await entered.promise
    await vm.stop()
    expect(signal?.aborted).toBe(true)
    expect((await running).status).toBe('stopped')
    expect(vm.snapshot()!.position.pc).toBe(0)
    waiting.resolve()
    await Promise.resolve()
    expect(events).not.toContain('script:on-advance')
    expect(vm.snapshot()!.position.node).toBe('start')
  })

  it('选项停止后迟到结果不能选分支，也不能覆盖恢复的位置', async () => {
    const waiting = deferred<number>()
    const entered = deferred<void>()
    const { vm, events } = setup([{ op: 'core:choice', args: { options: [{ text: '继续', edge: 'next' }] } }], { choice: { choose: () => { entered.resolve(); return waiting.promise } } })
    const running = vm.play()
    await entered.promise
    await vm.stop()
    vm.restore({ ...vm.snapshot()!, position: { graph: 'demo:test', node: 'end', pc: 0 } })
    waiting.resolve(0)
    await running
    await Promise.resolve()
    expect(events).not.toContain('script:on-choice')
    expect(vm.snapshot()!.position.node).toBe('end')
  })

  it('停止使旧命令上下文失效，不能再次写旗标或调用渲染器', async () => {
    const entered = deferred<VmContext>()
    const { vm, flags } = setup([{ op: 'demo:wait' }], { commands: { ns: 'demo', commands: { wait: (_, context) => { entered.resolve(context); return new Promise(() => {}) } } } })
    const running = vm.play()
    const context = await entered.promise
    const listener = vi.fn()
    context.flags.subscribe(listener)
    await vm.stop()
    expect((await running).status).toBe('stopped')
    expect(context.signal.aborted).toBe(true)
    expect(() => context.flags.apply({ flag: 'demo:stale', op: 'set', value: true })).toThrow('停止')
    expect(() => context.flags.restore({ 'demo:stale': true })).toThrow('停止')
    await expect(context.say({ text: '迟到' })).rejects.toThrow('停止')
    flags.apply({ flag: 'demo:live', op: 'set', value: true })
    expect(listener).not.toHaveBeenCalled()
    expect(flags.has('demo:stale')).toBe(false)
  })

  it('core:wait 中断时清除计时器；停止后可以重新播放', async () => {
    vi.useFakeTimers()
    const { vm } = setup([{ op: 'core:wait', args: { ms: 60_000 } }])
    const running = vm.play()
    await Promise.resolve()
    expect(vi.getTimerCount()).toBe(1)
    await vm.stop()
    expect((await running).status).toBe('stopped')
    expect(vi.getTimerCount()).toBe(0)
    const next = vm.play()
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await next).status).toBe('ended')
  })

  it('同步通知触发停止时，不执行空节点的出边和后续指令', async () => {
    const { vm, deps } = setup([])
    deps.emit = () => { void vm.stop() }
    expect((await vm.play()).status).toBe('stopped')
    expect(vm.snapshot()!.position.node).toBe('start')
  })

  it('命令名为 constructor 时不读取命令表原型链', async () => {
    const { vm } = setup([{ op: 'core:constructor' }])
    await expect(vm.play()).resolves.toMatchObject({ status: 'halted', code: 'SCRIPT_UNKNOWN_COMMAND', op: 'core:constructor' })
  })

  it('空节点自环会定期让出宏任务，外部 stop 可以中止', async () => {
    const graph: ScriptGraph = {
      ir: '1.0', id: 'demo:loop', entry: 'start', nodes: { start: { body: [] } },
      edges: [{ id: 'loop', from: 'start', to: 'start' }],
    }
    const { vm } = setup([], { graph })
    const running = vm.play()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await vm.stop()
    expect((await running).status).toBe('stopped')
    expect(vm.snapshot()!.position).toEqual({ graph: 'demo:loop', node: 'start', pc: 0 })
  })

  it('连续同步推进超过 10 万步判为死循环；其间有过真实等待即重新计数（附录 D Q78）', async () => {
    let spun = 0
    // 6 万步同步自旋 → core:wait 计时等待 → 再 6 万步：累计 12 万步，但没有哪一段连续超过 10 万
    const paced: CommandSet = { ns: 'demo', commands: {
      spin: () => (++spun % 60_000 === 0 ? undefined : { jump: 'a' }),
      spin2: () => (++spun % 60_000 === 0 ? undefined : { jump: 'b' }),
    } }
    const { vm } = setup([{ op: 'demo:spin', label: 'a' }, { op: 'core:wait', args: { ms: 1 } }, { op: 'demo:spin2', label: 'b' }, { op: 'core:end' }], { commands: paced })
    await expect(vm.play()).resolves.toMatchObject({ status: 'ended' })
    expect(spun).toBe(120_000)
    // 不等待地一直自旋：到第 10 万步即判为死循环
    spun = 0
    const forever: CommandSet = { ns: 'demo', commands: { spin: () => (spun++, { jump: 'a' }) } }
    const { vm: looping } = setup([{ op: 'demo:spin', label: 'a' }], { commands: forever })
    await expect(looping.play()).resolves.toMatchObject({ status: 'error', detail: expect.stringContaining('判为死循环') })
    expect(spun).toBeLessThanOrEqual(100_000)
  }, 60_000)

  it('选项渲染器持续返回无效序号时不会形成微任务死循环：期间让出宏任务，32 次后报错', async () => {
    const { vm } = setup([{ op: 'core:choice', args: { options: [{ text: '继续', edge: 'next' }] } }], { choice: { choose: async () => 999 } })
    let ticks = 0
    const timer = setInterval(() => void ticks++, 0)
    const result = await vm.play()
    clearInterval(timer)
    expect(result).toMatchObject({ status: 'error', detail: '选项渲染器连续返回无效序号' })
    expect(ticks).toBeGreaterThan(0)
  })
})
