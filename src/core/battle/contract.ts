// Battle 大插件契约（设计文稿 §18 Battle，附录 D Q71／Q72，doc-v1.61.0）。
// 机制插槽按 §18 为 trusted（Q95 确认：改写行动顺序、目标选择或结算公式的 Mod 须签名或经用户裁定）；battle:ai@1 与 battle:damage-pipeline@1 为 public／single／vacant，本期没有默认条目（Q72）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'battle',
  contract: 'battle@1',
  services: [
    { name: 'battle:host', policy: 'trusted' },
    { name: 'battle:state', policy: 'trusted' },
  ],
  mechanismSlots: [
    { name: 'battle:resolve-formula', policy: 'trusted' },
    { name: 'battle:resolve-turn-order', policy: 'trusted' },
    { name: 'battle:resolve-targeting', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'battle:on-turn' },
    { name: 'battle:on-action' },
    { name: 'battle:on-settle' },
  ],
  implSlots: [
    { name: 'battle:disc-policy@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'battle:ai@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
    { name: 'battle:damage-pipeline@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
  ],
})
