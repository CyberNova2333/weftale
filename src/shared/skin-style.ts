// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 控件级皮肤的样式换算（设计文稿附录 D Q85、Q88、Q91）：纯函数，不碰 DOM。
// 皮肤的位置偏移与尺寸都是 CSS 像素，界面层按 1:1 使用（Q91）；舞台里的画面由合成器统一缩放，不经皮肤。
// 输入已经过 parseControls 校验的属性；这里落实套用时才能保证的约束——交互控件不透明度不低于 0.6、
// 可点区域不小于 44×44 CSS px（外观照皮肤，另补一圈透明可点区域，不改排版尺寸）、位置按锚点＋偏移算出后夹回所在容器。
// 输出只含数值与已校验的颜色、由皮肤引擎自己生成的 blob: 地址，不拼接任何来自皮肤文件的原文。
import type { SkinAnchor, SkinControl, SkinPlacement } from './skin'

/** 交互控件可点区域的下限（CSS px，Q73「不小于 44×44 px」）。 */
export const MIN_HIT_PX = 44
/** 交互控件不透明度的下限（Q85）。 */
export const MIN_INTERACTIVE_OPACITY = 0.6

export interface StyleContext {
  /** 带交互的控件（按钮、输入、滑块、开关、可点卡片）：不透明度与可点区域有下限。 */
  readonly interactive: boolean
  /** 皮肤数值 → CSS 像素的倍数。界面层按 1:1（Q91）：内置界面随窗口自适应，外壳的缩放档位另由外壳整体缩放生效。 */
  readonly scale: number
  /** 皮肤图片的 blob: 地址；取不到的图片即不套用该项。 */
  readonly url: (vpath: string) => string | undefined
}

const px = (n: number) => `${Math.round(n * 1000) / 1000}px`
const quad = (q: readonly number[], scale: number) => q.map((n) => px(n * scale)).join(' ')

/** 锚点在容器里的位置（0、0.5、1）。 */
const ANCHOR_FRACTION: Readonly<Record<SkinAnchor, readonly [number, number]>> = {
  'top-left': [0, 0], top: [0.5, 0], 'top-right': [1, 0],
  left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  'bottom-left': [0, 1], bottom: [0.5, 1], 'bottom-right': [1, 1],
}

/** CSS background-position 的写法。 */
const ANCHOR_POSITION: Readonly<Record<SkinAnchor, string>> = {
  'top-left': 'left top', top: 'center top', 'top-right': 'right top',
  left: 'left center', center: 'center center', right: 'right center',
  'bottom-left': 'left bottom', bottom: 'center bottom', 'bottom-right': 'right bottom',
}

/**
 * 交互控件的透明补足区（Q88）：挂在控件的一个伪元素上，以控件中心为准取 max(控件尺寸, 44px)，
 * 控件本身已够大时与控件重合。控件须是定位容器并自成层叠上下文（HIT_HOST）。补足区不画任何东西，点在上面即点在控件上；
 * 它垫在控件自身内容之下（`z-index: -1`），不挡控件里的按钮等子元素（如章节卡片里的「进入本章」）；
 * 向外补出的部分仍随控件处在定位层，盖得住旁边未定位的内容。相邻小控件的补足区重叠时上层优先。
 */
export const HIT_AREA: Readonly<Record<string, string>> = Object.freeze({
  content: '""', position: 'absolute', left: '50%', top: '50%', 'z-index': '-1',
  width: `max(100%, ${MIN_HIT_PX}px)`, height: `max(100%, ${MIN_HIT_PX}px)`, transform: 'translate(-50%, -50%)',
})

/**
 * 补足区的宿主：皮肤引擎以零优先级（`:where()`）套用——`position: relative` 让伪元素以控件为准定位，
 * 内置样式或皮肤位置已把它定位的照旧；`isolation: isolate` 让控件自成层叠上下文，补足区的负层级只落在控件内部。
 */
export const HIT_HOST: Readonly<Record<string, string>> = Object.freeze({ position: 'relative', isolation: 'isolate' })

/**
 * 一个控件除位置之外的样式声明（CSS 属性名 → 值）。不写的属性不出现，保持内置样式；
 * 交互控件不透明度不低于 0.6，可点区域由 HIT_AREA 补足，不在这里撑大控件。
 */
export function controlDeclarations(control: SkinControl, ctx: StyleContext): Record<string, string> {
  const out: Record<string, string> = {}
  const { scale } = ctx
  if (control.width !== undefined) out.width = px(control.width * scale)
  if (control.height !== undefined) out.height = px(control.height * scale)
  if (control.fill) {
    const url = ctx.url(control.fill.image)
    if (url) {
      out['background-image'] = `url("${url}")`
      out['background-size'] = control.fill.fit === 'stretch' ? '100% 100%' : control.fill.fit
      out['background-position'] = ANCHOR_POSITION[control.fill.anchor ?? 'center']
      out['background-repeat'] = 'no-repeat'
    }
  }
  if (control.background !== undefined) {
    out['background-color'] = control.background
    if (!out['background-image']) out['background-image'] = 'none'
  }
  if (control.borderColor !== undefined) out['border-color'] = control.borderColor
  if (control.color !== undefined) out.color = control.color
  if (control.borderWidth !== undefined) {
    out['border-width'] = px(control.borderWidth * scale)
    out['border-style'] = 'solid'
  }
  if (control.radius !== undefined) out['border-radius'] = quad(control.radius, scale)
  if (control.padding !== undefined) out.padding = quad(control.padding, scale)
  if (control.fontSize !== undefined) out['font-size'] = px(control.fontSize * scale)
  if (control.fontWeight !== undefined) out['font-weight'] = String(control.fontWeight)
  if (control.textAlign !== undefined) out['text-align'] = control.textAlign
  if (control.shadow) {
    const s = control.shadow
    out['box-shadow'] = `${px(s.x * scale)} ${px(s.y * scale)} ${px(s.blur * scale)} ${s.color}`
  }
  if (control.opacity !== undefined) out.opacity = String(ctx.interactive ? Math.max(MIN_INTERACTIVE_OPACITY, control.opacity) : control.opacity)
  if (control.layer !== undefined) out['z-index'] = String(control.layer)
  return out
}

export interface Box {
  readonly width: number
  readonly height: number
}

/**
 * 控件在所在容器里的左上角位置（CSS px，相对容器内容区）：锚点＋偏移（逻辑像素乘缩放）算出，再夹回容器内。
 * 控件比容器还大时贴着容器左上角。
 */
export function placeControl(placement: SkinPlacement, container: Box, control: Box, scale: number): { left: number; top: number } {
  const [fx, fy] = ANCHOR_FRACTION[placement.anchor]
  const left = (container.width - control.width) * fx + placement.x * scale
  const top = (container.height - control.height) * fy + placement.y * scale
  const clamp = (v: number, room: number) => Math.min(Math.max(v, 0), Math.max(room, 0))
  return { left: clamp(left, container.width - control.width), top: clamp(top, container.height - control.height) }
}

/** 按横竖屏取位置：只写了一种朝向时另一种保持内置排版。 */
export function placementFor(control: SkinControl, orientation: 'landscape' | 'portrait'): SkinPlacement | undefined {
  return control.position?.[orientation]
}
