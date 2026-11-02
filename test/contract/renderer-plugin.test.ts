import { afterEach, describe, expect, it } from 'vitest'
import source from '../fixtures/card-dialog.js?raw'
import { startKernel, type Harness } from '../helpers/kernel-harness'
import { baseManifest, makeUnit, newKeyPair, type FileMap } from '../helpers/packs'
import type { VmService } from '../../src/core/scriptplay/index'
import type { DialogRenderer } from '../../src/core/scriptplay/vm'
import type { ImplSlot } from '../../src/shared/slots'

let harness: Harness | undefined
let surface: HTMLElement | undefined
afterEach(async () => {
  await harness?.dispose()
  harness = undefined
  surface?.remove()
  surface = undefined
})

const keys = newKeyPair()
const pack = (files: FileMap) => ({ form: 'builtin', source: { files } })
const renderer = async (id = 'demo.card', name = 'card') => makeUnit({
  ...baseManifest, id, kind: 'plugin', entry: 'code/index.js', budget: {},
  registers: [{ slot: 'dialog:renderer@1', name }],
}, { 'code/index.js': source }, await keys)

async function setup() {
  surface = document.createElement('section')
  document.body.append(surface)
  harness = await startKernel({ scriptplay: true, text: true, surface })
  const story = await makeUnit({ ...baseManifest, id: 'demo.story', kind: 'datapack', ir: '^1' }, {
    'data/script/graphs/demo/card.json': JSON.stringify({ value: {
      ir: '1.0', id: 'demo:card', entry: 'start',
      nodes: { start: { body: [{ op: 'core:say', args: { text: '<b>同一段原创台词</b>' } }] } }, edges: [],
    } }),
  })
  expect(await harness.control.load(pack(story))).toMatchObject([{ status: 'loaded', kind: 'datapack' }])
  return {
    vm: harness.root.get('script:vm') as VmService,
    slot: harness.root.get('dialog:renderer@1') as ImplSlot<DialogRenderer>,
  }
}

describe('对话渲染器插件夹具', () => {
  it('只登记新实现，无 Mod 提权；同名顶替在执行前拒绝', async () => {
    harness = await startKernel({ scriptplay: true, text: true })
    expect(await harness.control.load(pack(await renderer()))).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    expect(harness.decisions.map((decision) => decision.codes)).toEqual([['GUARD_PUBLISHER_UNLISTED']])
    const slot = harness.root.get('dialog:renderer@1') as ImplSlot<DialogRenderer>
    expect(slot.current()?.name).toBe('builtin')
    expect(slot.names()).toEqual(['builtin', 'card'])
    expect(await harness.control.load(pack(await renderer('demo.duplicate')))).toMatchObject([{ status: 'rejected', code: 'GUARD_SLOT_NAME_TAKEN' }])
    expect(await harness.control.load(pack(await renderer('demo.replace', 'builtin')))).toMatchObject([{ status: 'rejected', code: 'GUARD_SLOT_NAME_TAKEN' }])
    expect(slot.current()?.name).toBe('builtin')
    expect(harness.decisions).toHaveLength(1)
  })

  it.skipIf(typeof document === 'undefined')('同一剧本换成可点击卡片界面；卸载回落内置界面，不改 VM 结果', async () => {
    const { vm, slot } = await setup()
    // 本用例只测界面替换：逐字速度设为 0（立即显示），一下点击即推进（Q67）
    ;(harness!.root.get('text:view') as { setSpeed(cps: number): void }).setSpeed(0)
    vm.start('demo:card', 7)
    const original = vm.play()
    await expect.poll(() => surface?.querySelector('.adv-dialog-text')?.textContent).toBe('<b>同一段原创台词</b>')
    await new Promise((resolve) => setTimeout(resolve, 160))
    surface!.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    expect((await original).status).toBe('ended')
    const originalSnapshot = vm.snapshot()

    const decisionCount = harness!.decisions.length
    expect(await harness!.control.load(pack(await renderer()))).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    expect(harness!.decisions.slice(decisionCount).flatMap((decision) => decision.codes)).toEqual(['GUARD_PUBLISHER_UNLISTED'])
    slot.select('card')
    vm.start('demo:card', 7)
    const alternate = vm.play()
    await expect.poll(() => surface?.querySelector<HTMLButtonElement>('.fixture-card-dialog button')?.disabled).toBe(false)
    expect(surface!.querySelector('.adv-dialog-view')).toBeNull()
    expect(surface!.querySelector('.fixture-card-text')!.textContent).toBe('<b>同一段原创台词</b>')
    expect(surface!.querySelector('b')).toBeNull()
    expect(getComputedStyle(surface!.querySelector('.fixture-card-dialog')!).display).toBe('grid')
    surface!.querySelector<HTMLButtonElement>('button')!.click()
    expect(await alternate).toMatchObject({ status: 'ended' })
    expect(vm.snapshot()).toEqual(originalSnapshot)
    expect(surface!.childElementCount).toBe(0)

    await harness!.control.unload('demo.card')
    expect(slot.current()?.name).toBe('builtin')
    expect(slot.has('card')).toBe(false)
    vm.start('demo:card', 7)
    const restored = vm.play()
    await expect.poll(() => surface?.querySelector('.adv-dialog-text')?.textContent).toBe('<b>同一段原创台词</b>')
    await new Promise((resolve) => setTimeout(resolve, 160))
    surface!.querySelector<HTMLElement>('.adv-dialog-view')!.click()
    expect((await restored).status).toBe('ended')
    expect(vm.snapshot()).toEqual(originalSnapshot)
  })

  it.skipIf(typeof document === 'undefined')('停止等待中的卡片对话时清理界面，旧按钮不能推进', async () => {
    const { vm, slot } = await setup()
    expect(await harness!.control.load(pack(await renderer()))).toMatchObject([{ status: 'loaded', kind: 'plugin' }])
    slot.select('card')
    vm.start('demo:card', 7)
    const playing = vm.play()
    await expect.poll(() => surface?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false)
    const oldButton = surface!.querySelector<HTMLButtonElement>('button')!
    await vm.stop()
    expect((await playing).status).toBe('stopped')
    const stopped = vm.snapshot()
    expect(surface!.childElementCount).toBe(0)
    oldButton.click()
    expect(vm.snapshot()).toEqual(stopped)
  })
})
