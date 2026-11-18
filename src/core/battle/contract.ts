// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Battle 大插件契约（设计文稿 §18 Battle，附录 D Q71／Q72／Q95／Q96，doc-v1.86.0）。
// 机制插槽按 §18 为 trusted（Q95 确认：改写行动顺序、目标选择或结算公式的 Mod 须签名或经用户裁定）。
// AI 与伤害实现位均有内置默认条目、卸载回落（Q96／Q119）。
// registry：encounters／sequences 是通用入口（{ policy?, data }，data 由所用规则校验）；units／rulesets／formations 属内置战斗包（Q96、Q111）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'battle',
  contract: 'battle@1',
  services: [
    { name: 'battle:host', policy: 'trusted' },
    { name: 'battle:state', policy: 'trusted' },
    { name: 'battle:rewards', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'battle:resolve-formula', policy: 'trusted' },
    { name: 'battle:resolve-turn-order', policy: 'trusted' },
    { name: 'battle:resolve-targeting', policy: 'trusted' },
    { name: 'battle:resolve-reward', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'battle:on-turn' },
    { name: 'battle:on-action' },
    { name: 'battle:on-settle' },
  ],
  implSlots: [
    { name: 'battle:disc-policy@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'battle:ai@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'battle:damage-pipeline@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
  registries: [
    { name: 'battle:encounters', policy: 'public' },
    { name: 'battle:sequences', policy: 'public' },
    { name: 'battle:units', policy: 'public' },
    { name: 'battle:rulesets', policy: 'public' },
    { name: 'battle:formations', policy: 'public' },
    { name: 'battle:rewards', policy: 'public' },
    { name: 'battle:growth-links', policy: 'public' },
  ],
})
