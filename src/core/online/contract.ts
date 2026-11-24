// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// Online 大插件契约（设计文稿 §18 Online、§29 Phase 5、TBD 12／13，doc-v1.132.0）。
//
// 遵循 TBD 4 防漂移原则，仅登记已有真实实现的接口：
// - 第 1 批：account:auth、online:resolve-endpoint、account:on-login、net:transport@1；
// - 第 2 批：update:hotfix（写边 closed；只读状态/清单/任务方法 public，检查/应用/取消/重试/重下/核验/同步签名清单 closed）、
//   update:on-progress（通知型）；
// - 第 3 批：liveops:schedule、liveops:mail、social:friends、social:profile（写边 closed；只读方法 public，管理方法 closed）、
//   liveops:on-event 与 social:on-update（通知型）；
// - 第 4 批：gacha:pools、gacha:draw、payment:catalog、payment:orders（写边 closed；只读方法 public，管理方法 closed），
//   gacha:resolve-pool（mechanism，trusted）、gacha:on-result 与 payment:on-order（通知型），
//   gacha:rng@1 与 payment:provider@1（impl，trusted、single、onUnload: fallback、default: builtin、selectPolicy: never）。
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
    {
      name: 'liveops:schedule',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'events', mode: 'read', policy: 'public', async: true },
        { name: 'activeEvents', mode: 'read', policy: 'public', async: true },
        { name: 'announcements', mode: 'read', policy: 'public', async: true },
        { name: 'status', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'markAnnouncementRead', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'liveops:mail',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'unreadCount', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'markRead', mode: 'admin', policy: 'closed', async: true },
        { name: 'claim', mode: 'admin', policy: 'closed', async: true },
        { name: 'claimAll', mode: 'admin', policy: 'closed', async: true },
        { name: 'deleteRead', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'social:friends',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'requests', mode: 'read', policy: 'public', async: true },
        { name: 'blocked', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'search', mode: 'admin', policy: 'closed', async: true },
        { name: 'sendRequest', mode: 'admin', policy: 'closed', async: true },
        { name: 'respondRequest', mode: 'admin', policy: 'closed', async: true },
        { name: 'removeFriend', mode: 'admin', policy: 'closed', async: true },
        { name: 'block', mode: 'admin', policy: 'closed', async: true },
        { name: 'unblock', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'social:profile',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'mine', mode: 'read', policy: 'public', async: true },
        { name: 'get', mode: 'read', policy: 'public', async: true },
        { name: 'supports', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'updateProfile', mode: 'admin', policy: 'closed', async: true },
        { name: 'setSupports', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'gacha:pools',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'get', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'gacha:draw',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'history', mode: 'read', policy: 'public', async: true },
        { name: 'draw', mode: 'admin', policy: 'closed', async: true },
        { name: 'simulate', mode: 'admin', policy: 'closed', async: true },
        { name: 'exchange', mode: 'admin', policy: 'closed', async: true },
        { name: 'refreshHistory', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'payment:catalog',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'products', mode: 'read', policy: 'public', async: true },
        { name: 'balances', mode: 'read', policy: 'public', async: true },
        { name: 'refresh', mode: 'admin', policy: 'closed', async: true },
        { name: 'refreshBalances', mode: 'admin', policy: 'closed', async: true },
      ],
    },
    {
      name: 'payment:orders',
      policy: 'closed',
      invokePolicy: 'public',
      methods: [
        { name: 'list', mode: 'read', policy: 'public', async: true },
        { name: 'get', mode: 'read', policy: 'public', async: true },
        { name: 'status', mode: 'admin', policy: 'closed', async: true },
        { name: 'create', mode: 'admin', policy: 'closed', async: true },
        { name: 'checkout', mode: 'admin', policy: 'closed', async: true },
        { name: 'pollCheckout', mode: 'admin', policy: 'closed', async: true },
        { name: 'verify', mode: 'admin', policy: 'closed', async: true },
        { name: 'cancel', mode: 'admin', policy: 'closed', async: true },
      ],
    },
  ],
  mechanismSlots: [
    { name: 'online:resolve-endpoint', policy: 'trusted' },
    { name: 'gacha:resolve-pool', policy: 'trusted' },
  ],
  notifySlots: [
    { name: 'account:on-login' },
    { name: 'update:on-progress' },
    { name: 'liveops:on-event' },
    { name: 'social:on-update' },
    { name: 'gacha:on-result' },
    { name: 'payment:on-order' },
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
    {
      name: 'gacha:rng@1',
      policy: 'trusted',
      cardinality: 'single',
      onUnload: 'fallback',
      default: 'builtin',
      selectPolicy: 'never',
    },
    {
      name: 'payment:provider@1',
      policy: 'trusted',
      cardinality: 'single',
      onUnload: 'fallback',
      default: 'builtin',
      selectPolicy: 'never',
    },
  ],
})
