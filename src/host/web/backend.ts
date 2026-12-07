// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页宿主后端（设计文稿 §22：网页版是基线；R4：宿主差异只在 src/host/）。
// 能力只为隔离翻译器声明（附录 D Q52），不向任何单元交出能力对象：隔离单元的能力只作授权记录，由框架代为读取。
import type { HostBackend } from '../../shared/host-types'
import { canWriteOpfsPacks, createOpfsPack } from './pack-writer'
import { HOST_CAPABILITIES } from '../shared/capabilities'
import { browserFonts, browserLanguage } from '../shared/browser'

export function createWebHost(): HostBackend {
  const importCode = async (code: Uint8Array, beforeImport?: () => void): Promise<Record<string, unknown>> => {
    // 先准备独立字节，最后一个同步检查和 import 派发之间不再等待。
    const url = URL.createObjectURL(new Blob([code.slice()], { type: 'text/javascript' }))
    try {
      beforeImport?.()
      return (await import(/* @vite-ignore */ url)) as Record<string, unknown>
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  return {
    name: 'builtin',
    tier: 'web',
    language: browserLanguage,
    fonts: browserFonts(),
    capabilities: () => HOST_CAPABILITIES,
    ...(canWriteOpfsPacks() ? { createPack: () => createOpfsPack() } : {}),
    createCap(name) {
      throw new Error(`网页宿主不向单元交出能力对象：${name}`)
    },
    // §8.9 代价 2：包内 ESM 经 blob: 动态 import()。
    importModule: code => importCode(code),
    importModuleGuarded: (code, _label, beforeImport) => importCode(code, beforeImport),
  }
}
