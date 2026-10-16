// Tauri 宿主后端（设计文稿 §22：Tauri 只补差异；TBD 10 维度二）。
// Phase 0 不提供真实能力（与网页宿主相同，caps:* 的接口形状待消费方出现时再定）。
import type { HostBackend, HostTier } from '../../shared/host-types'
import { invoke } from './ipc'
import { createTauriPack } from './pack-writer'

export function createTauriHost(tier: HostTier): HostBackend {
  return {
    name: 'builtin',
    tier,
    capabilities: () => [],
    createPack: createTauriPack,
    createCap(name) {
      throw new Error(`Tauri 宿主不提供能力：${name}`)
    },
    async importModule(code) {
      // §8.9 代价 2：包内 ESM 交宿主暂存后从 mrmod 自定义协议源 import()
      const url = await invoke<string>('host.module.stage', code)
      return (await import(/* @vite-ignore */ url)) as Record<string, unknown>
    },
  }
}
