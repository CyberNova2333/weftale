// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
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
