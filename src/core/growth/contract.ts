// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Growth 大插件契约（设计文稿 §18 Growth、§27 Phase 3，附录 D Q113、Q117）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'growth',
  contract: 'growth@1',
  services: [
    { name: 'growth:stats', policy: 'trusted' },
    { name: 'growth:items', policy: 'trusted' },
    { name: 'growth:equipments', policy: 'trusted' },
    { name: 'growth:skill-ups', policy: 'trusted' },
    { name: 'growth:save', policy: 'closed' },
  ],
  mechanismSlots: [
    { name: 'growth:resolve-cost', policy: 'trusted' },
    { name: 'growth:resolve-cap', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'growth:on-enhance' },
    { name: 'growth:on-awaken' },
  ],
  implSlots: [
    { name: 'growth:formula@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'table' },
  ],
  registries: [
    { name: 'growth:profiles', policy: 'public' },
    { name: 'growth:tables', policy: 'public' },
    { name: 'growth:items', policy: 'public' },
    { name: 'growth:awakenings', policy: 'public' },
    { name: 'growth:equipments', policy: 'public' },
    { name: 'growth:skill-ups', policy: 'public' },
  ],
})
