---
title: 规划中的大插件
description: Online 大插件的登记接口、所属阶段与当前状态。
---

# 规划中的大插件与后续批次接口

随着 Phase 5 第 1–3 批（Online 底座、开放 REST/JSON v1 协议、宿主持有凭据保险库与受限鉴权代理、`account:auth` 账号认证、分发与热更新 `update:hotfix`、远程签名清单同步，以及活动日程／邮件／社交）落地，仓库内全部 16 个大插件均已建立 `contract.ts` 并进入根插件名单（RPM）。**Online** 的已落地契约与第 1–3 批 26 个端点规范见 [Online 大插件](/plugins/online)；本页保留用于汇总 Online 第 4 批尚未进入 `src/core/online/contract.ts` 的后续阶段接口。

## 顶部信息表

| 大插件 | 所属阶段 | 契约版本 | 当前状态 | 源码目录 |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | `online@1` | 实现中（第 1–3 批已验收；第 4 批未实现） | `src/core/online/`（详见 [Online 大插件](/plugins/online)） |

Online 第 1–3 批已在 `src/core/online/contract.ts` 中登记 `account:auth`、`update:hotfix`、`liveops:schedule`、`liveops:mail`、`social:friends`、`social:profile`、`online:resolve-endpoint`、`account:on-login`、`update:on-progress`、`liveops:on-event`、`social:on-update` 与 `net:transport@1`。下表区分已落地的第 1–3 批接口与第 4 批尚未登记的规划接口。

## 共同边界

- 规划中的后续批次接口在进入 `src/core/online/contract.ts` 前不写入 RPM；框架不为尚未实现的批次预留空服务。
- 第三方不能新增大插件。新玩法只能落在 Extra 的 `gameplay:module@1` 实现位下，以小的插件或 Mod 形式提供。
- 规划接口不等于可用接口；在对应批次实现并登记进 `contract.ts` 前，不应在代码或包清单中引用未实现的名称。

## Online（在线与运营）接口批次划分

### 职责

负责账号与登录、分发与热更新、社交、活动与日程、扭蛋、支付、邮件与公告；不负责本地存档与本地进度。

### 对外接口

| 名称 | 类别 | policy | 说明 |
| --- | --- | --- | --- |
| `account:auth` | 服务 | 方法级（`read: public`、`admin: closed`） | 账号、登录、引继与实名（**第 1 批已落地**，见 [Online 大插件](/plugins/online)） |
| `update:hotfix` | 服务 | 方法级（`read: public`、`admin: closed`） | 分发与热更新、远程签名清单同步（**第 2 批已落地**，见 [Online 大插件](/plugins/online)） |
| `online:resolve-endpoint` | 机制插槽 | `trusted` | 逻辑端点解析（**第 1 批已落地**） |
| `account:on-login` | 通知 | — | 登录态变更通知（**第 1 批已落地**） |
| `update:on-progress` | 通知 | — | 热更新下载与安装进度广播（**第 2 批已落地**） |
| `net:transport@1` | 实现位 | `trusted`（`selectPolicy: 'never'`） | 网络传输实现位（**第 1 批已落地**） |
| `liveops:schedule` | 服务 | 方法级（`read: public`、`admin: closed`） | 活动与日程（**第 3 批已落地**，见 [Online 大插件](/plugins/online)） |
| `liveops:mail` | 服务 | 方法级（`read: public`、`admin: closed`） | 系统邮箱与幂等领附件回执（**第 3 批已落地**，不改动单机 Save） |
| `liveops:on-event` | 通知 | — | 活动、邮件与公告事件（**第 3 批已落地**） |
| `social:friends` | 服务 | 方法级（`read: public`、`admin: closed`） | 好友、搜索、好友申请与拉黑（**第 3 批已落地**，见 [Online 大插件](/plugins/online)） |
| `social:profile` | 服务 | 方法级（`read: public`、`admin: closed`） | 个人／他人公开名片与助战编队（**第 3 批已落地**） |
| `social:on-update` | 通知 | — | 好友与名片变更事件（**第 3 批已落地**） |
| `gacha:*` | 服务族 | 尚未确定 | 扭蛋（第 4 批规划，未实现） |
| `payment:*` | 服务族 | 尚未确定 | 支付（第 4 批规划，未实现） |
| `gacha:resolve-pool` | 机制插槽 | `trusted` | 卡池解析（第 4 批规划，未实现） |
| `gacha:rng@1` | 实现位 | 尚未确定 | 扭蛋随机（第 4 批规划，未实现） |
| `payment:provider@1` | 实现位 | 尚未确定 | 支付提供方（第 4 批规划，未实现） |

### 关键语义与边界

- 凭据与敏感能力必须放在宿主侧，网页侧只拿脱敏结果；开放协议示例统一使用保留测试域名 `https://api.example.invalid`，不记录任何私有端点或服务器配置。
- `update:hotfix` 不得更新大插件，也不得更新根插件名单；热更新只能覆盖允许更新的四类可变单元与分发包（已在第 2 批经清单与归档双重硬守卫落地并由自动化测试验证）。
- 账号、扭蛋与支付涉及信任与用户知情权，具体权限、审计与失败回滚规则须在实现前登记。
- 支付提供方的凭据不得进入网页 realm、插件清单或文档。

### 当前实现范围

- **已完成（第 1–3 批）**：`online@1` 底座、开放 REST/JSON v1 协议（26 个端点）、27 项集中错误码、宿主持有凭据保险库与受限鉴权代理（Tauri Rust `online-vault.json` + `ureq` + 流式下载暂存发布 + `host.online.authed` 前缀白名单代理与网页独立信任源 IndexedDB）、`account:auth`、`account:on-login`、`online:resolve-endpoint`、`net:transport@1`、`update:hotfix`、`update:on-progress`、远程签名清单同步、下载浮层与吸底总进度栏、`liveops:schedule`、`liveops:mail`、`liveops:on-event`、`social:friends`、`social:profile`、`social:on-update`、顶栏「在线中心」三页签弹窗与路线胶囊，以及独立设置「下载线路」「账号」分组。
- **未实现（第 4 批）**：扭蛋与支付（`gacha:*`、`payment:*`）。

## 相关链接

- [插槽与实现位](/concepts/slots)：实现位、multi 与 single 的登记规则。
- [policy 与写边](/concepts/policy-and-writes)：规划插件落地时必须遵守的写边约束。
- [装载管线与 guard](/architecture/loader-guard)：新大插件为何不能由第三方加入根插件名单。
- [Phase 3 玩法与内容](/phases/phase-3)：Explore、Growth、Collection、Extra 的阶段边界。
- [Phase 4–6 平台、在线与创作](/phases/phase-4-6)：Online 所属阶段。
- [大插件总表](/plugins/)：已完成与规划中大插件的完整列表。
