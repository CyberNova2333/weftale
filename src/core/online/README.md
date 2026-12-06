# Online 大插件（`online@1`）接口与通用开放 REST/JSON v1 协议规范

`Online` 是 Weftale · 织叙的在线与运营根插件（契约 `online@1`）。第 1 批实现通用开放 REST/JSON v1 协议底座、宿主持有凭据保险库与账号认证子域；第 2 批实现分发与热更新（`update:hotfix`、`update:on-progress`、远程签名清单同步、流式下载与下载浮层、以及严禁触及大插件／RPM 的硬边界）；第 3 批实现活动日程、公告、邮箱（`liveops:schedule`、`liveops:mail`、`liveops:on-event`）与好友／公开名片／助战（`social:friends`、`social:profile`、`social:on-update`）及受限鉴权代理路由 `host.online.authed`；第 4 批实现扭蛋（`gacha:pools`、`gacha:draw`、`gacha:resolve-pool`、`gacha:on-result`、`gacha:rng@1`）与宿主持有凭据支付通道（`payment:catalog`、`payment:orders`、`payment:on-order`、`payment:provider@1`、支付专属路由 `host.online.payment.*` 与本地回环 HMAC-SHA256 / 独立信任源回调核验），并在离线或未配置线路时保证单机功能平稳可用。

## 机制插槽 vs 实现位对照表

| 类别 | 名称 | 保护档位 | 形态 / 约束 | 职责与扩展边界 |
| --- | --- | --- | --- | --- |
| 对外服务 | `account:auth` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`session`、`realnameStatus`、`routes`、`activeRoute`；管理：`login`、`logout`、`refresh`、`issueTransfer`、`redeemTransfer`、`submitRealname`、`selectRoute` | 只读方法仅返回脱敏会话／实名／线路摘要，绝不泄露令牌或密码；管理方法仅内置外壳与根插件可调，扩展单元调用一律经 Guard 拦截拒绝。 |
| 对外服务 | `update:hotfix` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`status`、`manifest`、`tasks`；管理：`check`、`apply`、`cancel`、`retry`、`redownload`、`verify`、`syncSigningList` | 仅允许更新四类可变单元（`datapack` / `resourcepack` / `plugin` / `mod`）与分发包（`bundle`），经清单与归档双重硬守卫严禁触及大插件、RPM、内置包或安全关键 UI；所有归档经 SHA-256 核验后统一交由 `KernelControl.load()` 装载。 |
| 对外服务 | `liveops:schedule` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`events`、`activeEvents`、`announcements`、`status`；管理：`refresh`、`markAnnouncementRead` | 拉取公开活动日程与公告（不附令牌），按时间窗判定 `upcoming`／`active`／`ended`，保留本地公告已读状态。 |
| 对外服务 | `liveops:mail` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`list`、`unreadCount`；管理：`refresh`、`markRead`、`claim`、`claimAll`、`deleteRead` | 经受限鉴权代理 `host.online.authed` 管理邮箱，写操作带 `Idempotency-Key`；`claim`／`claimAll` 仅返回服务端确认回执并广播 `liveops:on-event`，绝不直接改写单机 `Save` 存档。 |
| 对外服务 | `social:friends` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`list`、`requests`、`blocked`；管理：`refresh`、`search`、`sendRequest`、`respondRequest`、`removeFriend`、`block`、`unblock` | 经受限鉴权代理与白名单清洗管理好友、申请、搜索与黑名单，绝不泄露任何凭据或私人标识。 |
| 对外服务 | `social:profile` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`mine`、`get`、`supports`；管理：`refresh`、`updateProfile`、`setSupports` | 管理个人及他人公开名片与助战槽位配置，只读返回白名单裁剪后的 `SocialProfile` 与 `SocialSupportSlot[]`。 |
| 对外服务 | `gacha:pools` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`list`、`get`；管理：`refresh` | 公开拉取扭蛋卡池目录与概率公示（不附令牌），结合本地已缓存抽卡账号保底/天井计数供弹窗与模拟器只读读取。 |
| 对外服务 | `gacha:draw` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`history`；管理：`draw`、`simulate`、`exchange`、`refreshHistory` | 真实抽卡、天井兑换与历史刷新经受限代理 `host.online.authed`（`/v1/gacha/`）+ `Idempotency-Key` 执行，仅记录服务端回执绝不篡改单机 `Save` 存档；`simulate` 离线调用 `gacha:rng@1` 不触网、不扣费。 |
| 对外服务 | `payment:catalog` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`products`、`balances`；管理：`refresh`、`refreshBalances` | 公开读取商城商品目录，经支付专属通道同步账号在线货币余额摘要，绝不泄露支付凭据或自动修改单机存档。 |
| 对外服务 | `payment:orders` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`list`、`get`；管理：`status`、`create`、`checkout`、`pollCheckout`、`verify`、`cancel` | 仅经支付专属代理 `host.online.payment.*`（`host-loopback` / `trust-origin-redirect`）或手动选用的第三方 `payment:provider@1` 下单、启动回调核验与取消订单；所有写操作携带 `Idempotency-Key`，高敏字段不跨隔离边界。 |
| 机制插槽 | `online:resolve-endpoint` | `trusted` | `before` / `after` / `replace` | 允许受信插件改写端点的 `baseUrl`、`path`、非敏感自定义头或超时；`Authorization`、`Cookie`、`Host`、`X-Api-Version`、`Idempotency-Key`、`Adv-Caller-Token` 等保留或敏感头会被强制剥离。 |
| 机制插槽 | `gacha:resolve-pool` | `trusted` | `before` / `after` / `replace` | 允许受信插件覆盖卡池展示标题、简介、`bannerUrl`、单抽/十连消耗、概率公示或标签，改写结果重新经 `sanitizeGachaPool` 白名单清洗，禁止伪造 `poolId`、`pityCount` 或 `sparkPt`。 |
| 通知型插槽 | `account:on-login` | 只读订阅 | 事件类型：`login` / `refresh` / `logout` / `transfer-redeem` / `realname-updated` | 仅广播脱敏后的 `AccountSessionSummary` 与时间戳，绝不携带任何凭据或令牌原文。 |
| 通知型插槽 | `update:on-progress` | 只读订阅 | 载荷：`{ status: HotfixStatusSnapshot, at: number }` | 实时广播热更新检查、并发槽位下载速率／字节进度、哈希校验、安全边界拒绝与准入安装状态，驱动下载浮层与吸底总进度栏。 |
| 通知型插槽 | `liveops:on-event` | 只读订阅 | 事件类型：`schedule` / `announcement-read` / `mail` / `mail-claim` | 广播活动与公告刷新、公告已读、邮箱未读变化与领附件服务端确认回执摘要。 |
| 通知型插槽 | `social:on-update` | 只读订阅 | 事件类型：`profile` / `supports` / `friends` / `requests` / `blocked` | 广播个人名片、助战槽位、好友列表、收发申请与黑名单变更摘要。 |
| 通知型插槽 | `gacha:on-result` | 只读订阅 | 事件类型：`pools` / `draw` / `simulate` / `exchange` / `history` | 广播卡池目录刷新、服务端抽卡／离线模拟结果与天井兑换回执摘要。 |
| 通知型插槽 | `payment:on-order` | 只读订阅 | 事件类型：`catalog` / `balance` / `order` / `checkout` / `verify` / `cancel` | 广播商城目录、在线余额与脱敏订单状态变更（严禁携带任何支付秘钥、签名或原始票据）。 |
| 实现位 | `net:transport@1` | `trusted` | `single`、`onUnload: fallback`、`default: builtin`、`selectPolicy: never` | 默认 `builtin` 经宿主持有凭据保险库执行（Tauri 走 Rust `ureq` + 原子文件保险库 + `packs-staging/` 流式下载落盘 + 受限代理 `host.online.authed`，网页走独立信任页源隔离 IndexedDB + 流式 `fetch` + 独立源 `authedRequest`，缺失时如实报 `ONLINE_VAULT_UNSUPPORTED`）；第三方适配器由用户在独立设置中手动选用，卸载自动回落内置且绝不触及内置保险库令牌。 |
| 实现位 | `gacha:rng@1` | `trusted` | `single`、`onUnload: fallback`、`default: builtin`、`selectPolicy: never` | 默认 `builtin` 基于卡池公示权重执行本地模拟随机抽卡；第三方模拟器由用户在设置中手动选用，卸载自动回落内置且保留用户偏好选择；绝不替代服务端真实抽卡权威判定。 |
| 实现位 | `payment:provider@1` | `trusted` | `single`、`onUnload: fallback`、`default: builtin`、`selectPolicy: never` | 默认 `builtin` 经宿主持有支付通道与受隔离回调监听执行；第三方提供方需用户在独立设置中手动选用，切换后绝不访问内置凭据保险库或宿主回调秘钥，缺方法时如实报 `PAYMENT_PROVIDER_UNSUPPORTED` 不静默回落内置，卸载自动回落内置。 |

## 凭据隔离与安全边界

- **Tauri 端（`host-native`）**：令牌原子写入应用本地数据目录 `online-vault.json`（Unix 0600 权限、防符号链接、跨进程文件锁），全部 **17** 条在线路由固定 `Callers::TrustFrame` 仅信任页独立源可达：`host.online.authed` 放行 `/v1/liveops/`、`/v1/social/` 与 `/v1/gacha/`，显式拒绝 `/v1/payment/`；支付专属 **3** 条路由 `host.online.payment.{request,callback.start,callback.poll}` 仅放行 `/v1/payment/`，通过 `std::net::TcpListener::bind("127.0.0.1:0")` + 随机防重放口令 + RFC 2104 HMAC-SHA256 在 Rust 侧验证回环回调后直连绑定源 `/v1/payment/orders/verify`，并截留且剥离 `callbackSecret`、`providerToken`、`clientSecret`、`webhookSecret`、`receiptRaw`、`providerSignature`、`callbackPayload` 等高敏字段，所有秘钥与会话令牌原文永不进入任何 WebView JS。
- **网页端（`isolated-origin` / `unsupported`）**：令牌仅存于独立信任页源的专属 IndexedDB（`adv-online-vault`），请求自独立源发起且 `redirect: 'manual'`、`credentials: 'omit'`；独立信任源实施与 Rust 等价的 `authedRequest`（放行 `/v1/liveops/`、`/v1/social/`、`/v1/gacha/`，拒绝 `/v1/payment/`）及 `paymentRequest` / `paymentCallbackStart`（`trust-origin-redirect` 通道 + WebCrypto HMAC-SHA256 验签与秘钥剥离）；单源无隔离环境按 R2 如实报 `ONLINE_VAULT_UNSUPPORTED`，绝不落盘主壳同源 `localStorage`。

## 协议版本协商与集中错误码表

所有请求强制附带 `X-Api-Version: 1`；若服务端返回 `X-Api-Version` 且主版本不等于 `1`，客户端立即以 `PROTOCOL_VERSION_UNSUPPORTED` 拒绝。响应中未识别的扩展字段会被安全忽略，以便服务端增删字段而不破坏旧客户端。

| 错误码 | 默认 HTTP 状态 | 可否自动重试 | 说明 |
| --- | --- | --- | --- |
| `AUTH_INVALID_CREDENTIAL` | 401 | 否 | 账号或凭据不正确 |
| `AUTH_TOKEN_EXPIRED` | 401 | 否 | 会话令牌已过期，需刷新或重新登录 |
| `AUTH_TOKEN_REVOKED` | 401 | 否 | 会话已被服务端撤销（同时清空本地保险库） |
| `AUTH_LOCKED` | 423 | 否 | 账号已锁定 |
| `AUTH_TRANSFER_INVALID` | 400 | 否 | 引继码或引继密码无效 |
| `AUTH_TRANSFER_EXPIRED` | 410 | 否 | 引继码已过期或已被核销 |
| `AUTH_REALNAME_REQUIRED` | 403 | 否 | 需完成实名核验后才可继续 |
| `AUTH_REALNAME_REJECTED` | 422 | 否 | 实名信息未通过核验 |
| `PROTOCOL_VERSION_UNSUPPORTED` | 426 | 否 | 服务端协议主版本与客户端 `v1` 不兼容 |
| `RATE_LIMITED` | 429 | 仅幂等端点 | 请求触发限流，遵循 `Retry-After` 退避 |
| `ONLINE_INVALID_REQUEST` | 400 | 否 | 请求参数不合法 |
| `ONLINE_ENDPOINT_INVALID` | 0 | 否 | 端点非 `https`、跨源使用令牌或触发重定向 |
| `ONLINE_OFFLINE` | 0 | 仅幂等端点 | 离线或网络不可达，单机功能不受影响 |
| `ONLINE_TIMEOUT` | 504 | 仅幂等端点 | 请求超时 |
| `ONLINE_SERVER_ERROR` | 500 | 仅幂等端点 | 服务端临时异常 |
| `ONLINE_VAULT_UNSUPPORTED` | 0 | 否 | 缺少受隔离的宿主凭据保险库 |
| `ONLINE_VAULT_LOCKED` | 0 | 否 | 本地保险库文件不可读写或损坏 |
| `ONLINE_CONFLICT` | 409 | 否 | 服务端状态冲突 |
| `ONLINE_NOT_FOUND` | 404 | 否 | 请求的资源或端点不存在 |
| `HOTFIX_FORBIDDEN_TARGET` | 403 | 否 | 热更新目标触及大插件、RPM、内置包或安全关键 UI（不可重试） |
| `HOTFIX_HASH_MISMATCH` | 0 | 仅重试/重下 | 热更新归档 SHA-256 或字节大小与清单声明不符 |
| `HOTFIX_MANIFEST_INVALID` | 422 | 否 | 热更新清单或归档结构不合法 |
| `HOTFIX_CANCELLED` | 0 | 可重试 | 热更新下载已被用户主动取消 |
| `LIVEOPS_MAIL_ALREADY_CLAIMED` | 409 | 否 | 该邮件附件已领取，不可重复发放 |
| `LIVEOPS_MAIL_EXPIRED` | 410 | 否 | 该邮件已过期，无法领取或操作 |
| `SOCIAL_USER_BLOCKED` | 403 | 否 | 对方或当前账号已设置拉黑，无法执行该社交操作 |
| `SOCIAL_LIMIT_REACHED` | 422 | 否 | 好友数量、待处理申请或黑名单已达到上限 |
| `GACHA_POOL_CLOSED` | 410 | 否 | 当前扭蛋卡池未开放或已结束 |
| `GACHA_INSUFFICIENT_CURRENCY` | 402 | 否 | 抽卡货币、抽卡券或天井点数不足 |
| `PAYMENT_CANCELLED` | 0 | 否 | 支付流程已取消或回调超时 |
| `PAYMENT_VERIFY_FAILED` | 422 | 否 | 支付回调签名、防重放口令或票据核验失败 |
| `PAYMENT_PROVIDER_UNSUPPORTED` | 0 | 否 | 当前宿主环境或支付提供方不支持该支付动作 |

---

## 第 1 批端点详解与调用示例

### `online.routes`

- 端点 ID：`online.routes`
- 路径与方法：`GET /v1/routes`
- 所属大插件：Online / `account:auth`
- 用途：拉取当前可用的在线服务与资源下载线路清单
- 请求参数：无请求体（仅附带协议头 `X-Api-Version: 1`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `routes` | `Array<{ id, label, baseUrl, region?, priority?, healthy?, latencyMs? }>` | 可用线路列表（无分页；空数组表示暂无线路，非 `https` 项将被客户端忽略） |

- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`、`ONLINE_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/routes HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const routes = await ctx['account:auth'].routes({ remote: true })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n，遇 `429` 遵循 `Retry-After`

### `account.login`

- 端点 ID：`account.login`
- 路径与方法：`POST /v1/account/login`
- 所属大插件：Online / `account:auth`
- 用途：以账号密码经宿主保险库换取会话令牌并返回脱敏会话摘要
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `username` | `string` | 是 | — | 账号标识 |
  | `password` | `string` | 是 | — | 密码（仅经宿主保险库传输，不落盘、不写日志） |
  | `deviceId` | `string` | 是 | 客户端生成 | 设备标识 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `token` | `string` | 会话访问令牌（由宿主保险库截留持久化，不回传给调用方 JS） |
  | `refreshToken` | `string?` | 刷新令牌（可选，留存宿主保险库） |
  | `expiresAt` | `number?` | 令牌过期时间（UTC 秒；未给时为空） |
  | `account` | `{ id, displayName?, realname? }` | 脱敏账号资料 |

- 错误码：`AUTH_INVALID_CREDENTIAL`、`AUTH_LOCKED`、`RATE_LIMITED`、`PROTOCOL_VERSION_UNSUPPORTED`、`ONLINE_ENDPOINT_INVALID`、`ONLINE_VAULT_UNSUPPORTED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/login HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1

  {"username":"traveler","password":"***","deviceId":"dev-01"}
  ```

  TypeScript：
  ```ts
  const session = await ctx['account:auth'].login({ username, password, deviceId })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：非幂等，禁止自动重试；限流时向调用方透出 `retryAfterSec`

### `account.session`

- 端点 ID：`account.session`
- 路径与方法：`GET /v1/account/session`
- 所属大插件：Online / `account:auth`
- 用途：携带宿主持有令牌向服务端核验并同步当前脱敏会话信息
- 请求参数：无请求体（宿主自动向绑定 `apiOrigin` 附带 `Authorization: Bearer <token>`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `account` | `{ id, displayName?, realname? }` | 账号与脱敏实名摘要 |
  | `expiresAt` | `number?` | 过期时间（UTC 秒） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_TOKEN_REVOKED`、`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/account/session HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const session = await ctx['account:auth'].session({ remote: true })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `account.refresh`

- 端点 ID：`account.refresh`
- 路径与方法：`POST /v1/account/refresh`
- 所属大插件：Online / `account:auth`
- 用途：在宿主保险库内以 `refreshToken` 换取新会话令牌并更新过期时间
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `refreshToken` | `string` | 是 | 宿主自动读取 | 由宿主保险库注入，前端不可见；请求头附带 `Idempotency-Key` |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `token` | `string` | 新的访问令牌（留存宿主保险库） |
  | `refreshToken` | `string?` | 轮换后的刷新令牌（可选，留存宿主保险库） |
  | `expiresAt` | `number?` | 新过期时间（UTC 秒） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_TOKEN_REVOKED`、`RATE_LIMITED`、`PROTOCOL_VERSION_UNSUPPORTED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/refresh HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: refresh-20261123-001
  Authorization: Bearer ***

  {"refreshToken":"***"}
  ```

  TypeScript：
  ```ts
  const refreshed = await ctx['account:auth'].refresh()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带同一 `Idempotency-Key` 幂等，客户端同飞合并，网络异常最多自动重试 1 次（300ms 退避）

### `account.logout`

- 端点 ID：`account.logout`
- 路径与方法：`POST /v1/account/logout`
- 所属大插件：Online / `account:auth`
- 用途：通知服务端吊销当前会话并立即清空宿主保险库
- 请求参数：空 JSON 对象 `{}`（宿主自动附带 `Authorization: Bearer <token>`）
- 响应结构：空对象 `{}`；无论远端在线与否，客户端均返回 `{ authenticated: false, vaultIsolation, updatedAt }`
- 错误码：远端错误不影响本地清理
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/logout HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***

  {}
  ```

  TypeScript：
  ```ts
  const cleared = await ctx['account:auth'].logout()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等；无论离线或服务端报错均保证清空本地保险库

### `account.transfer.issue`

- 端点 ID：`account.transfer.issue`
- 路径与方法：`POST /v1/account/transfer/issue`
- 所属大插件：Online / `account:auth`
- 用途：为已登录账号签发一次性跨端引继码
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `transferPassword` | `string` | 是 | — | 用户设定的引继密码（不落盘本地） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `transferCode` | `string` | 一次性引继码 |
  | `expiresAt` | `number` | 过期时间（UTC 秒） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_LOCKED`、`RATE_LIMITED`、`ONLINE_INVALID_REQUEST`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/transfer/issue HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: transfer-20261123-001
  Authorization: Bearer ***

  {"transferPassword":"***"}
  ```

  TypeScript：
  ```ts
  const issued = await ctx['account:auth'].issueTransfer({ transferPassword })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止客户端自动重试（可由用户持同一幂等键手动重试）

### `account.transfer.redeem`

- 端点 ID：`account.transfer.redeem`
- 路径与方法：`POST /v1/account/transfer/redeem`
- 所属大插件：Online / `account:auth`
- 用途：在新设备核销引继码并换取宿主持有的新会话
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `transferCode` | `string` | 是 | — | 一次性引继码 |
  | `transferPassword` | `string` | 是 | — | 引继密码（仅经宿主传输，不落盘） |
  | `deviceId` | `string` | 是 | 客户端生成 | 新设备标识 |

- 响应结构：同 `account.login`（令牌截留于宿主保险库，仅返回脱敏会话摘要）
- 错误码：`AUTH_TRANSFER_INVALID`、`AUTH_TRANSFER_EXPIRED`、`AUTH_LOCKED`、`RATE_LIMITED`、`ONLINE_VAULT_UNSUPPORTED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/transfer/redeem HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1

  {"transferCode":"TRF-8821-XYZ","transferPassword":"***","deviceId":"dev-02"}
  ```

  TypeScript：
  ```ts
  const session = await ctx['account:auth'].redeemTransfer({ transferCode, transferPassword, deviceId })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：非幂等，禁止自动重试

### `account.realname.status`

- 端点 ID：`account.realname.status`
- 路径与方法：`GET /v1/account/realname`
- 所属大插件：Online / `account:auth`
- 用途：查询当前账号的脱敏实名核验状态
- 请求参数：无请求体（宿主自动附带 `Authorization: Bearer <token>`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `status` | `'unverified' \| 'pending' \| 'verified' \| 'rejected'` | 核验状态 |
  | `ageBracket` | `'adult' \| 'minor' \| 'unknown'`（可选） | 年龄档位 |
  | `verifiedAt` | `number?` | 核验通过时间（UTC 秒） |
  | `reason` | `string?` | 拒绝或说明文案（可选） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/account/realname HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const rn = await ctx['account:auth'].realnameStatus({ remote: true })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `account.realname.submit`

- 端点 ID：`account.realname.submit`
- 路径与方法：`POST /v1/account/realname`
- 所属大插件：Online / `account:auth`
- 用途：提交实名核验信息（姓名与证件号直传远端，不写入本地保险库与日志）
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `legalName` | `string` | 是 | — | 实名姓名（仅传输，不落盘本地） |
  | `idNumber` | `string` | 是 | — | 证件号（仅传输，不落盘本地） |
  | `idType` | `'national_id' \| 'passport' \| 'other'` | 否 | `'national_id'` | 证件类型 |

- 响应结构：同 `account.realname.status`（仅返回脱敏状态，客户端严格过滤任何额外敏感字段）
- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_REALNAME_REJECTED`、`RATE_LIMITED`、`ONLINE_INVALID_REQUEST`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/account/realname HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: realname-20261123-001
  Authorization: Bearer ***

  {"legalName":"***","idNumber":"***","idType":"national_id"}
  ```

  TypeScript：
  ```ts
  const rn = await ctx['account:auth'].submitRealname({ legalName, idNumber, idType: 'national_id' })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止客户端自动重试

---

## 第 2 批端点详解与调用示例（分发、热更新与远程签名清单）

### `online.signing-list`

- 端点 ID：`online.signing-list`
- 路径与方法：`GET /v1/trust/signing-list`
- 所属大插件：Online / `update:hotfix`
- 用途：拉取带框架根签名的官方发布者签名清单（包含发布者公钥列表、撤销名单、有效期与严格单调递增序号 `seq`）；交由独立信任页验签并原子覆盖持久化，验签不通过或 `seq` 回滚一律拒绝
- 请求参数：无请求体（公开非鉴权，绝不附加本地会话令牌；附带 `X-Api-Version: 1`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `list.format` | `1` | 官方签名清单格式版本 |
  | `list.seq` | `number` | 严格递增的清单序号（仅大于本地已存 `seq` 时才自动接受） |
  | `list.issuedAt` / `list.expiresAt` | `number` | 签发与过期时间戳（UTC 秒） |
  | `list.publishers` | `Array<{ name, publicKey, fingerprint }>` | 官方登记发布者公钥与 SHA-256 指纹表 |
  | `list.revoked` | `Array<{ fingerprint, revokedAt, reason }>` | 已撤销公钥指纹列表（撤销仅阻断后续新装载，不影响已装载单元） |
  | `alg` | `'ml-dsa-65' \| 'slh-dsa-sha2-192s' \| 'ed25519'` | 签名算法（当前默认 `'ml-dsa-65'`，离线根托底 `'slh-dsa-sha2-192s'`；`'ed25519'` 仅保留用于历史清单兼容验签） |
  | `signature` | `string` | 对应框架根公钥的 Base64 签名（编码与字节长度匹配所声明的 `alg`） |

- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`、`ONLINE_SERVER_ERROR`、`ONLINE_NOT_FOUND`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/trust/signing-list HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const sync = await ctx['update:hotfix'].syncSigningList()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n，遇 `429` 遵循 `Retry-After`

### `hotfix.manifest`

- 端点 ID：`hotfix.manifest`
- 路径与方法：`GET /v1/hotfix/manifest`
- 所属大插件：Online / `update:hotfix`
- 用途：拉取当前线路发布的四类可变单元／分发包热更新清单；客户端会在清单层直接拒绝任何企图触及大插件、RPM 或内置包的条目（`HOTFIX_FORBIDDEN_TARGET`），并在 `boot:settled` 阶段仅做检查展示而不静默下载大包
- 请求参数：无请求体（公开非鉴权，附带 `X-Api-Version: 1`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `format` | `1` | 清单格式版本 |
  | `releaseId` | `string` | 本次热更新批次标识 |
  | `publishedAt` | `number` | 发布时间戳（UTC 毫秒） |
  | `minFrameworkBuild` | `string?` | 建议最低框架构建号（可选） |
  | `packages` | `Array<{ id, version, name, kind, format, url, sha256, size?, required?, notes? }>` | 可更新包列表；`kind` 仅允许 `datapack` / `resourcepack` / `plugin` / `mod` / `bundle`，`format` 仅允许 `zip`，`sha256` 必为 `sha256:<64位小写hex>` |

- 错误码：`HOTFIX_MANIFEST_INVALID`、`HOTFIX_FORBIDDEN_TARGET`、`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/hotfix/manifest HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const status = await ctx['update:hotfix'].check()
  const applied = await ctx['update:hotfix'].apply()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `hotfix.artifact`

- 端点 ID：`hotfix.artifact`
- 路径与方法：`GET <manifest 校验后的制品地址>`
- 所属大插件：Online / `update:hotfix`
- 用途：按包流式下载热更新 ZIP 归档（默认并发 3 槽位），下载期间绝不附加会话令牌、禁用自动重定向并强制单包体积上限（1 GiB）；Tauri 端流式写盘至 `packs-staging/hotfix-<token>.zip.part` 校验 SHA-256 通过后原子改名发布至 `packs/` 并登记不透明句柄，网页端在独立信任页源内流式下载验哈希；落盘后逐文件二次校验归档路径与 `pack.json` 绝不触及大插件／RPM／内置包／SUI，最后交由 `KernelControl.load()` 装载
- 请求参数：无请求体（公开非鉴权，`Accept: application/zip, application/octet-stream`，`X-Api-Version: 1`）
- 响应结构：二进制 ZIP 字节流（可选返回 `Content-Length` 与 `Last-Modified` 响应头，用于进度估算与来源记录）
- 错误码：`HOTFIX_HASH_MISMATCH`、`HOTFIX_FORBIDDEN_TARGET`、`HOTFIX_MANIFEST_INVALID`、`HOTFIX_CANCELLED`、`ONLINE_ENDPOINT_INVALID`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  GET /packs/story-ep2-1.1.0.zip HTTP/1.1
  Host: api.example.invalid
  Accept: application/zip, application/octet-stream
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const result = await ctx['update:hotfix'].apply({ ids: ['demo.story-ep2'] })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：下载流由任务槽手动重试（`retry`）或两击重下（`redownload`）控制，取消或校验失败立即清理暂存文件

---

## 第 3 批端点详解与调用示例（活动日程、公告邮箱与社交）

### `liveops.schedule`

- 端点 ID：`liveops.schedule`
- 路径与方法：`GET /v1/liveops/schedule`
- 所属大插件：Online / `liveops:schedule`
- 用途：拉取服务端公布的限时活动日程列表
- 请求参数：无请求体（公开非鉴权，附带 `X-Api-Version: 1`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `events` | `Array<{ id, title, kind?, summary?, startAt, endAt, bannerUrl?, unitId?, tags? }>` | 活动列表；客户端按当前时间自动计算 `upcoming` / `active` / `ended` 并校验 `bannerUrl` 协议 |

- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`、`ONLINE_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/liveops/schedule HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const snap = await ctx['liveops:schedule'].refresh()
  const active = await ctx['liveops:schedule'].activeEvents()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `liveops.announcements`

- 端点 ID：`liveops.announcements`
- 路径与方法：`GET /v1/liveops/announcements`
- 所属大插件：Online / `liveops:schedule`
- 用途：拉取运营公告列表
- 请求参数：无请求体（公开非鉴权，附带 `X-Api-Version: 1`）
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `announcements` | `Array<{ id, title, body, category?, publishedAt, pinned?, url?, read? }>` | 公告列表（置顶优先，客户端保留本地已读标记） |

- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_TIMEOUT`、`ONLINE_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/liveops/announcements HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const unread = await ctx['liveops:schedule'].announcements({ unreadOnly: true })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `liveops.mail.list`

- 端点 ID：`liveops.mail.list`
- 路径与方法：`GET /v1/liveops/mail`
- 所属大插件：Online / `liveops:mail`
- 用途：分页拉取当前已登录账号的收件箱列表与附件摘要
- 请求参数（Query）：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `cursor` | `string` | 否 | — | 分页游标 |
  | `limit` | `number` | 否 | 服务端默认 | 单页最大条数（1–100） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `items` | `Array<{ mailId, title, body, sender?, sentAt, expiresAt?, read, claimed, attachments }>` | 邮件列表 |
  | `total` | `number?` | 总数 |
  | `nextCursor` | `string?` | 下一页游标（无更多时省略） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_TOKEN_REVOKED`、`RATE_LIMITED`、`PROTOCOL_VERSION_UNSUPPORTED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/liveops/mail?limit=20 HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const page = await ctx['liveops:mail'].refresh({ limit: 20 })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `liveops.mail.read`

- 端点 ID：`liveops.mail.read`
- 路径与方法：`POST /v1/liveops/mail/read`
- 所属大插件：Online / `liveops:mail`
- 用途：将指定邮件标记为已读
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `mailIds` | `string[]` | 是 | — | 待标记为已读的邮件 ID 列表 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `readIds` | `string[]` | 已确认标记为已读的邮件 ID |

- 错误码：`AUTH_TOKEN_EXPIRED`、`LIVEOPS_MAIL_EXPIRED`、`ONLINE_INVALID_REQUEST`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/liveops/mail/read HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: mail-read-001
  Authorization: Bearer ***

  {"mailIds":["m-1"]}
  ```

  TypeScript：
  ```ts
  const mail = await ctx['liveops:mail'].markRead(['m-1'])
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：带 `Idempotency-Key` 幂等，网络异常最多自动重试 1 次（300ms 退避）

### `liveops.mail.claim`

- 端点 ID：`liveops.mail.claim`
- 路径与方法：`POST /v1/liveops/mail/claim`
- 所属大插件：Online / `liveops:mail`
- 用途：以幂等请求键领取单封邮件或全部未领邮件的附件，返回服务端确认回执（不改写单机 Save）
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `mailId` | `string` | 与 `claimAll` 二选一 | — | 单封领取目标邮件 ID |
  | `claimAll` | `boolean` | 与 `mailId` 二选一 | `false` | 是否一键领取全部可领邮件 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `claimedIds` | `string[]` | 本次实际领取成功的邮件 ID |
  | `attachments` | `Array<{ itemId, kind, amount, label? }>` | 本次发放确认的附件汇总 |
  | `alreadyClaimed` | `string[]?` | 已领过的邮件 ID（可选） |
  | `serverReceiptId` | `string?` | 服务端发奖回执流水号（可选） |

- 错误码：`LIVEOPS_MAIL_ALREADY_CLAIMED`、`LIVEOPS_MAIL_EXPIRED`、`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/liveops/mail/claim HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: mail-claim-m1-001
  Authorization: Bearer ***

  {"mailId":"m-1"}
  ```

  TypeScript：
  ```ts
  const receipt = await ctx['liveops:mail'].claim('m-1')
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key` 且同飞合并不并发重放；禁止客户端自动重试

### `liveops.mail.delete`

- 端点 ID：`liveops.mail.delete`
- 路径与方法：`POST /v1/liveops/mail/delete`
- 所属大插件：Online / `liveops:mail`
- 用途：清理已读且无未领附件的邮件
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `deleteRead` | `boolean` | 否 | `true` | 清理全部已读无未领邮件 |
  | `mailIds` | `string[]` | 否 | — | 可选限定清理的邮件 ID |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `deletedIds` | `string[]` | 服务端确认已删除的邮件 ID |
  | `total` | `number?` | 剩余总邮件数 |

- 错误码：`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/liveops/mail/delete HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: mail-delete-001
  Authorization: Bearer ***

  {"deleteRead":true}
  ```

  TypeScript：
  ```ts
  const snap = await ctx['liveops:mail'].deleteRead()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key` 幂等，网络异常最多自动重试 1 次

### `social.profile.get`

- 端点 ID：`social.profile.get`
- 路径与方法：`GET /v1/social/profile`
- 所属大插件：Online / `social:profile`
- 用途：获取当前账号或指定玩家的公开名片与助战槽位配置
- 请求参数（Query）：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `accountId` | `string` | 否 | 当前登录账号 | 目标玩家账号标识（省略时查本人名片） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `profile` | `{ accountId, displayName, bio?, avatarUrl?, rank?, updatedAt, supports }` | 公开名片摘要（不含令牌或实名信息） |

- 错误码：`AUTH_TOKEN_EXPIRED`、`ONLINE_NOT_FOUND`、`SOCIAL_USER_BLOCKED`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/social/profile HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const mine = await ctx['social:profile'].refresh()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `social.profile.update`

- 端点 ID：`social.profile.update`
- 路径与方法：`POST /v1/social/profile`
- 所属大插件：Online / `social:profile`
- 用途：更新当前账号的公开昵称、简介、头像 URL 或助战编成槽位
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `displayName` | `string` | 否 | — | 公开昵称 |
  | `bio` | `string` | 否 | — | 个人简介（最多 300 字符） |
  | `avatarUrl` | `string` | 否 | — | 公开头像地址 |
  | `supports` | `Array<{ slotIndex, unitId, label?, power? }>` | 否 | — | 助战编成槽位列表 |

- 响应结构：同 `social.profile.get` 返回更新后的 `profile`
- 错误码：`AUTH_TOKEN_EXPIRED`、`ONLINE_INVALID_REQUEST`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/social/profile HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: profile-upd-001
  Authorization: Bearer ***

  {"bio":"欢迎借用助战","supports":[{"slotIndex":0,"unitId":"demo.hero","label":"主力"}]}
  ```

  TypeScript：
  ```ts
  const updated = await ctx['social:profile'].updateProfile({ bio: '欢迎借用助战' })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

---

### `social.friends.list`

- 端点 ID：`social.friends.list`
- 路径与方法：`GET /v1/social/friends`
- 所属大插件：Online / `social:friends`
- 用途：拉取好友列表、待处理好友申请（收到／发出）与黑名单
- 请求参数（Query）：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `cursor` | `string` | 否 | — | 分页游标 |
  | `limit` | `number` | 否 | 服务端默认 | 单页最大条数 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `friends` | `SocialFriendEntry[]` | 好友公开摘要与助战列表 |
  | `incoming` / `outgoing` | `SocialFriendRequest[]` | 收到／发出的待处理申请 |
  | `blocked` | `SocialBlockedEntry[]` | 黑名单列表 |
  | `nextCursor` | `string?` | 下一页游标 |

- 错误码：`AUTH_TOKEN_EXPIRED`、`AUTH_TOKEN_REVOKED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/social/friends HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const snap = await ctx['social:friends'].refresh()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n

### `social.friends.search`

- 端点 ID：`social.friends.search`
- 路径与方法：`GET /v1/social/friends/search`
- 所属大插件：Online / `social:friends`
- 用途：按关键词搜索可添加好友的玩家公开名片
- 请求参数（Query）：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `q` | `string` | 是 | — | 搜索关键词（1–64 字符） |
  | `limit` | `number` | 否 | `20` | 最大返回条数（1–50） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `results` | `SocialProfile[]` | 匹配的公开玩家名片列表 |

- 错误码：`AUTH_TOKEN_EXPIRED`、`ONLINE_INVALID_REQUEST`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/social/friends/search?q=traveler&limit=10 HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  Authorization: Bearer ***
  ```

  TypeScript：
  ```ts
  const matches = await ctx['social:friends'].search('traveler', 10)
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，最多自动重试 1 次（300ms 退避）

### `social.friends.request`

- 端点 ID：`social.friends.request`
- 路径与方法：`POST /v1/social/friends/request`
- 所属大插件：Online / `social:friends`
- 用途：向目标玩家发起好友申请
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `targetAccountId` | `string` | 是 | — | 目标账号标识 |
  | `message` | `string` | 否 | — | 附言（最多 200 字符） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `request` | `{ requestId, direction: 'outgoing', accountId, displayName, message?, createdAt }` | 新建的外发申请记录 |

- 错误码：`SOCIAL_USER_BLOCKED`、`SOCIAL_LIMIT_REACHED`、`ONLINE_CONFLICT`、`AUTH_TOKEN_EXPIRED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/social/friends/request HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: friend-req-001
  Authorization: Bearer ***

  {"targetAccountId":"u_2002","message":"你好"}
  ```

  TypeScript：
  ```ts
  const sent = await ctx['social:friends'].sendRequest({ targetAccountId: 'u_2002', message: '你好' })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

---

### `social.friends.respond`

- 端点 ID：`social.friends.respond`
- 路径与方法：`POST /v1/social/friends/respond`
- 所属大插件：Online / `social:friends`
- 用途：接受、拒绝收到的好友申请或撤回发出的好友申请
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `requestId` | `string` | 是 | — | 申请记录标识 |
  | `action` | `'accept' \| 'reject' \| 'cancel'` | 是 | — | 处理动作 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `friend` | `SocialFriendEntry?` | 仅 `action === 'accept'` 时返回新好友信息 |

- 错误码：`SOCIAL_LIMIT_REACHED`、`ONLINE_NOT_FOUND`、`AUTH_TOKEN_EXPIRED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/social/friends/respond HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: friend-resp-001
  Authorization: Bearer ***

  {"requestId":"req-1","action":"accept"}
  ```

  TypeScript：
  ```ts
  const snap = await ctx['social:friends'].respondRequest({ requestId: 'req-1', action: 'accept' })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

---

### `social.friends.remove`

- 端点 ID：`social.friends.remove`
- 路径与方法：`POST /v1/social/friends/remove`
- 所属大插件：Online / `social:friends`
- 用途：移除现有好友关系
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `targetAccountId` | `string` | 是 | — | 目标好友账号标识 |

- 响应结构：`{ "removed": true }`
- 错误码：`ONLINE_NOT_FOUND`、`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/social/friends/remove HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: friend-del-001
  Authorization: Bearer ***

  {"targetAccountId":"u_2002"}
  ```

  TypeScript：
  ```ts
  await ctx['social:friends'].removeFriend('u_2002')
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

---

### `social.friends.block`

- 端点 ID：`social.friends.block`
- 路径与方法：`POST /v1/social/friends/block`
- 所属大插件：Online / `social:friends`
- 用途：将玩家加入黑名单（同时清理好友与申请）或解除拉黑
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `action` | `'block' \| 'unblock'` | 是 | — | 拉黑或解除拉黑 |
  | `targetAccountId` | `string` | 是 | — | 目标账号标识 |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `blockedEntry` | `SocialBlockedEntry?` | 拉黑时返回记录 |

- 错误码：`SOCIAL_LIMIT_REACHED`、`AUTH_TOKEN_EXPIRED`、`ONLINE_INVALID_REQUEST`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/social/friends/block HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: friend-block-001
  Authorization: Bearer ***

  {"action":"block","targetAccountId":"u_9001"}
  ```

  TypeScript：
  ```ts
  await ctx['social:friends'].block({ targetAccountId: 'u_9001' })
  await ctx['social:friends'].unblock('u_9001')
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

---

## 第 4 批端点详解与调用示例

### `gacha.pools`

- 端点 ID：`gacha.pools`
- 路径与方法：`GET /v1/gacha/pools`
- 所属大插件：Online / `gacha:pools`
- 用途：公开拉取可用扭蛋卡池清单、概率公示与天井兑换目录（不附带令牌）
- 响应结构：`{ pools: GachaPoolEntry[] }`
- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`、`ONLINE_SERVER_ERROR`
- HTTP / TypeScript 调用示例：

  ```http
  GET /v1/gacha/pools HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  ```ts
  const snap = await gachaPools.refresh()
  ```

- 幂等与重试：幂等，网络或限流异常最多自动重试 2 次；指数退避 300ms

### `gacha.draw`

- 端点 ID：`gacha.draw`
- 路径与方法：`POST /v1/gacha/draw`
- 所属大插件：Online / `gacha:draw`
- 用途：经受限鉴权代理执行 1 连或 10 连服务端抽卡（绝不自动改写本地存档）
- 请求参数：`{ poolId: string, count: 1 | 10, currency?: string }` + `Idempotency-Key`
- 响应结构：`{ draws: GachaPullItem[], pity: GachaPitySummary, serverReceiptId?: string, drawnAt?: number }`
- 错误码：`GACHA_POOL_CLOSED`、`GACHA_INSUFFICIENT_CURRENCY`、`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`
- HTTP / TypeScript 调用示例：

  ```http
  POST /v1/gacha/draw HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: gacha-draw-p1-001
  Authorization: Bearer ***

  {"poolId":"pool-anniv","count":10}
  ```

  ```ts
  const result = await gachaDraw.draw({ poolId: 'pool-anniv', count: 10 })
  ```

- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

### `gacha.exchange`

- 端点 ID：`gacha.exchange`
- 路径与方法：`POST /v1/gacha/exchange`
- 所属大插件：Online / `gacha:draw`
- 用途：消耗卡池天井点数兑换指定保底奖励
- 请求参数：`{ poolId: string, itemId: string, quantity?: number }` + `Idempotency-Key`
- 响应结构：`{ remainingSparkPt: number, serverReceiptId?: string, redeemedAt?: number }`
- 错误码：`GACHA_POOL_CLOSED`、`GACHA_INSUFFICIENT_CURRENCY`、`ONLINE_CONFLICT`、`AUTH_TOKEN_EXPIRED`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

### `gacha.history`

- 端点 ID：`gacha.history`
- 路径与方法：`GET /v1/gacha/history`
- 所属大插件：Online / `gacha:draw`
- 用途：分页读取服务端抽卡与天井兑换记录（支持 `poolId`、`cursor`、`limit`）
- 响应结构：`{ items: GachaHistoryEntry[], nextCursor?: string }`
- 错误码：`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 幂等与重试：幂等，最多自动重试 2 次

### `payment.products`

- 端点 ID：`payment.products`
- 路径与方法：`GET /v1/payment/products`
- 所属大插件：Online / `payment:catalog`
- 用途：公开拉取商城在售商品清单与限购说明（不附带令牌）
- 响应结构：`{ products: PaymentProduct[] }`
- 错误码：`PROTOCOL_VERSION_UNSUPPORTED`、`RATE_LIMITED`、`ONLINE_OFFLINE`
- 幂等与重试：幂等，最多自动重试 2 次

### `payment.balance`

- 端点 ID：`payment.balance`
- 路径与方法：`GET /v1/payment/balance`
- 所属大插件：Online / `payment:catalog`
- 用途：经 `host.online.payment.request` 读取服务端记账的在线货币余额清单
- 响应结构：`{ balances: PaymentBalanceEntry[] }`
- 错误码：`AUTH_TOKEN_EXPIRED`、`ONLINE_VAULT_UNSUPPORTED`、`RATE_LIMITED`
- 幂等与重试：幂等，最多自动重试 2 次

### `payment.order.create`

- 端点 ID：`payment.order.create`
- 路径与方法：`POST /v1/payment/orders`
- 所属大插件：Online / `payment:orders`
- 用途：创建支付订单；服务端可选返回一次性 `callbackSecret`／`providerToken`，由宿主保险库当场截留，绝不透传至前端 JS
- 请求参数：`{ productId: string, quantity?: number }` + `Idempotency-Key`
- 响应结构：`{ order: PaymentOrderSummary }`（高敏密钥字段在隔离边界内剥离）
- 错误码：`AUTH_REALNAME_REQUIRED`、`ONLINE_CONFLICT`、`ONLINE_VAULT_UNSUPPORTED`、`PAYMENT_PROVIDER_UNSUPPORTED`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

### `payment.order.status`

- 端点 ID：`payment.order.status`
- 路径与方法：`GET /v1/payment/orders/status`
- 所属大插件：Online / `payment:orders`
- 用途：按 `orderId` 同步指定订单的最新支付状态与最新货币余额
- 响应结构：`{ order: PaymentOrderSummary, balances?: PaymentBalanceEntry[] }`
- 错误码：`ONLINE_NOT_FOUND`、`AUTH_TOKEN_EXPIRED`、`RATE_LIMITED`
- 幂等与重试：幂等，最多自动重试 2 次

### `payment.order.verify`

- 端点 ID：`payment.order.verify`
- 路径与方法：`POST /v1/payment/orders/verify`
- 所属大插件：Online / `payment:orders`
- 用途：提交支付回调核验并完成发奖入账（通常由 Rust 回环监听或独立信任源验签后直连触发）
- 请求参数：`{ orderId: string, callbackId?, callbackNonce?, callbackPayload? }` + `Idempotency-Key`
- 响应结构：`{ order: PaymentOrderSummary, balances?: PaymentBalanceEntry[] }`（剥离 `receiptRaw`／`providerSignature` 等字段）
- 错误码：`PAYMENT_VERIFY_FAILED`、`PAYMENT_CANCELLED`、`AUTH_TOKEN_EXPIRED`、`ONLINE_CONFLICT`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试

### `payment.order.cancel`

- 端点 ID：`payment.order.cancel`
- 路径与方法：`POST /v1/payment/orders/cancel`
- 所属大插件：Online / `payment:orders`
- 用途：撤销待支付订单并中止本地宿主回调监听
- 请求参数：`{ orderId: string }` + `Idempotency-Key`
- 响应结构：`{ order: PaymentOrderSummary }`
- 错误码：`ONLINE_CONFLICT`、`ONLINE_NOT_FOUND`、`PAYMENT_CANCELLED`、`AUTH_TOKEN_EXPIRED`
- 幂等与重试：携带 `Idempotency-Key`，禁止自动重试
