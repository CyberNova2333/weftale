// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Kernel 大插件契约（设计文稿 §18 Kernel；§15.6 G2：无机制插槽，服务 policy 全 closed）。
// 只登记已有真实实现的名字（TBD 4 防漂移）；构建插件据此生成 RPM。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'kernel',
  contract: 'kernel@1',
  services: [
    { name: 'kernel:loader', policy: 'closed' },
    { name: 'caps:*', policy: 'closed' },
    { name: 'guard:report', policy: 'closed' },
    // 只读：已装载数据包与资源包的文件读取（附录 D Q44）
    { name: 'kernel:unit-files', policy: 'closed' },
  ],
  mechanismSlots: [],
  notifySlots: [
    { name: 'kernel:on-unit-loaded' },
    { name: 'kernel:on-unit-rejected' },
    { name: 'kernel:on-unit-unloaded' },
  ],
  implSlots: [
    // 三种包形态（目录树、ZIP、内嵌）为内置条目，第三方可按新形态名新增；实现名即形态名
    { name: 'kernel:pack-reader@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
  ],
})
