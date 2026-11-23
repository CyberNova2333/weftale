// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 大插件契约（设计文稿 §18 Online、§29 Phase 5、TBD 12／13，doc-v1.129.0）。
//
// 遵循 TBD 4 防漂移原则，第 1 批只登记已有真实实现的接口：
// - 服务：account:auth（写边 closed；只读摘要方法 public；登录／刷新／登出／引继／实名／切换线路为 closed 管理方法）
// - 机制插槽：online:resolve-endpoint（trusted）
// - 通知型：account:on-login
// - 实现位：net:transport@1（trusted、single、onUnload: fallback、default: builtin、selectPolicy: never）
// 其余 update:hotfix、liveops:*、social:*、gacha:*、payment:* 随 Phase 5 第 2–4 批逐批登记。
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
  ],
  mechanismSlots: [
    { name: 'online:resolve-endpoint', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'account:on-login' },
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
