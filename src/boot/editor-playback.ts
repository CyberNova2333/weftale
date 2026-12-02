// SPDX-License-Identifier: AGPL-3.0-only
import type { Context, Fiber } from 'cordis'
import type { EditorExtensionControl } from '../core/kernel/index'
import type { AuthorControl } from '../core/author/index'
import type { ResolveBlock } from '../core/author/node-view'
import type { FlowService, VmService, VmResult } from '../core/scriptplay/index'
import type { Position, VmNotice } from '../core/scriptplay/vm'
import type { Chapter } from '../core/scriptplay/chapters'
import type { AudioOutput, MixerService, Volumes } from '../core/audio/index'
import type { AcquireOptions, AssetHandle } from '../core/asset/index'
import type { ScriptGraph } from '../shared/ir'
import type { Registry } from '../shared/registry'
import type { ImplSlot } from '../shared/slots'
import type { Catalog, EditorProgram } from '../shell/editor-program'
import { openEditorAssets } from './editor-assets'
import type { I18nService, TextPresentation, TextViewService } from '../core/text/index'
import type { PlatformHostService } from '../core/platform/index'

export type PlaybackModules = Record<'scriptplay' | 'stage' | 'audio' | 'author' | 'asset' | 'text', Record<string, unknown>>
export interface EditorPlayback extends Catalog {
  language(): string
  subscribeExtensions(listener: () => void): () => void
  describe(program: EditorProgram, signal: AbortSignal, report: (message: string) => void, show: (resolve: ResolveBlock) => void): Promise<void>
  play(program: EditorProgram, surface: HTMLElement, signal: AbortSignal, report: (message: string) => void, seed: number, showBlocks?: (resolve: ResolveBlock) => void): Promise<VmResult>
}

/** 新实例仅挂启动层已核验的根模块与已获准的扩展。按会话提供文字、只读资源及声音输出，播放轨道、事件、旗标和语句历史各自独立。 */
export function editorPlayback(host: Context, fresh: () => Context, modules: PlaybackModules, extensions: EditorExtensionControl): EditorPlayback {
  const graphs = host.get('script:graphs') as Registry<ScriptGraph>
  const chapters = host.get('script:chapters') as Registry<Chapter>
  async function withExtensions<T>(program: EditorProgram, surface: HTMLElement | undefined, external: AbortSignal,
    report: (message: string) => void, showBlocks: ((resolve: ResolveBlock) => void) | undefined,
    run: (ctx: Context, vm: VmService, signal: AbortSignal) => Promise<{ value: T; keep?: boolean }>): Promise<T> {
    external.throwIfAborted()
    const changed = new AbortController()
    const signal = changed.signal
    const abort = () => changed.abort(external.reason)
    const ctx = fresh()
    const loader = host.get('kernel:loader') as { units(): { flagNamespaces?: readonly string[] }[] }
    const owners = [...loader.units()]
    // 未装包的草稿可试写本稿前缀及项目声明命名空间下的旗标；已装载的剧图遵循数据包实际声明的所有权。
    const owned = new Set(owners.flatMap((u) => u.flagNamespaces ?? []))
    const extra = new Set<string>()
    for (const ns of program.flagNamespaces ?? []) {
      if (!owned.has(ns)) extra.add(ns)
    }
    if (graphs.policyOf(program.start) === undefined && !owned.has(program.namespace)) {
      extra.add(program.namespace)
    }
    if (extra.size) owners.push({ flagNamespaces: [...extra] })
    const roots = new Set<Fiber>()
    const replica = extensions.openEditor(ctx, roots)
    const acquire = host.get('asset:acquire') as (path: string, opts: AcquireOptions) => Promise<AssetHandle>
    const release = host.get('asset:release') as (handle: AssetHandle) => void
    const image = program.image
    const media = program.media
    const languages = surface && program.languages
    const files = new Map(languages?.files)
    const hashes = new Map<string, string>()
    if (media) {
      for (const [path, item] of media) {
        files.set(path, item.blob)
        hashes.set(path, item.hash)
      }
    }
    if (image) {
      files.set(image.path, image.blob)
      hashes.set(image.path, image.hash)
    }
    const assetContext = files.size && surface ? fresh() : undefined
    const handles = new Map<AssetHandle, (handle: AssetHandle) => void>()
    let closed = false
    external.addEventListener('abort', abort, { once: true })
    const unsubscribe = extensions.subscribeEditor(() => changed.abort(new Error('编辑器扩展已变更，请重新播放。')))
    let vm: VmService | undefined
    let cleanup: Promise<unknown> | undefined
    const stop = () => {
      if (closed) return cleanup
      closed = true
      external.removeEventListener('abort', abort)
      signal.removeEventListener('abort', stop)
      unsubscribe()
      cleanup = Promise.all([vm?.stop(), replica.close()]).finally(() => {
        // 让舞台先归还纹理，此时借用的服务和独立资源管线仍然可用。
        ctx.fiber.dispose()
        for (const [handle, putBack] of handles) putBack(handle)
        handles.clear()
        assetContext?.fiber.dispose()
      })
      return cleanup
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      ctx.provide('kernel:loader', { units: () => owners, authorize: replica.authorize, released: replica.released })
      // 借来的宿主服务只放在内置呈现模块的域里。扩展与它们共用本次的命令和节点插槽。
      let presentation = ctx
      const borrowed = ['input:route', 'perf:tier', 'a11y:reduced-motion']
      const textServices = ['text:view', 'i18n:runtime']
      for (const name of [...borrowed, ...textServices, 'text:shaper@1', 'text:fonts', 'i18n:resolver@1',
        'platform:host', 'asset:acquire', 'asset:release', 'asset:exists']) presentation = presentation.isolate(name)
      const platform = host.get('platform:host') as PlatformHostService
      presentation.provide('platform:host', { surface: () => surface, language: () => languages?.language() ?? platform.language(), fonts: () => platform.fonts() })
      for (const name of languages ? borrowed : [...borrowed, ...textServices]) presentation.provide(name, host.get(name))
      async function mount(module: keyof PlaybackModules, config: unknown) {
        signal.throwIfAborted()
        const fiber = presentation.plugin(modules[module] as never, config as never)
        roots.add(fiber.ctx.fiber)
        await fiber
        signal.throwIfAborted()
      }
      const local = assetContext && await openEditorAssets(assetContext, modules.asset, files, hashes)
      signal.throwIfAborted()
      presentation.provide('asset:acquire', async (path: string, opts: AcquireOptions) => {
        const source = files.has(path) ? local : undefined
        const putBack = source?.release ?? release
        const handle = await (source?.acquire ?? acquire)(path, opts)
        if (closed || signal.aborted) {
          putBack(handle)
          throw new DOMException('临时播放已结束', 'AbortError')
        }
        handles.set(handle, putBack)
        return handle
      })
      presentation.provide('asset:release', (handle: AssetHandle) => {
        handles.get(handle)?.(handle)
        handles.delete(handle)
      })
      const exists = host.get('asset:exists') as (path: string) => boolean
      presentation.provide('asset:exists', (path: string) => files.has(path) || exists(path))
      if (languages) {
        const style: TextPresentation = {
          shapers: host.get('text:shaper@1') as TextPresentation['shapers'],
          fonts: host.get('text:fonts') as TextPresentation['fonts'],
        }
        await mount('text', { presentation: style })
        const runtime = presentation.get('i18n:runtime') as I18nService
        const view = presentation.get('text:view') as TextViewService
        view.setSpeed((host.get('text:view') as TextViewService).speed())
        presentation.effect(() => languages.subscribe(tag => runtime.setLanguage(tag)))
        runtime.setLanguage(languages.language())
      }
      ctx.on('script:on-command', raw => {
        const { op, at } = raw as { op: string; at: Position }
        const args = program.graph(at.graph)?.nodes[at.node]?.body[at.pc]?.args
        const path = op === 'core:say' ? args?.voice : args?.asset
        if (typeof path === 'string' && !files.has(path) && !exists(path)) report(at.graph + '#' + at.node + ' 第 ' + (at.pc + 1) + ' 条 ' + op + ' 找不到资源 ' + path)
      })
      const read = new Set<string>()
      ctx.provide('progress:stats', { isRead: (key: string) => read.has(key), markRead: (key: string) => read.add(key) })
      const onNotice = (n: VmNotice, detail?: string) => report(n.at.graph + '#' + n.at.node + ' 第 ' + (n.at.pc + 1) + ' 条 ' + n.op +
        (n.kind === 'optional-skipped' ? ' 为可选指令，已跳过。' : ' 的演出已跳过。' + (detail ?? '')))
      await mount('scriptplay', { source: program, onNotice })
      const output = (host.get('audio:output@1') as ImplSlot<AudioOutput>).current()?.impl
      await mount('audio', { output })
      const volumes = (host.get('audio:mixer') as MixerService).volumes()
      const mixer = ctx.get('audio:mixer') as MixerService
      for (const key of Object.keys(volumes) as (keyof Volumes)[]) mixer.setVolume(key, volumes[key])
      const compositor = (host.get('stage:compositor@1') as ImplSlot<unknown>).current()?.name
      await mount('stage', { compositor })
      let author!: AuthorControl
      await mount('author', { onAuthorControl: (value: AuthorControl) => { author = value } })
      await replica.load()
      signal.throwIfAborted()
      showBlocks?.(author.resolveBlock)
      signal.throwIfAborted()
      vm = ctx.get('script:vm') as VmService
      const result = await run(ctx, vm, signal)
      signal.throwIfAborted()
      if (!result.keep) await stop()
      return result.value
    } catch (error) {
      await stop()
      if (signal.aborted) throw signal.reason
      throw error
    }
  }
  return {
    language: () => (host.get('i18n:runtime') as I18nService).language(),
    subscribeExtensions: listener => extensions.subscribeEditor(listener),
    graph: id => graphs.get(id),
    chapters: () => new Map(chapters.ids().map(id => [id, chapters.get(id)!])),
    describe: (program, signal, report, show) =>
      withExtensions(program, undefined, signal, report, show, async () => ({ value: undefined })),
    play(program, surface, external, report, seed, showBlocks) {
      return withExtensions(program, surface, external, report, showBlocks, async (ctx, vm, signal) => {
        let result: VmResult
        if (program.chapter) {
          const flow = ctx.get('script:flow') as FlowService
          if (!flow.chapters().find(c => c.id === program.chapter)?.available) throw new Error('章节 ' + program.chapter + ' 的进入条件尚未满足。')
          result = (await flow.play(program.chapter, seed, { signal })).result
        } else {
          vm.start(program.start, seed)
          result = await vm.play()
        }
        // 节点预览保留末帧，直到下一次编辑或离开工作台。
        return { value: result, keep: program.singleNode && result.status === 'ended' }
      })
    },
  }
}
