// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).

// 双指轻点返回适配入口：复用统一的剧情多指手势识别器，仅转交 two-finger-tap。
import { bindStoryTouchGestures } from './touch-gestures'

export function bindTwoFingerTap(root: HTMLElement, layerAt: (target: Node) => Element | undefined, back: () => void) {
  return bindStoryTouchGestures(root, layerAt, (gesture) => {
    if (gesture === 'two-finger-tap') back()
  })
}
