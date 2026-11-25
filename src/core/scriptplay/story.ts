// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 剧情界面 core:story（设计文稿附录 D Q74、Q89，doc-v1.79.0）：经导航以 { chapter } 或 { resume: true } 打开，
// render 按参数启动播放，撤销即停播；一次播放的结果（主动停播除外）经 script:on-flow-end 只广播事实。
// 播放区（外壳给的容器）即其容器；演出与对话框照旧画在 platform:host.surface() 里。
import type { VmResult } from './vm'

export type StoryParams = { chapter: string } | { resume: true }

/** script:on-flow-end 的载荷（Q89）：一次播放的结果中除主动停播以外的三种，另带当时的章节 id（有则带）。 */
export type FlowEnd = (
  | Extract<VmResult, { status: 'ended' | 'halted' }>
  | { status: 'error'; detail: string; at?: VmResult['at'] }
) & { chapter?: string }

interface StoryFlow {
  play(chapterId: string, seed?: number, options?: { signal?: AbortSignal }): Promise<{ result: VmResult; chapter: string }>
  resume(options?: { signal?: AbortSignal }): Promise<{ result: VmResult; chapter?: string }>
}

export interface StoryDeps {
  flow: StoryFlow
  /** 停播（连同章节衔接一并停下）。 */
  stop(): Promise<void>
  /** 若 flow 支持按挂载 signal 单独中止当前层，则撤下界面时只中止当前挂载而不打断挂起中的父剧情。 */
  readonly signalStop?: boolean
  emit(payload: FlowEnd): void
  seed(): number
}

/** core:story 只收这两种参数（Q89）：两者都不给、同时给或带其他字段即报错。 */
export function storyParams(params: Readonly<Record<string, unknown>>): StoryParams {
  const keys = Object.keys(params)
  if (keys.length === 1 && keys[0] === 'chapter' && typeof params.chapter === 'string' && params.chapter !== '') return { chapter: params.chapter }
  if (keys.length === 1 && keys[0] === 'resume' && params.resume === true) return { resume: true }
  throw new Error('core:story 的参数须为 { chapter: <章节 id> } 或 { resume: true }')
}

export function storyScreen(deps: StoryDeps) {
  return {
    screen: 'core:story',
    render(_container: unknown, options: { readonly params: Readonly<Record<string, unknown>> }): () => void {
      const mode = storyParams(options.params)
      const asked = 'chapter' in mode ? mode.chapter : undefined
      const session = new AbortController()
      let live = true
      const run = asked !== undefined
        ? deps.flow.play(asked, deps.seed(), { signal: session.signal })
        : deps.flow.resume({ signal: session.signal })
      run.then(({ result, chapter }) => {
        if (!live || result.status === 'stopped') return
        const at = chapter ?? asked
        deps.emit({ ...result, ...(at !== undefined ? { chapter: at } : {}) })
      }, (error: unknown) => {
        if (live) deps.emit({ status: 'error', detail: error instanceof Error ? error.message : String(error), ...(asked !== undefined ? { chapter: asked } : {}) })
      })
      return () => {
        live = false
        session.abort()
        if (!deps.signalStop) void deps.stop()
      }
    },
  }
}
