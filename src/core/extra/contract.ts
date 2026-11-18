// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Extra 大插件契约（设计文稿 §18 Extra、§27 Phase 3，附录 D Q110，doc-v1.104.0）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'extra',
  contract: 'extra@1',
  services: [
    { name: 'extra:modules', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'extra:resolve-module', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'extra:on-module-enter' },
    { name: 'extra:on-module-exit' },
  ],
  implSlots: [
    { name: 'gameplay:module@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
  ],
})
