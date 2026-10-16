// Stage 大插件契约（设计文稿 §18 Stage，附录 D Q56／Q61／Q62，doc-v1.53.0）。
// 四个服务与两个机制插槽为 trusted（Q56）；四个实现位为 public（Q62），合成器默认 canvas（Q61）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'stage',
  contract: 'stage@1',
  services: [
    { name: 'stage:bg', policy: 'trusted' },
    { name: 'stage:cast', policy: 'trusted' },
    { name: 'stage:camera', policy: 'trusted' },
    { name: 'stage:compose', policy: 'trusted' },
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
