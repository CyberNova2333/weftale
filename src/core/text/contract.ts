// Text 大插件契约（设计文稿 §18 Text，附录 D Q36／Q49／Q51，doc-v1.25.1）。
// 三个服务均为 trusted（Q51）；两个实现位为 single、public，Phase 1 空缺、不带内置条目。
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
    { name: 'text:resolve-style', policy: 'public' },
    { name: 'text:compute-measure', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'text:on-advance' },
    { name: 'text:on-history-push' },
  ],
  implSlots: [
    // Phase 2：排版与断行、语言选择规则（§26）；本期只声明、为空缺
    { name: 'text:shaper@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
    { name: 'i18n:resolver@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
  ],
})
