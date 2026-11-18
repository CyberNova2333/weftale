// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// Asset 大插件契约（设计文稿 §19，附录 D Q35／Q45／Q50／Q57，doc-v1.45.0）：一次声明 §19 的全部名字（V3）。
// 六个服务与三个机制插槽为 trusted；解码路径上的两个实现位为 trusted（S2），其余实现位为 public（Q50）。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'asset',
  contract: 'asset@1',
  services: [
    {
      name: 'asset:acquire',
      policy: 'trusted',
      writePolicies: { intercept: 'trusted', 'isolate-provide': 'trusted' },
      invokePolicy: 'public',
      methods: [{ name: '$', mode: 'read', policy: 'public', async: true }],
    },
    { name: 'asset:release', policy: 'trusted', methods: [{ name: '$', mode: 'read', policy: 'public' }] },
    { name: 'asset:exists', policy: 'trusted', methods: [{ name: '$', mode: 'read', policy: 'public', async: true }] },
    { name: 'asset:list', policy: 'trusted', methods: [{ name: '$', mode: 'read', policy: 'public', async: true }] },
    { name: 'asset:fingerprint', policy: 'trusted', methods: [{ name: '$', mode: 'read', policy: 'public', async: true }] },
    { name: 'asset:invalidate', policy: 'trusted', methods: [{ name: '$', mode: 'admin', policy: 'trusted' }] },
  ],
  mechanismSlots: [
    { name: 'asset:resolve-path', policy: 'trusted' },
    { name: 'asset:resolve-source-order', policy: 'trusted' },
    { name: 'asset:resolve-decoding', policy: 'trusted', decodePath: true },
  ],
  notifySlots: [{ name: 'asset:on-invalidate' }],
  implSlots: [
    // ① 解析：Phase 1 只做精确路径匹配（Q35）
    { name: 'asset:resolver@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'exact' },
    // ② 获取：按 scheme 分派；内置 pack 经 kernel:unit-files 读取
    { name: 'asset:fetcher@1', policy: 'public', cardinality: 'multi', onUnload: 'vacant' },
    // ③ 预算：内置 builtin（单文件 256 MiB、解码后单个资源 512 MiB，Q56／Q57）
    { name: 'asset:budget-policy@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // ④ 解码：按格式分派；内置 bytes／text／json／image／font／audio（Q35、Q56、Q57）
    { name: 'asset:decoder@1', policy: 'trusted', cardinality: 'multi', onUnload: 'vacant', decodePath: true },
    // ⑤ 缓存：内置 builtin，引用归零后按最近最少使用保留、空闲总量 512 MiB（Q56／Q57）
    { name: 'asset:cache-policy@1', policy: 'public', cardinality: 'single', onUnload: 'fallback', default: 'builtin' },
    // 旁路：派生资源；内置 hca-pcm／font-subset 随 acgcore 落地（Q56、Q57）
    { name: 'asset:variant-producer@1', policy: 'trusted', cardinality: 'multi', onUnload: 'vacant', decodePath: true },
  ],
})
