---
title: 规划中的大插件
description: Online 大插件的登记接口、所属阶段与当前状态。
---

# 规划中的大插件与后续批次接口

随着 Phase 5 全部四批（底座与开放 REST/JSON v1 协议、账号认证、分发热更新 `update:hotfix`、活动日程／邮件／社交，以及扭蛋与支付 `gacha:*`、`payment:*`）全部落地并完成双端验收，仓库内全部 16 个大插件均已建立 `contract.ts` 并进入根插件名单（RPM），**Online** 与 Phase 6 **Author** 均已收口为「已完成」。完整 Online 契约与 36 个端点规范见 [Online 大插件](/plugins/online)，Phase 6 创作与后台工坊见 [Author 大插件](/plugins/author)；本页作为 Online 四批交付归档索引保留，当前再无未落地的规划中大插件或 Online 批次接口。

## 顶部信息表

| 大插件 | 所属阶段 | 契约版本 | 当前状态 | 源码目录 |
| --- | :---: | :---: | :---: | --- |
| **Online** | Phase 5 | `online@1` | 已完成（全部第 1–4 批已验收，无待实现批次） | `src/core/online/`（详见 [Online 大插件](/plugins/online)） |

Online 第 1–4 批已在 `src/core/online/contract.ts` 中登记 `account:auth`、`update:hotfix`、`liveops:schedule`、`liveops:mail`、`social:friends`、`social:profile`、`gacha:pools`、`gacha:draw`、`payment:catalog`、`payment:orders`、`online:resolve-endpoint`、`gacha:resolve-pool`、`account:on-login`、`update:on-progress`、`liveops:on-event`、`social:on-update`、`gacha:on-result`、`payment:on-order`、`net:transport@1`、`gacha:rng@1` 与 `payment:provider@1`。下表留存四批接口落地对照。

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
| `gacha:pools`、`gacha:draw` | 服务 | 方法级（`read: public`、`admin: closed`） | 扭蛋卡池公示、服务端抽卡、天井兑换与离线模拟抽卡（**第 4 批已落地**，不改动单机 Save） |
| `payment:catalog`、`payment:orders` | 服务 | 方法级（`read: public`、`admin: closed`） | 商城商品／余额与隔离支付下单、回环／独立源 HMAC-SHA256 回调核验（**第 4 批已落地**） |
| `gacha:resolve-pool` | 机制插槽 | `trusted` | 卡池展示与概率摘要改写（**第 4 批已落地**，经 `sanitizeGachaPool` 清洗并锁死计数） |
| `gacha:on-result`、`payment:on-order` | 通知 | — | 抽卡／天井结果与脱敏订单状态变更通知（**第 4 批已落地**） |
| `gacha:rng@1` | 实现位 | `trusted`（`selectPolicy: 'never'`） | 本地模拟抽卡随机器实现位（**第 4 批已落地**） |
| `payment:provider@1` | 实现位 | `trusted`（`selectPolicy: 'never'`） | 支付提供方实现位（**第 4 批已落地**，缺方法绝不静默回落内置保险库） |

### 关键语义与边界

- 凭据与敏感能力必须放在宿主侧，网页侧只拿脱敏结果；开放协议示例统一使用保留测试域名 `https://api.example.invalid`，不记录任何私有端点或服务器配置。
- `update:hotfix` 不得更新大插件，也不得更新根插件名单；热更新只能覆盖允许更新的四类可变单元与分发包（已在第 2 批经清单与归档双重硬守卫落地并由自动化测试验证）。
- 账号、扭蛋与支付涉及信任与用户知情权，全部权限分级、回滚与零本地存档修改边界均已写入 `contract.ts` 与测试。
- 支付提供方的凭据与一次性回调秘钥仅留在 Rust 宿主或独立信任源内存与安全通道内，绝不进入外壳网页 realm、插件清单或文档。

### 当前实现范围

- **已完成（全部四批）**：`online@1` 底座、开放 REST/JSON v1 协议（36 个端点）、32 项集中错误码、宿主持有凭据保险库、受限鉴权代理与 17 条 `Callers::TrustFrame` 限定 `host.online.*` Rust 路由（含 `host.online.payment.*` 回环 HMAC-SHA256 回调验证及网页 `trust-origin-redirect` WebCrypto 验证）、`account:auth`、`account:on-login`、`online:resolve-endpoint`、`net:transport@1`、`update:hotfix`、`update:on-progress`、远程签名清单同步、下载浮层与吸底总进度栏、`liveops:*`、`social:*`、`gacha:*`、`payment:*`、`gacha:resolve-pool`、`gacha:on-result`、`payment:on-order`、`gacha:rng@1`、`payment:provider@1`、顶栏在线中心／「扭蛋」／「商城」弹窗与路线胶囊，以及独立设置「下载线路」「账号」分组。
- **尚未覆盖**：无（Phase 5 全部四批与 Phase 6 `Author` 均已收口；创作工坊详见 [Author 大插件](/plugins/author)）。

## 相关链接

- [插槽与实现位](/concepts/slots)：实现位、multi 与 single 的登记规则。
- [policy 与写边](/concepts/policy-and-writes)：规划插件落地时必须遵守的写边约束。
- [装载管线与 guard](/architecture/loader-guard)：新大插件为何不能由第三方加入根插件名单。
- [Phase 3 玩法与内容](/phases/phase-3)：Explore、Growth、Collection、Extra 的阶段边界。
- [Phase 4–6 平台、在线与创作](/phases/phase-4-6)：Online 所属阶段。
- [大插件总表](/plugins/)：已完成与规划中大插件的完整列表。
