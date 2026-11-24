# Online 大插件（`online@1`）接口与通用开放 REST/JSON v1 协议规范

`Online` 是 Weftale · 织叙的在线与运营根插件（契约 `online@1`）。第 1 批实现通用开放 REST/JSON v1 协议底座、宿主持有凭据保险库与账号认证子域；第 2 批实现分发与热更新（`update:hotfix`、`update:on-progress`、远程签名清单同步、流式下载与下载浮层、以及严禁触及大插件／RPM 的硬边界），并在离线或未配置线路时保证单机功能平稳可用。

## 机制插槽 vs 实现位对照表

| 类别 | 名称 | 保护档位 | 形态 / 约束 | 职责与扩展边界 |
| --- | --- | --- | --- | --- |
| 对外服务 | `account:auth` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`session`、`realnameStatus`、`routes`、`activeRoute`；管理：`login`、`logout`、`refresh`、`issueTransfer`、`redeemTransfer`、`submitRealname`、`selectRoute` | 只读方法仅返回脱敏会话／实名／线路摘要，绝不泄露令牌或密码；管理方法仅内置外壳与根插件可调，扩展单元调用一律经 Guard 拦截拒绝。 |
| 对外服务 | `update:hotfix` | 写边 `closed`；调用策略 `public`（读方法 `public`，管理方法 `closed`） | 只读：`status`、`manifest`、`tasks`；管理：`check`、`apply`、`cancel`、`retry`、`redownload`、`verify`、`syncSigningList` | 仅允许更新四类可变单元（`datapack` / `resourcepack` / `plugin` / `mod`）与分发包（`bundle`），经清单与归档双重硬守卫严禁触及大插件、RPM、内置包或安全关键 UI；所有归档经 SHA-256 核验后统一交由 `KernelControl.load()` 装载。 |
| 机制插槽 | `online:resolve-endpoint` | `trusted` | `before` / `after` / `replace` | 允许受信插件改写端点的 `baseUrl`、`path`、非敏感自定义头或超时；`Authorization`、`Cookie`、`Host`、`X-Api-Version`、`Idempotency-Key`、`Adv-Caller-Token` 等保留或敏感头会被强制剥离。 |
| 通知型插槽 | `account:on-login` | 只读订阅 | 事件类型：`login` / `refresh` / `logout` / `transfer-redeem` / `realname-updated` | 仅广播脱敏后的 `AccountSessionSummary` 与时间戳，绝不携带任何凭据或令牌原文。 |
| 通知型插槽 | `update:on-progress` | 只读订阅 | 载荷：`{ status: HotfixStatusSnapshot, at: number }` | 实时广播热更新检查、并发槽位下载速率／字节进度、哈希校验、安全边界拒绝与准入安装状态，驱动下载浮层与吸底总进度栏。 |
| 实现位 | `net:transport@1` | `trusted` | `single`、`onUnload: fallback`、`default: builtin`、`selectPolicy: never` | 默认 `builtin` 经宿主持有凭据保险库执行（Tauri 走 Rust `ureq` + 原子文件保险库 + `packs-staging/` 流式下载落盘，网页走独立信任页源隔离 IndexedDB + 流式 `fetch`，缺失时如实报 `ONLINE_VAULT_UNSUPPORTED`）；第三方适配器由用户在独立设置中手动选用，卸载自动回落内置且绝不触及内置保险库令牌。 |

## 凭据隔离与安全边界

- **Tauri 端（`host-native`）**：令牌原子写入应用本地数据目录 `online-vault.json`（Unix 0600 权限、防符号链接、跨进程文件锁），所有路由固定 `Callers::TrustFrame` 仅信任页独立源可达，出站 HTTPS 由 Rust `ureq` 完成并禁用自动重定向、绑定 `apiOrigin`、release 构建禁止明文 `http://`；令牌原文永不进入任何 WebView JS。
- **网页端（`isolated-origin` / `unsupported`）**：令牌仅存于独立信任页源的专属 IndexedDB（`adv-online-vault`），请求自独立源发起且 `redirect: 'manual'`、`credentials: 'omit'`；若当前环境无受隔离宿主保险库，按 R2 如实报 `ONLINE_VAULT_UNSUPPORTED`，绝不落盘主壳同源 `localStorage`。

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
  | `alg` | `'ed25519'` | 签名算法 |
  | `signature` | `string` | 对应框架根公钥的 Base64 Ed25519 签名 |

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
