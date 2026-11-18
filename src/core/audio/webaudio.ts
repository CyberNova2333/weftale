// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置输出 webaudio（设计文稿附录 D Q55 E2、Q59，doc-v1.48.0）：一个 AudioContext；
// 在文档捕获阶段监听首次 pointerdown／keydown／touchend，在该手势内 resume()（浏览器要求首次用户操作后才能出声）。
import type { AudioOutput, ContextLike } from './engine'

const GESTURES = ['pointerdown', 'keydown', 'touchend'] as const

export function webAudioOutput(doc: Document | undefined = globalThis.document): AudioOutput & { dispose(): void } {
  let context: AudioContext | undefined
  const make = (): AudioContext => {
    if (!context) {
      if (typeof AudioContext !== 'function') throw new Error('当前环境没有 AudioContext')
      context = new AudioContext()
    }
    return context
  }
  const detach = () => {
    for (const type of GESTURES) doc?.removeEventListener(type, onGesture, true)
  }
  function onGesture(): void {
    let c: AudioContext
    try {
      c = make()
    } catch {
      return detach()
    }
    if (c.state === 'running') return detach()
    c.resume().then(() => {
      if (c.state === 'running') detach()
    }, () => undefined)
  }
  for (const type of GESTURES) doc?.addEventListener(type, onGesture, true)
  return {
    context: () => make() as unknown as ContextLike,
    unlocked: () => context?.state === 'running',
    dispose() {
      detach()
      void context?.close().catch(() => undefined)
      context = undefined
    },
  }
}
