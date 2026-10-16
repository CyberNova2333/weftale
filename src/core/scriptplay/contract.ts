// ScriptPlay 大插件契约（设计文稿 §18 ScriptPlay、TBD 9／11，附录 D Q36／Q46，doc-v1.21.0）。
// 服务 policy 文稿未单列，取 closed：改写剧本机制一律经下列 trusted 机制插槽（Mod 必审，§5）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'scriptplay',
  contract: 'scriptplay@1',
  services: [
    { name: 'script:vm', policy: 'closed' },
    { name: 'script:flow', policy: 'closed' },
    { name: 'state:flags', policy: 'closed' },
  ],
  mechanismSlots: [
    { name: 'script:resolve-command', policy: 'trusted' },
    { name: 'script:resolve-condition', policy: 'trusted' },
    { name: 'script:resolve-presentation', policy: 'trusted' },
    { name: 'script:resolve-flow', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'script:on-command' },
    { name: 'script:on-scene-enter' },
    { name: 'script:on-choice' },
    { name: 'script:on-advance' },
  ],
  implSlots: [
    // 指令集按命名空间分派；内置条目 core 不随扩展卸载
    { name: 'script:command-set@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    { name: 'dialog:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'choice:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // Phase 2：本期只声明、为空缺（附录 D Q46）
    { name: 'history:view@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
    { name: 'autoplay:policy@1', policy: 'public', cardinality: 'single', onUnload: 'vacant' },
  ],
  registries: [
    { name: 'script:graphs', policy: 'public', schema: 'ir-1' },
    { name: 'script:chapters', policy: 'public', schema: 'chapter-1' },
  ],
})
