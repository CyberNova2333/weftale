---
title: Online（在线与运营）
description: Online 大插件（online@1）的职责边界、宿主持有凭据保险库、开放 REST/JSON v1 协议、集中错误码与第 1 批账号端点参考。
---

# Online（在线与运营）

## 顶部信息表

| 项目 | 内容 |
| :--- | :--- |
| **大插件** | `Online` |
| **契约版本** | `online@1` |
| **所属阶段** | Phase 5（分四批推进；第 1 批底座、开放协议 v1、宿主持有凭据保险库与账号认证已落地） |
| **当前状态** | 实现中（`account:auth`、`account:on-login`、`online:resolve-endpoint`、`net:transport@1` 已通过网页与四端原生宿主共享契约；第 2–4 批热更新、活动社交、扭蛋支付待实现） |
| **源码目录** | `src/core/online/`、`src/shared/online-*.ts`、`src-tauri/src/online_vault.rs`、`src/trust/online-vault.ts` |

## 职责与边界

- **职责**：提供在线协议客户端与集中错误码、下载线路与自定义网络传输层切换（`net:transport@1`）、端点解析机制插槽（`online:resolve-endpoint`）、宿主持有凭据的账号登录／会话恢复／令牌刷新／退出／引继码签发与核销／实名状态查询与提交（`account:auth`）及登录态变更通知（`account:on-login`）；后续批次按阶段继续扩展热更新、活动公告、社交与扭蛋支付。
- **不做什么**：
  - 不负责单机存档读写与孤儿清理（由 [Save](/plugins/save) 负责）。
  - 不把访问令牌、刷新令牌、引继码密码或实名摘要写入外壳同源 `localStorage`／`sessionStorage`／IndexedDB，也不向外壳或扩展暴露令牌原文。
  - 在线能力不可用或无独立凭据源时，单机流程、内置章节与本机包照常运行。

## 对外接口（`online@1` 第 1 批）

| 名称 | 类别 | policy | 说明 |
| :--- | :--- | :--- | :--- |
| `account:auth` | 服务 | 见方法表 | 账号登录、会话脱敏摘要、刷新、退出、引继与实名认证 |
| `online:resolve-endpoint` | 机制插槽 | `trusted`（`before`/`after`/`replace` 均为 `trusted`） | 将逻辑端点标识解析为受控 URL、路径与附加请求头 |
| `account:on-login` | 通知 | — | 登录、引继核销、刷新或退出导致会话摘要变化时广播 `{ session }` |
| `net:transport@1` | 实现位 | `public`（`single`，`onUnload: 'fallback'`，`selectPolicy: 'never'`） | 网络传输实现位；注册后不自动抢占 `builtin`，仅允许玩家在独立设置「下载线路」切换 |

### `account:auth` 方法级权限

| 方法 | 分类 | policy | 说明 |
| :--- | :--- | :--- | :--- |
| `status()` | `read` | `public` | 返回宿主凭据保险库可用性、隔离形态与当前脱敏会话摘要 |
| `session()` | `read` | `public` | 返回当前脱敏会话摘要（`AccountSessionSummary \| null`），不含令牌原文 |
| `routes()` | `read` | `public` | 拉取服务端或当前传输层公布的可用下载线路列表 |
| `realnameStatus()` | `read` | `public` | 查询当前账号实名状态（`unverified`／`adult`／`minor`） |
| `login(req)` | `write` | `ask-on-use` | 由宿主凭据保险库执行登录并持留令牌，只向调用方返回脱敏会话摘要 |
| `refresh()` | `write` | `ask-on-use` | 由宿主使用持留的刷新令牌续期会话 |
| `logout()` | `write` | `ask-on-use` | 撤销远端会话并清空宿主凭据保险库 |
| `issueTransfer(req)` | `admin` | `trusted` | 签发一次性引继码（密码仅在宿主发起请求时直传，不落盘） |
| `redeemTransfer(req)` | `admin` | `trusted` | 核销引继码并切换宿主凭据保险库中的当前账号会话 |
| `submitRealname(req)` | `admin` | `trusted` | 在宿主侧对姓名与证件号做 SHA-256 摘要后提交实名核验，原文不落盘 |

## 机制插槽与实现位边界

| 维度 | `online:resolve-endpoint`（机制插槽） | `net:transport@1`（实现位） |
| :--- | :--- | :--- |
| **定位** | 在发起请求前对逻辑端点（如 `'account.login'`）的解析结果做 `before`／`after`／`replace` 改写 | 提供完整 HTTP/JSON 传输实现（如自定义网关或测试替身传输层） |
| **四档归属** | 介入此插槽的单元归类为 **Mod**（`policy: 'trusted'`，触发审计报告） | 登记此实现位的单元归类为 **Plugin**（`policy: 'public'`，不触发 Mod 审计） |
| **安全护栏** | 改写结果必须通过 `validateEndpointUrl`（仅允许 `https:` 或本地开发回环 `http://127.0.0.1`／`http://localhost`／`http://[::1]`，拒绝非安全协议与内嵌凭据）与 `sanitizeCustomHeaders`（禁止覆盖 `Authorization`、`Cookie`、`Host` 等受保护头） | 注册后**不自动替换**内置传输层（`selectPolicy: 'never'`），须由玩家在独立设置「下载线路」手动切换；卸载时自动回落 `builtin` 并保留偏好，重装后自动恢复 |
| **凭据边界** | 只接触逻辑端点名与公开 URL／自定义安全头，不接触令牌 | 仅用于公开端点或独立源委托请求；Tauri 原生宿主的鉴权请求固定由 Rust 保险库直接发起 |

## 宿主持有凭据与同源隔离

1. **Tauri 原生宿主（`native-rust-vault`）**：
   - 访问令牌与刷新令牌完全保存在 Rust 宿主侧的 `online-vault.json`（位于 `app_local_data_dir`，Unix 权限 `0600`、全程经 `fsguard::no_follow` 守卫与跨进程文件锁保护）。
   - 全部 10 条 `host.online.*` 静态路由均限定 `Callers::TrustFrame`：外壳与扩展所在页面无法直接调用 `host.online.*`，必须经 `boot` 建立的单次 `MessageChannel` 由独立信任页转发，且 Rust 使用内置 `ureq` + `rustls` 直接向服务端发起 HTTPS 请求并注入 `Authorization: Bearer <accessToken>`。令牌原文永不跨过 IPC 进入任何 WebView JavaScript 上下文。
2. **纯浏览器双源宿主（`web-isolated-origin`）**：
   - 当配置了与外壳不同源的独立信任页（如开发模式 `5173`／`5174` 或生产双域名）时，令牌仅保存在独立信任页源的 IndexedDB（`adv-online-vault`），并由独立信任页代发鉴权请求，主壳只收到白名单清洗后的 `AccountSessionSummary`。
   - 若运行环境未提供独立信任页源，按宿主能力诚实报告原则返回 `ONLINE_VAULT_UNSUPPORTED`，绝不退化到主壳同源 `localStorage`。

## 集中错误码

| 错误码 | 触发场景 | 是否可自动重试 | 用户提示 |
| :--- | :--- | :---: | :--- |
| `ONLINE_VAULT_UNSUPPORTED` | 当前环境未提供独立于外壳源的凭据保险库 | 否 | 当前运行环境未启用独立凭据保险库，无法执行账号凭据操作。 |
| `ONLINE_TRANSPORT_UNAVAILABLE` | 当前选中的网络传输实现不可用 | 否 | 当前选中的网络传输层不可用，请在设置中切回默认线路。 |
| `ONLINE_ENDPOINT_INVALID` | 端点 URL 协议不安全、含内嵌凭据或路径非法 | 否 | 在线服务端点地址不受支持或未通过安全校验。 |
| `ONLINE_NETWORK_ERROR` | 底层连接失败或 DNS／TLS 握手异常 | 是（仅幂等端点） | 网络连接失败，请检查网络或切换下载线路后重试。 |
| `ONLINE_TIMEOUT` | 请求超过超时预算 | 是（仅幂等端点） | 在线服务响应超时，请稍后重试或切换下载线路。 |
| `ONLINE_PROTOCOL_MISMATCH` | 响应头 `X-Api-Version` 与框架协议主版本（`1`）不兼容 | 否 | 客户端与在线服务协议版本不兼容，请更新应用版本。 |
| `ONLINE_HTTP_ERROR` | 未映射为专属业务码的 4xx/5xx 响应 | 502/503/504 且幂等端点可重试 | 在线服务返回异常状态，请稍后重试。 |
| `ONLINE_RESPONSE_MALFORMED` | 响应不是合法 JSON 或缺少必需契约字段 | 否 | 在线服务响应格式无效。 |
| `ONLINE_AUTH_INVALID_CREDENTIALS` | 账号名或密码错误 | 否 | 账号或密码不正确。 |
| `ONLINE_AUTH_SESSION_EXPIRED` | 访问令牌或刷新令牌已过期／被吊销（HTTP 401） | 否 | 登录状态已过期，请重新登录。 |
| `ONLINE_AUTH_TRANSFER_INVALID` | 引继码无效、已核销、已过期或引继密码不匹配 | 否 | 引继码或引继密码无效，或该引继码已被使用。 |
| `ONLINE_AUTH_REALNAME_REJECTED` | 实名认证参数不合法或核验未通过 | 否 | 实名认证未通过，请核对所填信息。 |
| `ONLINE_RATE_LIMITED` | 触发服务端限流（HTTP 429） | 是（仅幂等端点） | 请求过于频繁，请稍后再试。 |
| `ONLINE_SERVICE_UNAVAILABLE` | 服务端维护或网关不可达（HTTP 502/503/504） | 是（仅幂等端点） | 在线服务暂时不可用，请稍后重试。 |

## 开放 REST/JSON v1 协议与第 1 批端点规范

所有请求统一携带 `X-Api-Version: 1` 与 `Accept: application/json`；非 GET 请求额外携带 `X-Request-Id: <nonce>`。响应若携带 `X-Api-Version` 且不等于 `'1'`，客户端立即以 `ONLINE_PROTOCOL_MISMATCH` 拒绝。以下示例统一使用 RFC 2606 保留测试域名 `https://api.example.invalid`。

### 1. `online.routes` — 查询可用下载线路

- **方法与路径**：`GET /v1/online/routes`（公开端点，幂等：是，最多自动重试 2 次）
- **认证**：无
- **HTTP 示例**：
  ```http
  GET https://api.example.invalid/v1/online/routes HTTP/1.1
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
  const routes = await auth.routes()
  ```

### 2. `account.login` — 账号密码登录

- **方法与路径**：`POST /v1/account/login`（宿主保险库代理，幂等：否，禁止自动重试）
- **请求体**：`{ "account": string, "password": string, "deviceLabel"?: string }`
- **HTTP 示例**：
  ```http
  POST https://api.example.invalid/v1/account/login HTTP/1.1
  Accept: application/json
  Content-Type: application/json
  X-Api-Version: 1
  X-Request-Id: req-1700000000000-1
  ```
  ```json
  {
    "userId": "u_1001",
    "displayName": "旅人",
    "accessToken": "held-inside-host-vault-only",
    "refreshToken": "held-inside-host-vault-only",
    "expiresAt": 1893456000000,
    "realnameStatus": "adult"
  }
  ```
  > 宿主保险库在内部截留 `accessToken` 与 `refreshToken`，只向调用方返回 `{ userId, displayName, expiresAt, realnameStatus, lastVerifiedAt }`。
- **TypeScript 调用示例**：
  ```ts
  const summary = await auth.login({
    baseUrl: 'https://api.example.invalid',
    account: 'traveler',
    password: 'secret-password',
  })
  ```

### 3. `account.session` — 会话校验与摘要拉取

- **方法与路径**：`GET /v1/account/session`（宿主保险库注入 Bearer 令牌，幂等：是，最多重试 1 次）
- **HTTP 示例**：
  ```http
  GET https://api.example.invalid/v1/account/session HTTP/1.1
  Accept: application/json
  Authorization: Bearer <host-vault-access-token>
  X-Api-Version: 1
  ```
- **TypeScript 调用示例**：
  ```ts
  const current = await auth.session()
  ```

### 4. `account.refresh` — 刷新会话令牌

- **方法与路径**：`POST /v1/account/refresh`（宿主保险库以持留的 `refreshToken` 请求，幂等：否）
- **HTTP 示例**：
  ```http
  POST https://api.example.invalid/v1/account/refresh HTTP/1.1
  Accept: application/json
  Content-Type: application/json
  X-Api-Version: 1
  X-Request-Id: req-1700000000000-2
  ```
- **TypeScript 调用示例**：
  ```ts
  const refreshed = await auth.refresh()
  ```

### 5. `account.logout` — 退出登录并销毁凭据

- **方法与路径**：`POST /v1/account/logout`（宿主保险库注入 Bearer 令牌并在本地无条件清空凭据，幂等：是）
- **HTTP 示例**：
  ```http
  POST https://api.example.invalid/v1/account/logout HTTP/1.1
  Accept: application/json
  Authorization: Bearer <host-vault-access-token>
  Content-Type: application/json
  X-Api-Version: 1
  ```
- **TypeScript 调用示例**：
  ```ts
  await auth.logout()
  ```

### 6. `account.transfer.issue` — 签发一次性引继码

- **方法与路径**：`POST /v1/account/transfer/issue`（宿主保险库注入 Bearer 令牌，幂等：否）
- **请求体**：`{ "pin": string }`（长度至少 6 位）
- **响应体**：`{ "transferCode": string, "expiresAt": number }`
- **TypeScript 调用示例**：
  ```ts
  const receipt = await auth.issueTransfer({ pin: '839201' })
  ```

### 7. `account.transfer.redeem` — 核销引继码并切换账号

- **方法与路径**：`POST /v1/account/transfer/redeem`（宿主保险库代理并替换内部令牌，幂等：否）
- **请求体**：`{ "transferCode": string, "pin": string, "deviceLabel"?: string }`
- **TypeScript 调用示例**：
  ```ts
  const summary = await auth.redeemTransfer({
    baseUrl: 'https://api.example.invalid',
    transferCode: 'TR-9081-ABCD',
    pin: '839201',
  })
  ```

### 8. `account.realname.status` — 查询实名认证状态

- **方法与路径**：`GET /v1/account/realname/status`（宿主保险库注入 Bearer 令牌，幂等：是）
- **响应体**：`{ "status": "unverified" | "adult" | "minor", "verifiedAt"?: number, "ageBracket"?: "18+" | "16-17" | "8-15" | "0-7" }`
- **TypeScript 调用示例**：
  ```ts
  const info = await auth.realnameStatus()
  ```

### 9. `account.realname.submit` — 提交实名认证

- **方法与路径**：`POST /v1/account/realname/submit`（宿主保险库在本地将 `fullName` 与 `idNumber` 计算为 `sha256:<hex>` 后发送，幂等：否）
- **宿主出站请求体**：`{ "nameDigest": "sha256:...", "idDigest": "sha256:...", "region"?: string }`
- **TypeScript 调用示例**：
  ```ts
  const info = await auth.submitRealname({
    fullName: '测试用户',
    idNumber: '11010119900101001X',
    region: 'CN',
  })
  ```

## 外壳界面集成

- **顶栏线路胶囊**（`[data-skin="shell.capsule.route"]`）：显示 `线路：<当前线路名>`，点击直接打开独立设置「下载线路」分组。
- **独立设置「下载线路」**（`[data-skin="settings.nav.route"]`）：支持配置 HTTPS 基础端点 URL、拉取服务端线路列表、切换内置或已装载的 `net:transport@1` 传输层实现，并由外壳经严格 IndexedDB 事务持久保存。
- **独立设置「账号」**（`[data-skin="settings.nav.account"]`）：展示当前宿主凭据隔离形态（`原生宿主隔离` 或 `独立信任源隔离`）、脱敏会话摘要、登录／刷新／退出表单、一次性引继码签发与核销，以及实名状态查询与提交；密码与引继密码输入框在提交后立即清空。

## 相关页面

- [大插件总表](/plugins/)
- [Phase 4–6：平台、在线与创作](/phases/phase-4-6)
- [当前状态与测试](/phases/status)
- [信任边界与签名](/concepts/trust)
- [插槽与实现位](/concepts/slots)
