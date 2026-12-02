// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 包内相对路径规则（设计文稿 TBD 7：拒绝路径穿越与绝对路径）。

import { PACK_PATH_SEGMENTS } from './pack-source.ts'

/** POSIX 相对路径：无 `..`／`.`、无空段、无反斜杠、无 NUL、不以 / 开头，且深度受限。 */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  let segmentCount = 1
  for (const char of path) {
    if (char === '/' && ++segmentCount > PACK_PATH_SEGMENTS) return false
  }
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/** 虚拟路径（VPath，§19）：`assets/<ns>/<type>/<路径>`，且是安全的包内相对路径。Asset 与 Text 共用这一份。 */
export function isVpath(vpath: unknown): vpath is string {
  return typeof vpath === 'string' && vpath.startsWith('assets/') && vpath.split('/').length >= 4 && isSafeRelativePath(vpath)
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * 各平台都能落盘的产物路径（漏洞审计报告 P3-06，§22.3 R6 两端同契约）：在 isSafeRelativePath 之上取各平台
 * 文件名限制的交集——不含冒号、`<>"|?*` 与控制字符，段名不以点或空格结尾，不是 Windows 设备名（不论扩展名）。
 * 只用于写出；读取已有包的路径规则不变。Tauri 宿主的写出路由按同一规则核对（src-tauri/src/pack_writer.rs）。
 */
export function isPortablePath(path: string): boolean {
  if (!isSafeRelativePath(path) || /[:<>"|?*\u0000-\u001f]/.test(path)) return false
  return path.split('/').every((seg) => !/[ .]$/.test(seg) && !RESERVED_NAME.test(seg.split('.')[0]!))
}

/** 安全关键 UI 的保留命名空间（doc-v1.15.0、SUI1–SUI3）：任何单元不得提供其下文件。 */
export const SECURE_UI_PREFIX = 'assets/sui/'

/** 按不区分大小写比较：大小写不敏感的文件系统上 `assets/SUI/` 与保留目录是同一处。 */
export function isSecureUiPath(path: string): boolean {
  return path.toLowerCase().startsWith(SECURE_UI_PREFIX)
}
