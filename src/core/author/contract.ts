// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Author 大插件契约（设计文稿 §18 Author，附录 D Q38／Q49／Q54，doc-v1.38.0）：只进 editor 构建目标的 RPM。
// 三个服务均为 trusted；本期只提供 editor:doc，其余只声明（Q54）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'author',
  contract: 'author@1',
  services: [
    { name: 'editor:doc', policy: 'trusted' },
    { name: 'ops:console', policy: 'trusted' },
    { name: 'telemetry:sink', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'editor:resolve-node', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'editor:on-doc-change' },
  ],
  implSlots: [
    // 本期空缺：编辑器界面与埋点随后续阶段
    { name: 'editor:view@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
    { name: 'telemetry:sink-impl@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
  ],
})
