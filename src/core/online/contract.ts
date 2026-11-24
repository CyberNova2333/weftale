// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 大插件契约（设计文稿 §18 Online、§29 Phase 5、TBD 12／13，doc-v1.130.0）。
//
// 遵循 TBD 4 防漂移原则，仅登记已有真实实现的接口：
// - 第 1 批：account:auth、online:resolve-endpoint、account:on-login、net:transport@1；
// - 第 2 批：update:hotfix（写边 closed；只读状态/清单/任务方法 public，检查/应用/取消/重试/重下/核验/同步签名清单 closed）、
//   update:on-progress（通知型）；
// - 其余 liveops:*、social:*、gacha:*、payment:* 随 Phase 5 第 3–4 批逐批登记。
import { defineContract } from '../../shared/contract-decl'

export default defineContract({
  id: 'online',
  contract: 'online@1',
  services: [
    {
      name: 'account:auth',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'session', mode: 'read', policy: 'public', async: true },
        { name: 'realnameStatus', mode: 'read', policy: 'public', async: true },
        { name: 'routes', mode: 'read', policy: 'public', async: true },
        { name: 'activeRoute', mode: 'read', policy: 'public', async: true },
        { name: 'login', mode: 'admin', policy: 'closed', async: true },
        { name: 'logout', mode: 'admin', policy: 'closed', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'issueTransfer', mode: 'admin', policy: 'closed', async: true },
        { name: 'redeemTransfer', mode: 'admin', policy: 'closed', async: true },
        { name: 'submitRealname', mode: 'admin', policy: 'closed', async: true },
        { name: 'selectRoute', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'update:hotfix',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'status', mode: 'read', policy: 'public', async: true },
        { name: 'manifest', mode: 'read', policy: 'public', async: true },
        { name: 'tasks', mode: 'read', policy: 'public', async: true },
        { name: 'check', mode: 'admin', policy: 'closed', async: true },
        { name: 'apply', mode: 'admin', policy: 'closed', async: true },
        { name: 'cancel', mode: 'admin', policy: 'closed', async: true },
        { name: 'retry', mode: 'admin', policy: 'closed', async: true },
        { name: 'redownload', mode: 'admin', policy: 'closed', async: true },
        { name: 'verify', mode: 'admin', policy: 'closed', async: true },
        { name: 'syncSigningList', mode: 'admin', policy: 'closed', async: true },
      ],
    },
  ],
  mechanismSlots: [
    { name: 'online:resolve-endpoint', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'account:on-login' },
    { name: 'update:on-progress' },
  ],
  implSlots: [
    {
      name: 'net:transport@1',
      policy: 'trusted',
      cardinality: 'single',
      onUnload: 'fallback',
      default: 'builtin',
      selectPolicy: 'never',
    },
  ],
})
