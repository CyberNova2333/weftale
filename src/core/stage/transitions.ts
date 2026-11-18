// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 三个内置过渡（设计文稿附录 D Q61，doc-v1.52.0）：只用渲染器句柄的 opacity 与场景的 screen，
// 因此 canvas、pixi 两个后端与私有渲染器通用。
import { tween } from './motion'
import type { StageTransitionRenderer } from './types'

const BOTH = ['canvas', 'pixi'] as const

export const BUILTIN_TRANSITIONS: Readonly<Record<'core:fade' | 'core:fade-out' | 'core:fade-in', StageTransitionRenderer>> = {
  // 背景、立绘换图与出入场的交叉淡化
  'core:fade': {
    backend: BOTH,
    async run(_scene, { from, to, ms, signal }) {
      await Promise.all([
        from ? tween((v) => { from.opacity = v }, from.opacity, 0, ms, signal) : undefined,
        to ? tween((v) => { to.opacity = v }, to.opacity, 1, ms, signal) : undefined,
      ])
    },
  },
  // 整屏淡出到黑并保持；用在背景或立绘上时只淡出旧图
  'core:fade-out': {
    backend: BOTH,
    async run(scene, { target, from, ms, signal }) {
      if (target === 'screen') return tween((v) => scene.screen(v), 0, 1, ms, signal)
      if (from) await tween((v) => { from.opacity = v }, from.opacity, 0, ms, signal)
    },
  },
  // 从黑淡入；用在背景或立绘上时只淡入新图
  'core:fade-in': {
    backend: BOTH,
    async run(scene, { target, to, ms, signal }) {
      if (target === 'screen') return tween((v) => scene.screen(v), 1, 0, ms, signal)
      if (to) await tween((v) => { to.opacity = v }, to.opacity, 1, ms, signal)
    },
  },
}
