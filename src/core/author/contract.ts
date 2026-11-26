// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Author 大插件契约（设计文稿 §18 Author，附录 D Q38／Q49／Q54，doc-v1.38.0）：只进 editor 构建目标的 RPM。
// 草稿查询公开，修改与正式输出只供内置编辑器调用。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'author',
  contract: 'author@1',
  services: [
    {
      name: 'editor:doc', policy: 'closed', invokePolicy: 'closed',
      methods: [
        { name: 'inspectBlockPalette', mode: 'read', policy: 'public' },
        { name: 'snapshot', mode: 'read', policy: 'public' },
        { name: 'validate', mode: 'read', policy: 'public' },
        { name: 'saveDraft', mode: 'read', policy: 'public' },
        { name: 'checkIrCompatibility', mode: 'read', policy: 'public' },
        { name: 'load', mode: 'write', policy: 'closed' },
        { name: 'setEntry', mode: 'write', policy: 'closed' },
        { name: 'putNode', mode: 'write', policy: 'closed' },
        { name: 'removeNode', mode: 'write', policy: 'closed' },
        { name: 'addEdge', mode: 'write', policy: 'closed' },
        { name: 'removeEdge', mode: 'write', policy: 'closed' },
        { name: 'exportFormal', mode: 'write', policy: 'closed' },
        { name: 'exportDatapack', mode: 'write', policy: 'closed' },
      ],
    },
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
