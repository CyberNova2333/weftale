---
title: Online（在线与运营）
description: Online 大插件（online@1）的职责边界、宿主持有凭据保险库、受限鉴权代理与支付通道、开放 REST/JSON v1 协议（36 端点 / 32 错误码）、全四批服务与界面参考。
---

# Online（在线与运营）

## 顶部信息表

| 项目 | 内容 |
| :--- | :--- |
| **大插件** | `Online` |
| **契约版本** | `online@1` |
| **所属阶段** | Phase 5（全部四批均已落地：第 1 批底座／开放协议 v1／凭据保险库／账号认证、第 2 批分发热更新／远程签名清单同步、第 3 批活动日程／邮箱／社交与受限鉴权代理，以及第 4 批扭蛋与宿主持有凭据支付通道） |
| **当前状态** | 已完成（全四批服务、机制插槽、通知与实现位已通过网页与 Linux／Windows 11／Android 14／macOS 15.8.3 原生宿主共享契约） |
| **源码目录** | `src/core/online/`、`src/shared/online-*.ts`、`src/shared/hotfix-guard.ts`、`src-tauri/src/online_vault.rs`、`src/trust/online-vault.ts`、`src/shell/{online-hub-modal,gacha-modal,payment-modal}.ts` |

## 职责与边界

- **职责**：
  - 提供在线开放 REST/JSON v1 协议客户端（36 个标准端点）与 32 项集中错误码、下载线路与自定义网络传输层切换（`net:transport@1`）、端点解析机制插槽（`online:resolve-endpoint`）。
  - 提供宿主持有凭据的账号登录、会话恢复、令牌刷新、退出、一次性引继码签发与核销、实名状态查询与提交（`account:auth`）及登录态变更通知（`account:on-login`）。
  - 提供四类可变单元与分发包的热更新检查、并发流式下载、哈希校验、远程签名清单同步（`update:hotfix`）与实时进度通知（`update:on-progress`）。
  - 提供公开活动日程／公告与受限鉴权代理驱动的邮箱领附件、好友／名片助战（`liveops:schedule`、`liveops:mail`、`social:friends`、`social:profile`）及状态通知（`liveops:on-event`、`social:on-update`）。
  - 提供扭蛋卡池公示、卡池改写插槽、服务端抽卡／天井兑换／离线模拟抽卡（`gacha:pools`、`gacha:draw`、`gacha:resolve-pool`、`gacha:on-result`、`gacha:rng@1`）与宿主持有凭据支付通道、本地回环／独立信任源 HMAC-SHA256 回调核验（`payment:catalog`、`payment:orders`、`payment:on-order`、`payment:provider@1`）。
- **不做什么**：
  - 不负责单机存档读写与孤儿清理（由 [Save](/plugins/save) 负责）；邮箱领附件、服务端抽卡、天井兑换与支付发奖仅返回服务端确认回执或更新在线货币余额，**绝不直接改写**任何单机存档槽位。
  - 不把访问令牌、刷新令牌、引继密码、实名证件号或支付回调密钥／提供方令牌写入外壳同源 `localStorage`／`sessionStorage`／IndexedDB，也不向外壳或扩展暴露敏感凭据原文。
  - 热更新**绝不能**修改、替换或覆盖任何大插件、根插件名单（RPM）、随构建打包的内置包或安全关键信任界面；清单与归档双重硬守卫会在装载前直接拒绝。
  - 在线能力不可用、未配置线路或缺少独立凭据源时，单机流程、内置章节与本机包照常运行。未配置在线线路时，启动不会发起在线请求；扭蛋模拟始终使用离线本地随机。

## 对外接口（`online@1` 全部四批）

| 名称 | 类别 | policy | 说明 |
| :--- | :--- | :--- | :--- |
| `account:auth` | 服务 | 写边 `closed`；调用策略 `public`（见方法表） | 账号登录、脱敏会话摘要、刷新、退出、引继、实名认证与线路查询 |
| `update:hotfix` | 服务 | 写边 `closed`；调用策略 `public`（见方法表） | 热更新检查、并发流式下载与装载、取消／重试／两击重下／未验包核验与远程签名清单同步 |
| `liveops:schedule` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 公开活动日程时间窗筛选、置顶公告排序与本地公告已读状态维护 |
| `liveops:mail` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 邮件分页列表、未读统计、已读标记、幂等领附件（同飞去重）与清理已读 |
| `social:friends` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 好友列表、用户搜索、好友申请收发与回应、移除好友与拉黑／解黑 |
| `social:profile` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 本人及他人公开名片摘要与助战编队查询与更新 |
| `gacha:pools` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 扭蛋卡池目录、概率公示、保底／天井信息读取与公开列表刷新 |
| `gacha:draw` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 服务端抽卡、天井兑换、离线模拟抽卡（经 `gacha:rng@1`，不触网）与抽卡记录查询 |
| `payment:catalog` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 商城在售商品目录读取与在线货币余额查询（经支付专属隔离通道） |
| `payment:orders` | 服务 | 写边 `closed`；调用策略 `public`（读 `public`、管理 `closed`） | 支付订单创建、隔离回调监听／核验（Rust 回环或独立源 HMAC-SHA256）、状态查询与取消 |
| `online:resolve-endpoint` | 机制插槽 | `trusted`（`before`／`after`／`replace` 均为 `trusted`） | 将逻辑端点标识解析为受控 URL、路径与附加请求头 |
| `gacha:resolve-pool` | 机制插槽 | `trusted`（`before`／`after`／`replace` 均为 `trusted`） | 改写卡池展示标题、简介、`bannerUrl`、单十连消耗或概率（经 `sanitizeGachaPool` 清洗，禁改 `poolId`/`pityCount`/`sparkPt`） |
| `account:on-login` | 通知 | — | 登录、刷新、退出、引继核销或实名更新导致会话摘要变化时广播 `{ event, session, at }` |
| `update:on-progress` | 通知 | — | 热更新检查、槽位下载速率／字节进度、哈希校验、安全边界拒绝与安装状态变化时广播 `{ status, at }` |
| `liveops:on-event` | 通知 | — | 活动日程刷新、公告标已读、邮箱状态变化或领附件回执产生时广播 `{ kind, at, ... }` |
| `social:on-update` | 通知 | — | 好友列表、申请队列、黑名单或名片／助战编队变化时广播 `{ kind, at, ... }` |
| `gacha:on-result` | 通知 | — | 卡池刷新、服务端抽卡、离线模拟、天井兑换与历史刷新时广播 `{ kind, at, ... }` |
| `payment:on-order` | 通知 | — | 商品目录、在线余额、下单、回调结算、核验或撤单产生脱敏订单变更时广播 `{ kind, at, ... }` |
| `net:transport@1` | 实现位 | `trusted`（`single`，`onUnload: 'fallback'`，`default: 'builtin'`，`selectPolicy: 'never'`） | 网络传输实现位；注册后不自动抢占 `builtin`，仅允许玩家在独立设置「下载线路」手动切换 |
| `gacha:rng@1` | 实现位 | `trusted`（`single`，`onUnload: 'fallback'`，`default: 'builtin'`，`selectPolicy: 'never'`） | 扭蛋本地模拟随机器实现位；注册后不自动抢占 `builtin`，卸载自动回落并保留用户选择 |
| `payment:provider@1` | 实现位 | `trusted`（`single`，`onUnload: 'fallback'`，`default: 'builtin'`，`selectPolicy: 'never'`） | 支付提供方实现位；切换第三方提供方后绝不访问内置保险库且缺方法时绝不静默回落内置，卸载自动回落 `builtin` |

### `account:auth` 方法级权限

| 方法 | 分类 | policy | 说明 |
| :--- | :--- | :--- | :--- |
| `session(options?)` | `read` | `public` | 返回当前脱敏会话摘要（`AccountSessionSummary`），不含令牌原文；`remote: true` 时向服务端校验 |
| `realnameStatus(options?)` | `read` | `public` | 查询当前账号脱敏实名状态（`unverified`／`pending`／`verified`／`rejected`） |
| `routes(options?)` | `read` | `public` | 拉取当前或远端公布的可用下载线路列表 |
| `activeRoute()` | `read` | `public` | 返回当前生效线路、基础 URL、传输适配器名与凭据隔离形态快照 |
| `login(input)` | `admin` | `closed` | 仅内置外壳与根插件可调；由宿主凭据保险库执行登录并持留令牌，只返回脱敏会话摘要 |
| `logout()` | `admin` | `closed` | 仅内置外壳与根插件可调；通知远端注销并无条件清空宿主凭据保险库 |
| `refresh()` | `admin` | `closed` | 仅内置外壳与根插件可调；由宿主以持留刷新令牌同飞合并续期会话 |
| `issueTransfer(input)` | `admin` | `closed` | 仅内置外壳与根插件可调；签发一次性引继码（引继密码不落盘） |
| `redeemTransfer(input)` | `admin` | `closed` | 仅内置外壳与根插件可调；核销引继码并切换宿主凭据保险库中的当前会话 |
| `submitRealname(input)` | `admin` | `closed` | 仅内置外壳与根插件可调；经宿主直传远端核验，姓名与证件号不落盘也不回传 |
| `selectRoute(routeId)` | `admin` | `closed` | 仅内置外壳与根插件可调；切换当前生效线路 |

### `update:hotfix` 方法级权限

| 方法 | 分类 | policy | 说明 |
| :--- | :--- | :--- | :--- |
| `status()` | `read` | `public` | 返回热更新聚合状态快照（阶段、版本号、槽位计数、单调总百分比、平滑速率与任务表） |
| `manifest()` | `read` | `public` | 返回最近一次拉取并通过清单层安全校验的 `HotfixManifest`（或 `null`） |
| `tasks()` | `read` | `public` | 返回当前热更新任务槽只读快照数组 |
| `check(options?)` | `admin` | `closed` | 仅内置外壳与根插件可调；拉取热更新清单（可选同步签名清单）并识别待装、已装或被硬约束拦截项，不自动下载大包 |
| `apply(options?)` | `admin` | `closed` | 仅内置外壳与根插件可调；按有界并发池（默认 3 槽）流式下载、验 SHA-256、做归档硬校验并经内核标准管线装载 |
| `cancel(key?)` | `admin` | `closed` | 仅内置外壳与根插件可调；取消单个任务或全部进行中任务，立即中止流并清理暂存 `.part` 文件 |
| `retry(key)` | `admin` | `closed` | 仅内置外壳与根插件可调；重试可恢复失败（`error-retry`）或已取消任务；不可重试的 `error-fatal` 保持拒绝 |
| `redownload(key)` | `admin` | `closed` | 仅内置外壳与根插件可调；清空单槽状态重新拉取完整归档（下载浮层采用两击防误触） |
| `verify(key)` | `admin` | `closed` | 仅内置外壳与根插件可调；核验待确认（`unchecked`）的同版本包并按清单重新校验安装 |
| `syncSigningList()` | `admin` | `closed` | 仅内置外壳与根插件可调；拉取远端签名清单并交由独立信任页做框架根验签与单调序号更新 |

### `liveops:schedule`、`liveops:mail`、`social:friends` 与 `social:profile` 方法级权限

| 服务 | `read`（`public`，扩展只读可用） | `admin`（`closed`，仅内置外壳与根插件可用） |
| :--- | :--- | :--- |
| `liveops:schedule` | `events(options?)`、`activeEvents(at?)`、`announcements(options?)`、`status()` | `refresh(options?)`、`markAnnouncementRead(announcementId)` |
| `liveops:mail` | `list(options?)`、`unreadCount()` | `refresh(options?)`、`markRead(mailIds)`、`claim(mailId)`、`claimAll()`、`deleteRead(mailIds?)` |
| `social:friends` | `list()`、`requests()`、`blocked()` | `refresh(options?)`、`search(query, limit?)`、`sendRequest(input)`、`respondRequest(input)`、`removeFriend(accountId)`、`block(input)`、`unblock(targetAccountId)` |
| `social:profile` | `mine()`、`get(accountId, options?)`、`supports(accountId?)` | `refresh(options?)`、`updateProfile(input)`、`setSupports(supports)` |
| `gacha:pools` | `list(options?)`、`get(poolId)` | `refresh(options?)` |
| `gacha:draw` | `history(options?)` | `draw(input)`、`simulate(input)`、`exchange(input)`、`refreshHistory(options?)` |
| `payment:catalog` | `products(options?)`、`balances()` | `refresh(options?)`、`refreshBalances()` |
| `payment:orders` | `list()`、`get(orderId)` | `status(orderId)`、`create(input)`、`checkout(input)`、`pollCheckout(callbackId)`、`verify(input)`、`cancel(orderId)` |

## 机制插槽与实现位边界

| 维度 | 机制插槽（`online:resolve-endpoint`、`gacha:resolve-pool`） | 实现位（`net:transport@1`、`gacha:rng@1`、`payment:provider@1`） |
| :--- | :--- | :--- |
| **定位** | `online:resolve-endpoint` 在发起请求前对逻辑端点做 `before`／`after`／`replace` 改写；`gacha:resolve-pool` 改写卡池展示名称、简介、`bannerUrl`、消耗或概率摘要 | `net:transport@1` 提供 HTTP/JSON 与流式下载适配器；`gacha:rng@1` 提供本地模拟抽卡随机器；`payment:provider@1` 提供外部支付网关提供方适配器 |
| **四档归属** | 介入任一机制插槽的单元归类为 **Mod**（`policy: 'trusted'`，触发审计报告） | 登记任一实现位的单元归类为 **Plugin**（`policy: 'trusted'`，仍须走信任审批，不自动抢占内置） |
| **安全护栏** | `online:resolve-endpoint` 结果须过 `validateEndpointUrl` 与 `sanitizeCustomHeaders`（禁覆写 `Authorization`／`Cookie`／`Host`／`X-Api-Version`／`Idempotency-Key`／`Adv-Caller-Token`）；`gacha:resolve-pool` 输出再经 `sanitizeGachaPool` 清洗并锁死 `poolId`、`pityCount` 与 `sparkPt` | 三者均为 `single`、`onUnload: 'fallback'`、`default: 'builtin'`、`selectPolicy: 'never'`：注册后**不自动抢占**内置实现，仅可在设置「下载线路」手动切换；卸载时自动回落 `builtin` 并保留偏好，重装后自动恢复 |
| **凭据边界** | 只接触逻辑端点名或公开展示字段，绝不接触会话令牌或支付回调密钥 | 切换第三方 `net:transport@1` 或 `payment:provider@1` 后**绝不触及**内置保险库令牌与宿主密钥；第三方 `payment:provider@1` 缺方法时如实报 `PAYMENT_PROVIDER_UNSUPPORTED`，**绝不静默回落**内置通道 |

## 宿主持有凭据与同源隔离

1. **Tauri 原生宿主（`host-native`）**：
   - 访问令牌与刷新令牌完全保存在 Rust 宿主侧的 `online-vault.json`（位于应用本地数据目录，Unix 权限 `0600`、全程经 `fsguard::no_follow` 防符号链接与跨进程文件锁保护）。
   - 全部 **17 条** `host.online.*` 静态路由（10 条账号与公开请求路由 + 1 条受限鉴权代理路由 `host.online.authed` + 3 条支付专属隔离路由 `host.online.payment.{request,callback.start,callback.poll}` + 3 条流式下载路由 `host.online.download.{start,poll,cancel}`）均限定 `Callers::TrustFrame`：外壳与扩展所在页面无法直接调用，必须经 `boot` 建立的单次 `MessageChannel` 由独立信任页转发。Rust 使用内置 `ureq` + `rustls` 直接发起 HTTPS 请求、禁用自动重定向、绑定 `apiOrigin` 并注入 `Authorization: Bearer <token>`（热更新下载与公开端点绝不附会话令牌）；`host.online.authed` 强制 `GET`／`POST` 与 `/v1/liveops/`、`/v1/social/`、`/v1/gacha/` 前缀白名单并**显式拒绝 `/v1/payment/`**；支付路由通过 `std::net::TcpListener::bind("127.0.0.1:0")` + 随机防重放口令 + RFC 2104 HMAC-SHA256 在 Rust 侧验证本地回调后直连绑定源 `/v1/payment/orders/verify`，并截留且剥离响应中 `callbackSecret`、`providerToken`、`clientSecret`、`webhookSecret`、`receiptRaw`、`providerSignature`、`callbackPayload` 等高敏字段，并在 `401 AUTH_TOKEN_REVOKED` 时自动清空保险库与支付回调状态，确保令牌与密钥原文永不进入 WebView JavaScript 上下文。
2. **纯浏览器双源宿主（`isolated-origin` / `unsupported`）**：
   - 当配置了与外壳不同源的独立信任页（如开发模式 `5173`／`5174` 或生产双域名）时，令牌与待核验支付密钥仅保存在独立信任页源（`adv-online-vault` IndexedDB 与内存态，登录／登出／刷新／引继切换即时清空），公开请求、受限鉴权请求（`/v1/liveops/`、`/v1/social/`、`/v1/gacha/`）、热更新二进制流下载及 `trust-origin-redirect` + WebCrypto HMAC-SHA256 支付回调核验均由独立信任页执行，主壳只收到白名单清洗后的摘要或已过校验的制品字节；选用未实现对应方法的第三方 `net:transport@1` 或 `payment:provider@1` 适配器时，**绝不回落**调用内置保险库。
   - 若运行环境未提供受隔离的独立信任页源，按宿主能力诚实报告原则返回 `ONLINE_VAULT_UNSUPPORTED`，绝不退化到主壳同源 `localStorage`。

## 热更新安全硬边界与远程签名清单

- **严禁触及大插件、RPM、内置包与安全关键界面**：
  - **清单层守卫**（`parseHotfixManifest`）：每个更新项的 `kind` 仅允许 `datapack`／`resourcepack`／`plugin`／`mod`／`bundle`，`format` 仅允许 `zip`，`sha256` 必为 `sha256:<64位小写hex>`；凡 `id` 命中大插件 ID、内置包 ID 或保留系统标识（如 `rpm`、`boot`、`shell`、`trust`、`sui`、`core`、`root` 等），立即标记 `HOTFIX_FORBIDDEN_TARGET`（`error-fatal`，不可重试）并禁止发起下载。
  - **流式写盘与完整性校验**：Tauri 端通过 `host.online.download.*` 后台流式写入 `packs-staging/hotfix-<token>.zip.part`，边收边算增量 `SHA-256` 并强制单包 1 GiB 上限；哈希或字节数不符或被取消时立即删除 `.part` 暂存文件；通过后原子改名发布到 `packs/` 并登记为不透明包句柄。
  - **归档层二次守卫**（`assertHotfixArchiveSafe`）：下载完成并落盘后，逐条检查 ZIP 内部路径与所有 `pack.json`，拒绝任何含 `rpm.json`、`src/core/`、`src/boot/`、`src/trust/`、`src/shell/`、`src-tauri/` 等路径或大插件／内置包 ID 的归档；验证通过后统一走内核标准七步装载与 Guard 裁决；需要用户授权的情况进入独立信任页，release 模式的未签名代码包直接拒绝，已受信任的签名也不免除其他准入检查。向信任卡片透传来源地址（`url`）与可用时的证书主体（`tlsSubject`；环境未提供时如实省略，不猜值）。
  - **同 ID 无缝升级**：当更新目标单元已装载时，先卸载旧版本再装载新包，全程不修改运行时 RPM 摘要。
- **远程签名清单同步与启动后静默检查**：
  - `syncSigningList()` 向 `GET /v1/trust/signing-list` 拉取带框架根签名的官方发布者清单，并交由独立信任页验签与原子覆写；仅严格大于当前已存序号 `seq` 的合法清单会被自动接受，篡改签名或 `seq` 回滚一律拒绝；新撤销的发布者密钥仅阻断后续新装载，不影响已装载单元。
  - 应用首帧渲染后（`boot:settled`），仅当玩家已配置在线线路时才异步同步签名清单并检查热更新清单（只展示待更新摘要，**不静默下载大包**）；未配置在线线路时保持零网络请求；已配置线路但网络不可用时，请求可能失败，单机流程仍可继续。

## 集中错误码

所有请求统一携带 `X-Api-Version: 1`；服务端若返回 `X-Api-Version` 且主版本号不等于 `1`，客户端立即以 `PROTOCOL_VERSION_UNSUPPORTED` 拒绝。集中错误码表定义于 `src/shared/online-errors.ts`：

| 错误码 | 默认 HTTP 状态 | 是否可自动重试 | 说明 |
| :--- | :---: | :---: | :--- |
| `AUTH_INVALID_CREDENTIAL` | 401 | 否 | 账号或凭据不正确 |
| `AUTH_TOKEN_EXPIRED` | 401 | 否 | 会话令牌已过期，需刷新或重新登录 |
| `AUTH_TOKEN_REVOKED` | 401 | 否 | 会话已被服务端撤销（同时自动清空本地保险库） |
| `AUTH_LOCKED` | 423 | 否 | 账号已锁定 |
| `AUTH_TRANSFER_INVALID` | 400 | 否 | 引继码或引继密码无效 |
| `AUTH_TRANSFER_EXPIRED` | 410 | 否 | 引继码已过期或已被核销 |
| `AUTH_REALNAME_REQUIRED` | 403 | 否 | 需完成实名核验后才可继续 |
| `AUTH_REALNAME_REJECTED` | 422 | 否 | 实名信息未通过核验 |
| `PROTOCOL_VERSION_UNSUPPORTED` | 426 | 否 | 服务端协议主版本与客户端 `v1` 不兼容 |
| `RATE_LIMITED` | 429 | 仅幂等端点 | 请求触发限流，遵循 `Retry-After` 退避 |
| `ONLINE_INVALID_REQUEST` | 400 | 否 | 请求参数不合法 |
| `ONLINE_ENDPOINT_INVALID` | 0 | 否 | 端点非 `https`、含内嵌凭据、跨源使用令牌或触发重定向 |
| `ONLINE_OFFLINE` | 0 | 仅幂等端点 | 当前处于离线或网络不可达状态，单机功能不受影响 |
| `ONLINE_TIMEOUT` | 504 | 仅幂等端点 | 在线请求超时 |
| `ONLINE_SERVER_ERROR` | 500 | 仅幂等端点 | 在线服务暂时不可用 |
| `ONLINE_VAULT_UNSUPPORTED` | 0 | 否 | 当前运行环境缺少受隔离的宿主凭据保险库 |
| `ONLINE_VAULT_LOCKED` | 0 | 否 | 本地凭据保险库文件不可读写或已损坏 |
| `ONLINE_CONFLICT` | 409 | 否 | 服务端状态冲突 |
| `ONLINE_NOT_FOUND` | 404 | 否 | 请求的在线资源或端点不存在 |
| `HOTFIX_FORBIDDEN_TARGET` | 403 | 否 | 热更新目标触及大插件、RPM、内置包或安全关键路径（不可重试） |
| `HOTFIX_HASH_MISMATCH` | 422 | 仅手动重试／重下 | 热更新归档 SHA-256 或字节大小与清单声明不符 |
| `HOTFIX_MANIFEST_INVALID` | 422 | 否 | 远端热更新清单或归档结构无效 |
| `HOTFIX_CANCELLED` | 0 | 可手动重试 | 热更新下载任务已被用户主动取消 |
| `LIVEOPS_MAIL_ALREADY_CLAIMED` | 409 | 否 | 该邮件附件已领取 |
| `LIVEOPS_MAIL_EXPIRED` | 410 | 否 | 该邮件已过期，无法领取或操作 |
| `SOCIAL_USER_BLOCKED` | 403 | 否 | 对方或当前账号已设置拉黑，无法执行该社交操作 |
| `SOCIAL_LIMIT_REACHED` | 422 | 否 | 好友数量、待处理申请或黑名单已达到上限 |
| `GACHA_POOL_CLOSED` | 410 | 否 | 当前扭蛋卡池未开放或已结束 |
| `GACHA_INSUFFICIENT_CURRENCY` | 402 | 否 | 抽卡货币、抽卡券或天井点数不足 |
| `PAYMENT_CANCELLED` | 0 | 否 | 支付流程已取消或回调超时 |
| `PAYMENT_VERIFY_FAILED` | 422 | 否 | 支付回调签名、防重放口令或票据核验失败 |
| `PAYMENT_PROVIDER_UNSUPPORTED` | 0 | 否 | 当前宿主环境或支付提供方不支持该支付动作 |

## 开放 REST/JSON v1 协议与全四批端点规范

以下 36 个端点统一使用 RFC 2606 保留测试域名 `https://api.example.invalid`，不包含任何私有地址或运营配置。幂等写端点额外附带 `Idempotency-Key` 请求头。

### 1. `online.routes` — 查询可用下载线路

- **方法与路径**：`GET /v1/routes`（公开端点，幂等：是，最多自动重试 2 次）
- **HTTP 示例**：
  ```http
  GET /v1/routes HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```
  ```json
  {
    "routes": [
      {
        "id": "primary",
        "label": "主线路",
        "baseUrl": "https://api.example.invalid",
        "priority": 1
      }
    ]
  }
  ```
- **TypeScript 调用示例**：
  ```ts
  const routes = await auth.routes({ remote: true })
  ```

### 2. `account.login` — 账号密码登录

- **方法与路径**：`POST /v1/account/login`（宿主保险库代理，非幂等，禁止自动重试）
- **请求体**：`{ "username": string, "password": string, "deviceId": string }`
- **响应体**：`{ "token": string, "refreshToken"?: string, "expiresAt"?: number, "account": { "id": string, "displayName"?: string, "realname"?: RealnameStatus } }`（令牌由宿主保险库截留持久化，调用方仅获脱敏 `AccountSessionSummary`）
- **TypeScript 调用示例**：
  ```ts
  const summary = await auth.login({ username: 'traveler', password: '***', deviceId: 'dev-01' })
  ```

### 3. `account.session` — 会话校验与摘要拉取

- **方法与路径**：`GET /v1/account/session`（宿主保险库向绑定 `apiOrigin` 注入 `Authorization: Bearer <token>`，幂等：是，最多重试 2 次）
- **TypeScript 调用示例**：
  ```ts
  const current = await auth.session({ remote: true })
  ```

### 4. `account.refresh` — 刷新会话令牌

- **方法与路径**：`POST /v1/account/refresh`（宿主保险库以持留 `refreshToken` 同飞合并续期，携带 `Idempotency-Key`，最多自动重试 1 次）
- **TypeScript 调用示例**：
  ```ts
  const refreshed = await auth.refresh()
  ```

### 5. `account.logout` — 退出登录并销毁凭据

- **方法与路径**：`POST /v1/account/logout`（宿主保险库注入 Bearer 令牌并无条件清空本地保险库，幂等：是）
- **TypeScript 调用示例**：
  ```ts
  await auth.logout()
  ```

### 6. `account.transfer.issue` — 签发一次性引继码

- **方法与路径**：`POST /v1/account/transfer/issue`（宿主保险库注入 Bearer 令牌，携带 `Idempotency-Key`，禁止自动重试）
- **请求体**：`{ "transferPassword": string }`
- **响应体**：`{ "transferCode": string, "expiresAt": number }`
- **TypeScript 调用示例**：
  ```ts
  const receipt = await auth.issueTransfer({ transferPassword: '***' })
  ```

### 7. `account.transfer.redeem` — 核销引继码并切换账号

- **方法与路径**：`POST /v1/account/transfer/redeem`（宿主保险库代理并替换内部令牌，非幂等，禁止自动重试）
- **请求体**：`{ "transferCode": string, "transferPassword": string, "deviceId": string }`
- **TypeScript 调用示例**：
  ```ts
  const summary = await auth.redeemTransfer({
    transferCode: 'TRF-8821-XYZ',
    transferPassword: '***',
    deviceId: 'dev-02',
  })
  ```

### 8. `account.realname.status` — 查询实名认证状态

- **方法与路径**：`GET /v1/account/realname`（宿主保险库注入 Bearer 令牌，幂等：是，最多重试 2 次）
- **响应体**：`{ "status": "unverified" | "pending" | "verified" | "rejected", "ageBracket"?: "adult" | "minor" | "unknown", "verifiedAt"?: number, "reason"?: string }`
- **TypeScript 调用示例**：
  ```ts
  const info = await auth.realnameStatus({ remote: true })
  ```

### 9. `account.realname.submit` — 提交实名认证

- **方法与路径**：`POST /v1/account/realname`（宿主保险库直传远端，姓名与证件号不落盘也不写日志，携带 `Idempotency-Key`，禁止自动重试）
- **请求体**：`{ "legalName": string, "idNumber": string, "idType"?: "national_id" | "passport" | "other" }`
- **TypeScript 调用示例**：
  ```ts
  const info = await auth.submitRealname({
    legalName: '***',
    idNumber: '***',
    idType: 'national_id',
  })
  ```

### 10. `online.signing-list` — 同步官方发布者签名清单

以下示例适用于内嵌后量子根公钥的构建。根签名覆盖 `list` 的 JCS 规范化 UTF-8 字节。

- **方法与路径**：`GET /v1/trust/signing-list`（公开非鉴权，不附会话令牌，幂等：是，最多自动重试 2 次）
- **HTTP 示例**：
  ```http
  GET /v1/trust/signing-list HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```
  ```json
  {
    "list": {
      "format": 1,
      "seq": 2,
      "issuedAt": 1764000000,
      "expiresAt": 1795536000,
      "publishers": [
        { "name": "示例发布者", "publicKey": "<发布者原始公钥的 Base64>", "fingerprint": "sha256:..." }
      ],
      "revoked": []
    },
    "alg": "slh-dsa-sha2-192s",
    "signature": "<16224 字节根签名的 Base64>"
  }
  ```
- **TypeScript 调用示例**：
  ```ts
  const sync = await hotfix.syncSigningList()
  ```

### 11. `hotfix.manifest` — 拉取热更新清单

- **方法与路径**：`GET /v1/hotfix/manifest`（公开非鉴权，幂等：是，最多自动重试 2 次）
- **HTTP 示例**：
  ```http
  GET /v1/hotfix/manifest HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```
  ```json
  {
    "format": 1,
    "releaseId": "hf-20261124-01",
    "publishedAt": 1764000000000,
    "packages": [
      {
        "id": "demo.story-ep2",
        "version": "1.1.0",
        "name": "第二章增补包",
        "kind": "datapack",
        "format": "zip",
        "url": "https://api.example.invalid/packs/story-ep2-1.1.0.zip",
        "sha256": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        "size": 1048576,
        "required": true
      }
    ]
  }
  ```
- **TypeScript 调用示例**：
  ```ts
  const status = await hotfix.check()
  ```

### 12. `hotfix.artifact` — 流式下载热更新归档

- **方法与路径**：`GET <清单中经安全校验的归档地址>`（公开非鉴权、绝不附会话令牌、禁用自动重定向、强制单包 1 GiB 上限）
- **HTTP 示例**：
  ```http
  GET /packs/story-ep2-1.1.0.zip HTTP/1.1
  Host: api.example.invalid
  Accept: application/zip, application/octet-stream
  X-Api-Version: 1
  ```
- **TypeScript 调用示例**：
  ```ts
  const result = await hotfix.apply({ ids: ['demo.story-ep2'] })
  ```

### 13. `liveops.schedule` — 拉取公开活动日程

- **方法与路径**：`GET /v1/liveops/schedule`（公开非鉴权，幂等：是，最多自动重试 2 次；按本地时间计算 `upcoming` / `active` / `ended` 并清洗图片 URL）

### 14. `liveops.announcements` — 拉取系统公告列表

- **方法与路径**：`GET /v1/liveops/announcements`（公开非鉴权，幂等：是，最多自动重试 2 次；置顶公告优先，本地保持已读状态）

### 15. `liveops.mail.list` — 分页拉取收件箱

- **方法与路径**：`GET /v1/liveops/mail`（受限鉴权代理 `Bearer`，支持 `cursor` / `limit` 分页，幂等：是，最多自动重试 2 次）

### 16. `liveops.mail.read` — 批量标记邮件已读

- **方法与路径**：`POST /v1/liveops/mail/read`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "mailIds": string[] }`，最多自动重试 1 次）

### 17. `liveops.mail.claim` — 领取单封或一键全部邮件附件

- **方法与路径**：`POST /v1/liveops/mail/claim`（受限鉴权代理 `Bearer` + `Idempotency-Key`，同飞去重且不自动重试；仅返回服务端确认回执，不改动单机存档）

### 18. `liveops.mail.delete` — 批量删除已读邮件

- **方法与路径**：`POST /v1/liveops/mail/delete`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "mailIds"?: string[] }`，最多自动重试 1 次）

### 19. `social.profile.get` — 查询本人或他人公开名片与助战编队

- **方法与路径**：`GET /v1/social/profile`（受限鉴权代理 `Bearer`，可选查询参数 `accountId`，幂等：是，最多自动重试 2 次）

### 20. `social.profile.update` — 更新本人昵称／签名或助战编队

- **方法与路径**：`POST /v1/social/profile`（受限鉴权代理 `Bearer` + `Idempotency-Key`，不自动重试）

### 21. `social.friends.list` — 拉取好友、申请队列与黑名单

- **方法与路径**：`GET /v1/social/friends`（受限鉴权代理 `Bearer`，支持 `cursor` / `limit` 分页，幂等：是，最多自动重试 2 次）

### 22. `social.friends.search` — 搜索玩家公开名片

- **方法与路径**：`GET /v1/social/friends/search`（受限鉴权代理 `Bearer`，查询参数 `q` / `limit`，幂等：是，最多自动重试 1 次）

### 23. `social.friends.request` — 发送好友申请

- **方法与路径**：`POST /v1/social/friends/request`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "targetAccountId", "message"? }`，不自动重试）

### 24. `social.friends.respond` — 接受、拒绝或撤回好友申请

- **方法与路径**：`POST /v1/social/friends/respond`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "requestId", "action": "accept" | "reject" | "cancel" }`，不自动重试）

### 25. `social.friends.remove` — 移除好友

- **方法与路径**：`POST /v1/social/friends/remove`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "accountId" }`，不自动重试）

### 26. `social.friends.block` — 拉黑或解除拉黑用户

- **方法与路径**：`POST /v1/social/friends/block`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "targetAccountId", "blocked": boolean }`，不自动重试）

### 27. `gacha.pools` — 拉取公开扭蛋卡池与概率公示

- **方法与路径**：`GET /v1/gacha/pools`（公开非鉴权，幂等：是，最多自动重试 2 次）

### 28. `gacha.draw` — 服务端扭蛋抽卡（1 连／10 连）

- **方法与路径**：`POST /v1/gacha/draw`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "poolId", "count": 1 | 10, "currency"? }`，不自动重试；绝不改动单机 Save）

### 29. `gacha.exchange` — 卡池天井点数兑换

- **方法与路径**：`POST /v1/gacha/exchange`（受限鉴权代理 `Bearer` + `Idempotency-Key`，请求体 `{ "poolId", "itemId", "quantity"? }`，不自动重试）

### 30. `gacha.history` — 分页读取服务端抽卡与兑换记录

- **方法与路径**：`GET /v1/gacha/history`（受限鉴权代理 `Bearer`，查询参数 `poolId` / `cursor` / `limit`，幂等：是，最多自动重试 2 次）

### 31. `payment.products` — 拉取公开商城商品清单

- **方法与路径**：`GET /v1/payment/products`（公开非鉴权，幂等：是，最多自动重试 2 次）

### 32. `payment.balance` — 读取在线货币余额摘要

- **方法与路径**：`GET /v1/payment/balance`（支付专属通道 `Bearer`，幂等：是，最多自动重试 2 次）

### 33. `payment.order.create` — 创建支付订单

- **方法与路径**：`POST /v1/payment/orders`（支付专属通道 `Bearer` + `Idempotency-Key`，请求体 `{ "productId", "quantity"? }`，不自动重试；高敏 `callbackSecret`/`providerToken` 在隔离边界截留不回传前端）

### 34. `payment.order.status` — 查询指定订单支付状态

- **方法与路径**：`GET /v1/payment/orders/status`（支付专属通道 `Bearer`，查询参数 `orderId`，幂等：是，最多自动重试 2 次）

### 35. `payment.order.verify` — 提交支付回调签名核验与发奖入账

- **方法与路径**：`POST /v1/payment/orders/verify`（支付专属通道 `Bearer` + `Idempotency-Key`，通常由 Rust `127.0.0.1:0` 回环监听或独立信任源验证 HMAC-SHA256 与防重放口令后直连触发，不自动重试；绝不改动单机 Save）

### 36. `payment.order.cancel` — 取消待支付订单

- **方法与路径**：`POST /v1/payment/orders/cancel`（支付专属通道 `Bearer` + `Idempotency-Key`，请求体 `{ "orderId" }`，不自动重试；同步中止本地宿主回调监听）

## 外壳界面集成

- **顶栏线路胶囊**（`[data-skin="shell.capsule.route"]`）：显示 `线路：<当前线路名>`，点击直接打开独立设置「下载线路」分组。
- **顶栏在线中心入口与三页签弹窗**（`[data-skin="shell.capsule.online-hub"]`、`[data-skin="shell.capsule.online-hub.badge"]`、`[data-skin="online-hub.frame"]`）：点击胶囊弹出「在线中心」三页签界面——「活动与公告」（`[data-skin="online-hub.tab.liveops"]`）、「邮箱」（`[data-skin="online-hub.tab.mail"]`）与「好友与名片」（`[data-skin="online-hub.tab.social"]`）；顶栏徽标汇总未读公告与未读邮件总数，离线或未登录时温和展示单机不受影响提示。首帧稳定后仅在已配置在线线路时静默刷新公开活动日程，仅在已登录时补充同步未读邮件数。
- **顶栏独立「扭蛋」与「商城」入口及弹窗**（`[data-skin="shell.capsule.gacha"]`、`[data-skin="gacha.frame"]`、`[data-skin="shell.capsule.payment"]`、`[data-skin="payment.frame"]`）：
  - 「扭蛋」弹窗展示卡池目录、概率公示、保底／天井进度、服务端 1/10 连抽、天井兑换、离线模拟抽卡（走 `gacha:rng@1`，零网络请求）与历史记录，明确提示离线单机不受影响、绝不改动单机 Save。
  - 「商城」弹窗顶部展示当前支付隔离通道形态（`[data-skin="payment.isolation"]`：Tauri Rust 本地回环 / 网页独立信任源 / 外部适配器 / 不支持）、实名入口跳转与「仅记录在线余额与订单回执，绝不修改本地 Save 存档」边界说明（`[data-skin="payment.save-boundary"]`），支持目录浏览、下单、回调轮询核验与撤单。
- **热更新控制栏与下载浮层**（`[data-skin="hotfix.bar"]`、`[data-skin="hotfix.summary"]`、`[data-skin="hotfix.button.check"]`、`[data-skin="hotfix.button.apply"]`、`[data-skin="hotfix.button.cancel"]`）：
  - 在主页与非全屏界面展示待更新摘要与一键检查／更新／取消入口；进入设置、战斗、探索、养成、图鉴等全屏界面时自动隐藏。
  - 下载期间实时驱动多并发任务槽与吸底总进度栏（总百分比单调不减，指数平滑速率与剩余时间估算），支持单槽取消、可恢复失败重试、两击确认重下及 `unchecked` 待确认项核验；被安全边界拒绝的条目直接标注不可重试原因。
- **独立设置「下载线路」**（`[data-skin="settings.nav.route"]`、`[data-skin="settings.route.check-hotfix"]`、`[data-skin="settings.gacha.rng.list"]`、`[data-skin="settings.payment.provider.list"]`）：支持配置 HTTPS 基础端点 URL、拉取服务端线路列表、手动触发「检查更新与签名清单」，以及分别单选切换 `net:transport@1`、`gacha:rng@1` 与 `payment:provider@1` 实现（均设 `selectPolicy: 'never'`，不自动抢占 `builtin`）。
- **独立设置「账号」**（`[data-skin="settings.nav.account"]`）：展示当前宿主凭据隔离形态（`原生宿主隔离`、`独立信任源隔离`、`外部适配器` 或 `不支持`）、脱敏会话摘要、登录／刷新／退出表单、一次性引继码签发与核销，以及实名状态查询与提交；密码与引继密码输入框在提交后立即清空。

## 相关页面

- [大插件总表](/plugins/)
- [Phase 4–6：平台、在线与创作](/phases/phase-4-6)
- [当前状态与测试](/phases/status)
- [信任边界与签名](/concepts/trust)
- [插槽与实现位](/concepts/slots)
