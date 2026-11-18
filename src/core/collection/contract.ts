// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Collection 大插件契约（设计文稿 §18 Collection、§27 Phase 3，附录 D Q114）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'collection',
  contract: 'collection@1',
  services: [
    { name: 'archive:gallery', policy: 'trusted' },
    { name: 'quest:registry', policy: 'trusted' },
    { name: 'vendor:shop', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'quest:resolve-completion', policy: 'trusted' },
    { name: 'vendor:resolve-price', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'quest:on-complete' },
    { name: 'vendor:on-purchase' },
  ],
  implSlots: [
    { name: 'gallery:layout@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'quest:tracker@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
  registries: [
    { name: 'archive:entries', policy: 'public' },
    { name: 'quest:definitions', policy: 'public' },
    { name: 'vendor:items', policy: 'public' },
  ],
})
