// SPDX-License-Identifier: AGPL-3.0-only
import type { Context } from 'cordis'
import type { FlowService, VmService, VmResult } from '../core/scriptplay/index'
import type { Position, VmNotice } from '../core/scriptplay/vm'
import type { Chapter } from '../core/scriptplay/chapters'
import type { AudioOutput, MixerService, Volumes } from '../core/audio/index'
import type { AcquireOptions, AssetHandle } from '../core/asset/index'
import type { ScriptGraph } from '../shared/ir'
import type { Registry } from '../shared/registry'
import type { ImplSlot, WriteRequest } from '../shared/slots'
import type { Catalog, EditorProgram } from '../shell/editor-program'

export type PlaybackModules = Record<'scriptplay' | 'stage' | 'audio', Record<string, unknown>>
export interface EditorPlayback extends Catalog {
  play(program: EditorProgram, surface: HTMLElement, signal: AbortSignal, report: (message: string) => void, seed: number): Promise<VmResult>
}

/** 新实例仅挂启动层已核验的三个根模块。借用文字、只读资源及声音输出，播放轨道、事件、旗标和语句历史各自独立。 */
export function editorPlayback(host: Context, fresh: () => Context, modules: PlaybackModules): EditorPlayback {
  const graphs = host.get('script:graphs') as Registry<ScriptGraph>
  const chapters = host.get('script:chapters') as Registry<Chapter>
  return {
    graph: id => graphs.get(id),
    chapters: () => new Map(chapters.ids().map(id => [id, chapters.get(id)!])),
    async play(program, surface, signal, report, seed) {
      signal.throwIfAborted()
      const ctx = fresh()
      const loader = host.get('kernel:loader') as { units(): { flagNamespaces?: readonly string[] }[] }
      const owners = [...loader.units()]
      // 未装包的草稿可以试写本稿前缀下的旗标；已装载的剧图遵循数据包实际声明的所有权。
      if (graphs.policyOf(program.start) === undefined) owners.push({ flagNamespaces: [program.namespace] })
      // 此容器只有框架内置呈现者可以登记；不把正式装载器的写能力带进临时播放。
      ctx.provide('kernel:loader', {
        units: () => owners,
        authorize(_caller: unknown, req: WriteRequest) {
          if (req.kind !== 'register' || req.slot !== 'script:presentation@1' || !req.name.startsWith('core:')) {
            throw new Error('临时播放只接受框架演出登记。')
          }
        },
      })
      ctx.provide('platform:host', { surface: () => surface })
      for (const name of ['text:view', 'i18n:runtime', 'input:route', 'perf:tier', 'a11y:reduced-motion']) ctx.provide(name, host.get(name))
      const acquire = host.get('asset:acquire') as (path: string, opts: AcquireOptions) => Promise<AssetHandle>
      const release = host.get('asset:release') as (handle: AssetHandle) => void
      const handles = new Set<AssetHandle>()
      let closed = false
      ctx.provide('asset:acquire', async (path: string, opts: AcquireOptions) => {
        const handle = await acquire(path, opts)
        if (closed || signal.aborted) {
          release(handle)
          throw new DOMException('临时播放已结束', 'AbortError')
        }
        handles.add(handle)
        return handle
      })
      ctx.provide('asset:release', (handle: AssetHandle) => { if (handles.delete(handle)) release(handle) })
      const exists = host.get('asset:exists') as (path: string) => boolean
      ctx.on('script:on-command', raw => {
        const { op, at } = raw as { op: string; at: Position }
        const args = program.graph(at.graph)?.nodes[at.node]?.body[at.pc]?.args
        const path = op === 'core:say' ? args?.voice : args?.asset
        if (typeof path === 'string' && !exists(path)) report(at.graph + '#' + at.node + ' 第 ' + (at.pc + 1) + ' 条 ' + op + ' 找不到资源 ' + path)
      })
      const read = new Set<string>()
      ctx.provide('progress:stats', { isRead: (key: string) => read.has(key), markRead: (key: string) => read.add(key) })
      const stop = () => {
        if (closed) return
        closed = true
        for (const handle of handles) release(handle)
        handles.clear()
        void ctx.fiber.dispose()
      }
      signal.addEventListener('abort', stop, { once: true })
      try {
        const onNotice = (n: VmNotice, detail?: string) => report(n.at.graph + '#' + n.at.node + ' 第 ' + (n.at.pc + 1) + ' 条 ' + n.op +
          (n.kind === 'optional-skipped' ? ' 为可选指令，已跳过。' : ' 的演出已跳过。' + (detail ?? '')))
        await ctx.plugin(modules.scriptplay as never, { source: program, onNotice } as never)
        signal.throwIfAborted()
        const output = (host.get('audio:output@1') as ImplSlot<AudioOutput>).current()?.impl
        await ctx.plugin(modules.audio as never, { output } as never)
        signal.throwIfAborted()
        const volumes = (host.get('audio:mixer') as MixerService).volumes()
        const mixer = ctx.get('audio:mixer') as MixerService
        for (const key of Object.keys(volumes) as (keyof Volumes)[]) mixer.setVolume(key, volumes[key])
        const compositor = (host.get('stage:compositor@1') as ImplSlot<unknown>).current()?.name
        await ctx.plugin(modules.stage as never, { compositor } as never)
        signal.throwIfAborted()
        const vm = ctx.get('script:vm') as VmService
        let result: VmResult
        if (program.chapter) {
          const flow = ctx.get('script:flow') as FlowService
          if (!flow.chapters().find(c => c.id === program.chapter)?.available) throw new Error('章节 ' + program.chapter + ' 的进入条件尚未满足。')
          result = (await flow.play(program.chapter, seed, { signal })).result
        } else {
          vm.start(program.start, seed)
          result = await vm.play()
        }
        signal.throwIfAborted()
        // 节点预览保留末帧；完整试玩或指令错误收场后，只把结果留给编辑器。
        if (!program.singleNode || result.status !== 'ended') {
          signal.removeEventListener('abort', stop)
          stop()
        }
        return result
      } catch (error) {
        signal.removeEventListener('abort', stop)
        if (!signal.aborted) stop()
        throw error
      }
    },
  }
}
