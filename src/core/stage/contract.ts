// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Stage 大插件契约（设计文稿 §18 Stage，附录 D Q56／Q61／Q62／Q97，doc-v1.88.0）。
// 五个服务（含 Q97 的独立场景）与两个机制插槽为 trusted（Q56）；四个实现位为 public（Q62），合成器默认 canvas（Q61）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'stage',
  contract: 'stage@1',
  services: [
    { name: 'stage:bg', policy: 'trusted' },
    { name: 'stage:cast', policy: 'trusted' },
    { name: 'stage:camera', policy: 'trusted' },
    { name: 'stage:compose', policy: 'trusted' },
    // 独立场景（Q97）：战斗界面等在自己的容器里开一个与剧情舞台规则相同的场景
    { name: 'stage:scenes', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'stage:resolve-effect', policy: 'trusted' },
    { name: 'stage:resolve-composition', policy: 'trusted' },
  ],
  notifySlots: [{ name: 'stage:on-transition' }, { name: 'stage:on-cast-change' }],
  implSlots: [
    { name: 'stage:compositor@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'canvas' },
    { name: 'stage:cast-renderer@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    { name: 'stage:bg-renderer@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    { name: 'stage:transition-renderer@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
  ],
})
