// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 两端宿主共用的浏览器取用（设计文稿附录 D Q83，R4：平台差异只在 src/host/ 吸收）：界面语言与字体安装。
import type { HostFonts } from '../../shared/host-types'

export function browserLanguage(): string {
  const tag = typeof navigator === 'undefined' ? undefined : navigator.language
  return typeof tag === 'string' && tag ? tag : 'und'
}

export function browserFonts(): HostFonts | undefined {
  if (typeof document === 'undefined' || !document.fonts) return undefined
  return {
    add: (face) => void document.fonts.add(face as FontFace),
    delete: (face) => void document.fonts.delete(face as FontFace),
  }
}
