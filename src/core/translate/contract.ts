// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Translate 大插件契约（设计文稿 §10、§18 Translate，附录 D Q34／Q48／Q52，doc-v1.36.1）。
// 四个服务均为 trusted（保护服务的改写，不限制普通调用）；translate:rules 同时是 registry，新条目缺省 public。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'translate',
  contract: 'translate@1',
  services: [
    { name: 'translate:detect', policy: 'trusted' },
    { name: 'translate:archive', policy: 'trusted' },
    { name: 'translate:run', policy: 'trusted' },
    { name: 'translate:rules', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'translate:resolve-rule', policy: 'trusted' },
    { name: 'translate:resolve-pipeline', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'translate:on-progress' },
    { name: 'translate:on-failed' },
  ],
  implSlots: [
    // 强制隔离运行：登记只能由装载器以代理条目的形式完成（Q48／Q52）
    { name: 'translate:codec@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant', isolatedOnly: true, exclusiveUnit: true, selectPolicy: 'never' },
    { name: 'translate:emitter@1', policy: 'trusted', cardinality: 'single', onUnload: 'fallback', default: 'directory', selectPolicy: 'never' },
  ],
  registries: [
    { name: 'translate:rules', policy: 'public', schema: 'rule-1' },
  ],
})
