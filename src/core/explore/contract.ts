// Explore 大插件契约（设计文稿 §18 Explore、§27 Phase 3，附录 D Q112）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'explore',
  contract: 'explore@1',
  services: [
    { name: 'map:logic', policy: 'trusted' },
    { name: 'explore:items', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'explore:resolve-hotspot', policy: 'trusted' },
    { name: 'explore:resolve-trigger', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'explore:on-hotspot-enter' },
    { name: 'explore:on-item-use' },
  ],
  implSlots: [
    { name: 'explore:pathfinder@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
  registries: [
    { name: 'explore:maps', policy: 'public' },
    { name: 'explore:presentations', policy: 'public' },
    { name: 'explore:items', policy: 'public' },
  ],
})
