// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Text 大插件契约（设计文稿 §18 Text，附录 D Q36／Q49／Q51／Q56／Q67，doc-v1.56.0）。
// 三个服务均为 trusted（Q51）；text:shaper@1 内置 builtin（Q56），i18n:resolver@1 仍空缺；registry text:fonts 为 public（Q67）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'text',
  contract: 'text@1',
  services: [
    { name: 'text:view', policy: 'trusted' },
    { name: 'text:style', policy: 'trusted' },
    { name: 'i18n:runtime', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'text:resolve-style', policy: 'public', phasePolicies: { before: 'public', after: 'public', replace: 'trusted' } },
    { name: 'text:compute-measure', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'text:on-advance' },
    { name: 'text:on-history-push' },
  ],
  implSlots: [
    // 排版与逐字显示：内置 builtin（Q56、Q67）
    { name: 'text:shaper@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // 语言选择规则：本期仍空缺
    { name: 'i18n:resolver@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
  ],
  registries: [
    // 台词字体：条目 { asset, languages? }，按当前语言取第一个匹配的（Q67）
    { name: 'text:fonts', policy: 'public' },
  ],
})
