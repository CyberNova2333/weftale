// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Tauri 宿主后端（设计文稿 §22：Tauri 只补差异；TBD 10 维度二）。
// 能力声明与网页宿主相同（附录 D Q52），同样不向任何单元交出能力对象。
import type { HostBackend, HostTier } from '../../shared/host-types'
import { invoke } from './ipc'
import { createTauriPack, storeTauriPackZip } from './pack-writer'
import { HOST_CAPABILITIES } from '../shared/capabilities'
import { browserFonts, browserLanguage } from '../shared/browser'

export function createTauriHost(tier: HostTier): HostBackend {
  const importCode = async (code: Uint8Array, beforeImport?: () => void): Promise<Record<string, unknown>> => {
    // 原生暂存本身会等待；必须在返回后才做最后的同步准入检查。
    const url = await invoke<string>('host.module.stage', code)
    try {
      beforeImport?.()
    } catch (error) {
      // 原生暂存已产生一次性 URL；拒绝导入时等待受信路由回收，再结束本次调用。
      try { await invoke<boolean>('host.module.discard', { url }) }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], '受管模块拒绝后清理失败。') }
      throw error
    }
    return (await import(/* @vite-ignore */ url)) as Record<string, unknown>
  }
  return {
    name: 'builtin',
    tier,
    language: browserLanguage,
    fonts: browserFonts(),
    capabilities: () => HOST_CAPABILITIES,
    createPack: createTauriPack,
    storePackZip: storeTauriPackZip,
    createCap(name) {
      throw new Error(`Tauri 宿主不向单元交出能力对象：${name}`)
    },
    // §8.9 代价 2：包内 ESM 从 advmod 自定义协议源 import()。
    importModule: code => importCode(code),
    importModuleGuarded: (code, _label, beforeImport) => importCode(code, beforeImport),
  }
}
