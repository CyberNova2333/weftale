// 网页宿主后端（设计文稿 §22：网页版是基线；R4：宿主差异只在 src/host/）。
// Phase 0 不提供真实能力：caps:* 的接口形状待其消费方（Phase 1 翻译层）出现时再定，不预先猜测。
import type { HostBackend } from '../../shared/host-types'
import { createOpfsPack } from './pack-writer'

export function createWebHost(): HostBackend {
  return {
    name: 'builtin',
    tier: 'web',
    capabilities: () => [],
    createPack: () => createOpfsPack(),
    createCap(name) {
      throw new Error(`网页宿主不提供能力：${name}`)
    },
    async importModule(code) {
      // §8.9 代价 2：包内 ESM 经 blob: 动态 import()
      const url = URL.createObjectURL(new Blob([code.slice()], { type: 'text/javascript' }))
      try {
        return (await import(/* @vite-ignore */ url)) as Record<string, unknown>
      } finally {
        URL.revokeObjectURL(url)
      }
    },
  }
}
