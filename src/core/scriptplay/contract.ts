// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// ScriptPlay 大插件契约（设计文稿 §18 ScriptPlay、TBD 9／11，附录 D Q36／Q46／Q50，doc-v1.24.0）。
// 三个服务均为 trusted（Q50）：intercept 或 isolate 内 provide 须经 §5 提权与审计，与下列机制插槽同一强度。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'scriptplay',
  contract: 'scriptplay@1',
  services: [
    {
      name: 'script:vm',
      policy: 'trusted',
      invokePolicy: 'public',
      methods: [
        { name: 'snapshot', mode: 'read', policy: 'public' },
        { name: 'notices', mode: 'read', policy: 'public' },
        { name: 'start', mode: 'write', policy: 'trusted' },
        { name: 'play', mode: 'write', policy: 'trusted', async: true },
        { name: 'stop', mode: 'write', policy: 'trusted', async: true },
        { name: 'restore', mode: 'admin', policy: 'closed' },
      ],
    },
    {
      name: 'script:flow',
      policy: 'trusted',
      invokePolicy: 'public',
      methods: [
        { name: 'chapters', mode: 'read', policy: 'public' },
        { name: 'hidden', mode: 'read', policy: 'public' },
        { name: 'play', mode: 'write', policy: 'trusted', async: true },
        { name: 'resume', mode: 'write', policy: 'trusted', async: true },
      ],
    },
    {
      name: 'state:flags',
      policy: 'trusted',
      invokePolicy: 'public',
      methods: [
        { name: 'get', mode: 'read', policy: 'public' },
        { name: 'has', mode: 'read', policy: 'public' },
        { name: 'snapshot', mode: 'read', policy: 'public' },
        { name: 'subscribe', mode: 'read', policy: 'public' },
        { name: 'apply', mode: 'write', policy: 'trusted' },
        { name: 'restore', mode: 'admin', policy: 'closed' },
      ],
    },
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
    // 一次播放的结果（主动停播除外），只广播事实（附录 D Q89）
    { name: 'script:on-flow-end' },
  ],
  implSlots: [
    // 指令集按命名空间分派；内置条目 core 不随扩展卸载
    { name: 'script:command-set@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    // Phase 2：演出执行者按完整指令名分派（Q55／Q56）
    { name: 'script:presentation@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    { name: 'dialog:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    { name: 'choice:renderer@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // 内置 builtin：{ render(container, { close }) → 撤销 }（Q55／Q65）
    { name: 'history:view@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // 内置 builtin：{ get, set, subscribe }（Q56／Q65）
    { name: 'autoplay:policy@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
  ],
  registries: [
    { name: 'script:graphs', policy: 'public', schema: 'ir-1' },
    { name: 'script:chapters', policy: 'public', schema: 'chapter-1' },
  ],
})
