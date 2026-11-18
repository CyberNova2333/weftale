// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Audio 大插件契约（设计文稿 §18 Audio，附录 D Q56／Q59／Q60，doc-v1.48.0）。
// 两个服务与机制插槽为 trusted（Q56）；两个实现位为 single、public（Q60），内置 webaudio／builtin。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'audio',
  contract: 'audio@1',
  services: [
    { name: 'audio:mixer', policy: 'trusted' },
    { name: 'audio:channel', policy: 'trusted' },
  ],
  mechanismSlots: [{ name: 'audio:resolve-mix', policy: 'trusted' }],
  notifySlots: [{ name: 'audio:on-voice' }, { name: 'audio:on-track-end' }],
  implSlots: [
    { name: 'audio:output@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'webaudio' },
    { name: 'audio:bus@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
})
