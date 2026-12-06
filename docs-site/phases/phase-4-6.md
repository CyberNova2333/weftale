---
title: Phase 4–6 平台、在线与创作
description: 进度进阶、平台适配、在线运营与创作后台的交付范围、出口条件与尚未实现的部分。
---

# Phase 4–6：平台、在线与创作

Phase 4–6 覆盖框架从「单机可玩」走向「多端、在线、可创作」的后续能力。三个阶段的共同点是：它们都建立在前面阶段的稳定契约之上，且都涉及框架之外的环境或服务，因此不能靠单机测试替代真实环境验收。

**状态：Phase 4 为实现中（Phase 4 已落地 Save 完整孤儿 GC、云存档宿主契约／离线同步队列／三路冲突裁决／跨端 `SaveBundle` 互导／云端孤儿删除传播、`DB_VERSION = 5` 自动与快速存档槽、宿主后端持久化、统一剧情输入与六项多指手势、`input:scheme@1`、全玩法控件级皮肤覆盖、性能分级、减少动态效果及应用级离线模式）；Phase 5 为已完成（全部四批 `online@1` 底座、开放 REST/JSON v1 协议、宿主持有凭据保险库与受限鉴权代理、`account:auth`、`update:hotfix`、`liveops:*`、`social:*`、扭蛋 `gacha:*` 及支付 `payment:*` 均已通过双端及四端原生验收）；Phase 6 为已完成（`Author` 全部四批创作与运营工坊已通过浏览器与四端原生验收，仅随 `editor` 构建分发，可选第三方扩展视图与埋点接收实现位保持默认空缺）。**

已有可用的基础接口包括：Save 的槽位、旗标归属与 `progress:stats` 已读集合（Phase 1），Platform 的 `host:backend@1` 宿主后端实现位（Phase 0），以及 Author 的 `editor:doc` 文档模型（Phase 1）。本阶段新增的是云存档实现、周目继承、孤儿 GC 完整版、输入路由、性能分级与无障碍等扩展能力；首批剧情输入已接入 `input:route`。舞台从 `perf:tier.current()` 读取本次运行的画质档位。首批无障碍服务提供系统「减少动态效果」偏好。这些基础接口不构成后续阶段的完成证据。

## Phase 4：进度进阶与平台适配

### 目标与非目标

**目标**

- 让同一份存档在网页与 Tauri 之间互通，并提供云存档后端契约。
- 完成周目继承与进度统计，使跨周目数据有明确归属。
- 落地孤儿 GC 完整版：提示 UI、清理器与用户配置，且在 `boot:settled` 后运行、不阻塞首帧。
- 补齐全平台宿主与输入路由，支持键盘、指针、触摸与手柄等输入来源。
- 提供性能分级与画质档位，让低配设备自动降级而不改变游戏逻辑。
- 提供无障碍与离线模式。

**非目标**

- 不在本阶段实现账号体系与在线同步服务本身；云存档只定义宿主侧契约与本地队列。
- 不实现运营后台与埋点分析。
- 不改变 Phase 0–3 已登记的接口语义；需要变更时先登记新版本。

### 覆盖的大插件

| 大插件 | 职责 |
| :--- | :--- |
| Save | 云存档、周目继承、进度统计、孤儿 GC 完整版 |
| Platform | 多端宿主、输入路由、性能分级、无障碍、离线模式 |

### 交付内容清单

| 交付 | 大插件 | 关键接口或产物 | 状态 |
| :--- | :--- | :--- | :---: |
| 云存档与跨端同步 | Save | `save:cloud`／`save:cloud@1`、IndexedDB `DB_VERSION = 5`（在 `DB_VERSION = 4` 云同步仓库基础上新增 `'autoSaveConfig'`）、离线队列、三路冲突裁决、跨端 `SaveBundle` 互导与云端孤儿删除传播 | 已完成 |
| 自动与快速存档槽 | Save／ScriptPlay／外壳 | 轮转 10 自动槽（`auto-01`–`auto-10`，只读自动页签、状态指纹去重、不参与云同步）与 6 快速槽（`quick-01`–`quick-06`、`F5`/`F9`／工具栏快存快读）；两类均可作周目继承源，均不可作继承目标 | 已完成 |
| 全玩法控件级皮肤覆盖 | Platform／外壳 | `ui:skins` 覆盖 `core:battle`、`core:explore`、`core:growth`、`core:gallery`、`core:quests`、`core:shop`、存读档、设置与在线弹窗 | 已完成（软件覆盖与双端契约已通过；实体质感与真机终验持续跟进） |
| 周目继承与进度统计 | Save | `save:inheritance`、`save:slots` 与 `progress:stats` | 已完成 |
| 孤儿 GC 完整版 | Save | 扫描、提示 UI、清理器、用户配置 | 已完成 |
| 多端宿主与输入 | Platform | `host:backend@1` 已补齐严格本机持久化与独立设置「宿主与平台」切换（不开放数据包自动声明）、Linux WebDriver 自动化与 Android ≥ 109 原生回归已通过；`input:route` 与 `input:scheme@1` 已完整覆盖剧情推进、选项确认、剧情改键、标准手柄、六项剧情多指手势（双指轻点返回、双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP）与第三方输入方案切换。以上全部实现均已通过网页与四个原生宿主共享契约（Android 14 模拟器另完成自动化 CDP 实景多指验证）；剩余实体手柄、Android 物理真机人手触控、macOS 稳定 WebGL 设备 Pixi 复验与 iOS 真机验收 | 实现中 |
| 首批性能分级 | Platform、Stage | `perf:tier.current()`，内置剧情与战斗舞台按档位播放镜头震动 | 已完成 |
| 首批无障碍 | Platform、Stage | `a11y:reduced-motion.current()`，剧情和战斗舞台跟随系统减少镜头抖动 | 已完成 |
| 应用级离线模式 | Platform | 双源准备后断网冷启动，原生安装后可离线玩内置故事、装包和存读档；实际断网专项与真实 WebView 云队列续传（模拟网络传输）已在网页及 Linux、Windows 11、Android 14、macOS 15.8.3 验收 | 已完成 |

### 出口条件

- [x] 同一份存档在网页与 Tauri 两端可互通，冲突时可判定。
- [x] 低档自动省去内置镜头震动偏移。两档重放同一剧情和战斗，分支、结算、随机状态与存档读回一致。
- [ ] Tauri 全平台产物通过契约测试。
- [x] 孤儿 GC 在 `boot:settled` 触发，不阻塞首帧。
- [x] 用户可以关闭孤儿 GC 提示，关闭后不再提醒。
- [x] 内置剧情的推进、选项确认与返回共用一套键盘、鼠标和单指点按规则。
- [x] 标准手柄在网页与四个原生宿主上通过受控按键契约，覆盖选项焦点、确认、返回、长按及信任页隔离。实体设备单独验收。
- [x] 剧情键盘的 3 项改键契约在网页与四个原生宿主均通过。Windows 11、Android 14 模拟器和 macOS 15.8.3 的打包应用另通过保存、退出进程、重开和恢复默认的验收。
- [x] 双指轻点返回的 4 项共享契约在网页与四个原生宿主（Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView）均通过；Edge 双源网页与 Android 14 模拟器打包应用另以自动化多指输入验证剧情、分支与独立信任页隔离。Android 物理真机与人手触控单独记账并保留待验。
- [x] 第三方输入方案实现位 `input:scheme@1` 首批 4 项共享契约（及 3 项剧情键盘回归）在网页与四个原生宿主（Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView）均通过，覆盖注册不抢占、Guard 权限拦截、信号冻结与目标动作清洗、异常退化、Esc 与返回按钮保底、独立设置切换与重启持久化恢复、卸载回落恢复剧情键盘与再装载自动恢复，以及编辑区／非剧情／独立信任页隔离。
- [x] 宿主后端实现位 `host:backend@1` 选择持久化与独立设置「宿主与平台」切换的 3 项新增共享契约（及 `host-switch.test.ts` 7 项、`platform.test.ts` 9 项，共 19 项）在网页与四个原生宿主（Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView）均通过，覆盖「用户显式选择 ＞ 能力档位匹配 ＞ 内置默认」、不开放数据包声明、显式锁定内置压过能力档匹配、卸载回落内置（不被其他能力档后端顶替）与再装载自动恢复、严格本机持久化跨重启恢复，以及 Guard 拒绝扩展调用 `select`／`restore`。
- [x] 剧情多指手势扩展（双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP）的 3 项新增共享契约（及 `two-finger-tap.test.ts` 4 项、`input-scheme.test.ts` 4 项，共 11 项）在网页与四个原生宿主（Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView）均通过，Android 14 模拟器打包应用另以自动化 CDP 多指输入在内置短篇实景通过全部五项手势、双指轻点关闭与捏合缩放拒收；物理真机人手触控单独记账并保留待验。

### 尚未完成与风险

| 项目 | 说明 |
| :--- | :--- |
| 云存档的服务边界 | 文档只描述宿主契约与同步语义；具体服务端点与部署配置不进入本站。 |
| 孤儿 GC 与存档安全 | 清理必须只针对已标记孤儿，不得因单元缺失删除用户进度。 |
| 平台矩阵 | Linux 与 Android 14 已跑通原生契约。macOS 调试窗口已运行完整套件，上批完整契约有两项 Pixi 失败，本批减少动态效果专项另有一项 Pixi 失败。iOS、实体触控和手柄待验。详见[当前状态与测试](/phases/status) |
| 性能分级的判定依据 | 取 15 个连续前台帧间隔的中位数，达到 40 毫秒进入低档。样本不足时使用标准画面。 |

## Phase 5：在线与运营

### 目标与非目标

**目标**

- 提供账号、登录、引继与实名的宿主侧契约。
- 让资源可热更新，同时保证热更新**不能**更新大插件与 RPM。
- 提供社交、活动日程、扭蛋与支付、邮件与公告的接口面。
- 让支付与敏感凭据停留在宿主侧，不进入 WebView。

**非目标**

- 不把任何服务端实现、密钥或运营配置写进框架仓库。
- 不让热更新绕过签名、guard 或 RPM 校验。
- 不在本阶段实现创作工具与后台界面。

### 覆盖的大插件

| 大插件 | 职责 |
| :--- | :--- |
| Online | 账号、热更新、社交、活动、扭蛋与支付、邮件与公告 |

### 交付内容清单

| 交付 | 关键接口或产物 | 状态 |
| :--- | :--- | :---: |
| 账号、登录、引继与实名（第 1 批底座） | `online@1`、`account:auth`、`account:on-login`、`online:resolve-endpoint`、`net:transport@1`、开放 REST/JSON v1 协议、集中错误码、宿主持有凭据保险库（Tauri Rust `online-vault.json` + `ureq` 与网页独立信任源 IndexedDB）、顶栏线路胶囊及独立设置「下载线路」「账号」 | 已完成 |
| 资源分发与热更新（第 2 批） | `update:hotfix`、`update:on-progress`、远程签名清单同步（`GET /v1/trust/signing-list`）、流式暂存下载（Tauri Rust `host.online.download.*` 与网页独立信任源流式下载）、清单与归档双重禁改大插件／RPM 硬守卫、下载浮层与吸底总进度栏 | 已完成 |
| 活动与日程（第 3 批） | `liveops:schedule`（公开活动时间窗与公告排序） | 已完成 |
| 邮件与公告（第 3 批） | `liveops:mail`、`liveops:on-event`、受限鉴权代理 `host.online.authed`（绝不改动单机 Save） | 已完成 |
| 社交（第 3 批） | `social:friends`、`social:profile`、`social:on-update` 与顶栏在线中心三页签界面 | 已完成 |
| 扭蛋与支付（第 4 批） | `gacha:pools`、`gacha:draw`、`gacha:resolve-pool`、`gacha:on-result`、`gacha:rng@1`、`payment:catalog`、`payment:orders`、`payment:on-order`、`payment:provider@1`、支付专属路由 `host.online.payment.*`、Rust 本地回环／独立信任源 HMAC-SHA256 回调核验、顶栏「扭蛋」「商城」弹窗及设置单选切换 | 已完成 |

### 出口条件

- [x] 账号可以登录，并能完成一次引继流程（`account:auth` 登录、会话恢复、刷新、退出、一次性引继码签发／核销与实名状态查询／提交已在网页与四个原生宿主通过共享契约，令牌原文由宿主凭据保险库隔离持有，不进入外壳或扩展 realm）。
- [x] 资源可以热更新，且更新内容不触及大插件与 RPM（`update:hotfix`、`update:on-progress`、并发流式下载与 SHA-256 校验、同 ID 无缝升级、远程签名清单同步、下载浮层及 `boot:settled` 静默检查已在网页与四个原生宿主通过共享契约）。
- [x] 支付回调在宿主侧完成，凭据不进入 WebView（Tauri 端通过 `Callers::TrustFrame` 限定 `host.online.payment.*` + Rust `127.0.0.1:0` 回环监听 + 随机口令与 RFC 2104 HMAC-SHA256 验签直连核销；网页端走独立信任源重定向 + WebCrypto HMAC-SHA256，并在隔离边界截留剥离 `callbackSecret`/`providerToken`/`receiptRaw`/`providerSignature` 等高敏字段，单源环境诚实报 `ONLINE_VAULT_UNSUPPORTED`）。
- [x] 热更新无法修改大插件与 RPM，并有测试证明（`online-hotfix.test.ts` 与 `hotfix-guard.ts` 覆盖清单与归档双重硬守卫，拒绝触及大插件、RPM、内置包、安全关键 UI 与 SHA-256 篡改包，全程核验 RPM 零变化）。
- [x] 所有对外接口均有文档与调用示例，且不包含内部端点（全四批 36 个 REST/JSON v1 端点已以 `https://api.example.invalid` 完整建档，见 [Online 大插件](/plugins/online) 与 `src/core/online/README.md`）。
- [x] 网页与宿主两端的在线契约测试通过（`online-protocol.test.ts` 4 项、`online-account.test.ts` 6 项、`online-hotfix.test.ts` 4 项、`online-liveops-social.test.ts` 5 项与 `online-gacha-payment.test.ts` 5 项共 **24/24** 项已在网页与 Linux／Android 14／Windows 11／macOS 15.8.3 四个原生宿主全过）。

### 尚未完成与风险

| 项目 | 说明 |
| :--- | :--- |
| 凭据边界 | 支付、令牌与实名信息必须由宿主侧持有；WebView 只接收结果。 |
| 热更新边界 | 热更新只能分发数据包、资源包与允许的小插件；大插件与 RPM 必须保持构建期焊死。 |
| 离线与失败降级 | 在线能力不可用时，单机流程必须仍可运行；不能把网络当成默认可用。 |
| 合规 | 实名、支付与公告涉及地区合规；文档只描述契约，不提供运营配置。 |

## Phase 6：创作与后台

### 目标与非目标

**目标**

- 提供完整的剧情编辑器：文档模型、视图、资源管理与本地化工作台。
- 让编辑器直接产出数据包与资源包，并能在不改运行时代码的前提下被游戏加载。
- 提供运营后台与埋点接收面，且埋点可关闭、可审计。

**非目标**

- 不把运营后台做成框架运行时的必需依赖。
- 不让编辑器绕过包清单、guard 与签名规则。
- 不在本阶段扩展新的玩法机制。

### 覆盖的大插件

| 大插件 | 职责 |
| :--- | :--- |
| Author | 剧情编辑器、资源管理、本地化、运营后台、埋点 |

### 交付内容清单

| 交付 | 关键接口或产物 | 状态 |
| :--- | :--- | :---: |
| 完整剧情编辑器 | `editor:doc`、`editor:view@1` | 已完成（分类可吸附积木／代码双向编辑工作区、节点预览、全图与全项目同构试玩、扩展命令／钩子隔离、「我的积木」后量子签名工坊〔默认 ML-DSA-65、离线托底 SLH-DSA-SHA2-192s，保留历史 Ed25519 验签〕、多图多章节整项目 `bundle` 导出读回与只读项目查询；`editor:view@1` 按设计保留可选第三方实现位并默认空缺） |
| 资源管理、皮肤与本地化工作台 | 多图与音频工作区、语言包工作区、皮肤资源包工作区 | 已完成（多图／WAV·OGG·MP3·M4A·FLAC·WebM 绑定、多语言表读回与级联回退、控件级皮肤隔离实时预览与双子单元 `bundle` 导出读回） |
| 运营后台 | `ops:console` | 已完成（6 类 Online-v1 配置校验／模板／导出、8 条 `/v1/ops/*` 端点、集中错误码与受控 `OpsTransport` 发布，本机阻断禁区与敏感字段） |
| 埋点与分析 | `telemetry:sink`、`telemetry:sink-impl@1` | 已完成（默认关闭、严格零 PII 白名单、7 天 TTL、审阅留痕；`telemetry:sink-impl@1` 按设计保留显式选择且默认空缺） |

### 出口条件

- [x] 编辑器可以直接产出数据包与资源包。
- [x] 产物不改一行运行时代码即可被游戏加载。
- [x] 编辑器产物照常经过清单、guard 与签名流程。
- [x] 本地化工作台能产出可装载的语言资源。
- [x] 埋点默认关闭，开启与关闭均有明确记录。

### 尚未完成与风险

| 项目 | 说明 |
| :--- | :--- |
| 构建目标隔离边界 | Author 只随 `editor` 构建（`dist-editor/`）分发，游戏运行时 `dist/` 不包含编辑器代码与契约；可选 `editor:view@1` 与 `telemetry:sink-impl@1` 按设计保持默认空缺。 |
| 产物兼容性 | 编辑器产出的包必须与运行时的清单版本、IR 版本匹配；版本升级需要迁移策略。 |
| 运营后台边界 | 后台属于 Author 大插件，绝不成为运行时必需项；未配置受控传输时离线校验与导出照常可用，不阻断工作流。 |
| 埋点隐私 | `enabled` 默认 `false`，严格执行零 PII 白名单与 7 天 TTL 自动清理，开启、关闭与导出均写入审阅日志。 |

## 当前状态与证据

| 阶段 | 状态 | 已有前置能力 | 本阶段证据 |
| :--- | :---: | :--- | :--- |
| Phase 4 | 实现中 | Save 槽位、旗标归属、`progress:stats` 与 Platform `host:backend@1`（Phase 0–1） | 完整孤儿 GC、云存档与 `DB_VERSION = 5` 自动／快速存档槽（`save-cloud.test.ts`、`save-gc.test.ts`、`save-indexeddb.test.ts`、`save-auto-quick.test.ts`、`gc-modal.test.ts`）、全玩法控件级皮肤（`skin-coverage.test.ts`、`skin-pipeline.test.ts`）、`test/host/linux-webdriver.mjs`（WebKitGTK 716 通过／17 跳过）及 Windows 11／Android 14／macOS 15.8.3 原生多端验收 |
| Phase 5 | 已完成 | Platform 独立设置框架与独立源信任通道（Phase 0–3） | 全部四批 `online@1` 底座、宿主持有凭据保险库与受限鉴权代理、分发热更新、活动／邮件／社交、扭蛋与支付（`online-protocol.test.ts` 4 项、`online-account.test.ts` 6 项、`online-hotfix.test.ts` 4 项、`online-liveops-social.test.ts` 5 项、`online-gacha-payment.test.ts` 5 项、`src-tauri` Rust 单元测试及 Linux／Windows 11／Android 14／macOS 15.8.3 原生 24/24 共享契约与宿主冒烟） |
| Phase 6 | 已完成 | `editor:doc` 文档模型（Phase 1）与运行时构建目标隔离 | `author.test.ts`、`editor-datapack.test.ts`、`editor-workshop.test.ts`、`editor-images.test.ts`、`editor-languages.test.ts`、`editor-media.test.ts`、`editor-ops.test.ts`、`editor-telemetry.test.ts`、`editor-skins.test.ts`、`editor-project.test.ts` 覆盖浏览器及 Linux／Windows 11／Android 14／macOS 15.8.3 原生 `dist-editor/` 与独立 `dist/` 隔离验收（详见[当前状态与测试](/phases/status)与[Author 大插件](/plugins/author)） |

前置能力只说明接口基础存在，不能当作本阶段的实现或测试证据。Phase 5 已完成全部四批交付（开放协议 v1 36 端点／32 错误码、宿主凭据保险库与 17 条 `Callers::TrustFrame` 限定 `host.online.*` 路由、`account:auth`、`update:hotfix`、`liveops:*`／`social:*`、`gacha:*` 扭蛋与 `payment:*` 隔离支付通道）的双端及四端原生共享契约并标记为「已完成」；Phase 6 已完成 `Author` 全部四批（积木／代码编辑器、preview/playtest、命令工坊与签名、媒体／多语言／皮肤工作区、`ops:console`、`telemetry:sink` 及多图多章节整项目导出读回）并标记为「已完成」。Phase 4 的玩家自定义剧情键盘、标准手柄、六项剧情多指手势、`input:scheme@1`、`host:backend@1` 本机持久化、`DB_VERSION = 5` 自动与快速存档槽及全玩法控件级皮肤均已通过网页和四个原生宿主共享契约；仍需完成实体手柄、Android 物理真机人手触控、macOS 历史 Pixi WebGL 复验与 iOS 原生宿主验收。

## 三阶段的共同前提

| 前提 | 说明 |
| :--- | :--- |
| 契约先行 | 新接口必须先登记版本与 shape，再实现；不得为「以后可能用到」预留空接口。 |
| 两端验收 | 任何标记「已完成」的能力，都需要网页与宿主两端契约测试通过。 |
| 环境真实 | 平台适配与在线能力必须在真实宿主或可复现的替身环境中验证，不能用单一浏览器结果代替。 |
| 内容中立 | 示例与测试夹具只使用自造的最小数据，不引入第三方内容。 |

## 相关页面

- [阶段总览](/phases/)
- [Phase 3：玩法与内容](/phases/phase-3)
- [当前状态与测试](/phases/status)
- [Save 大插件](/plugins/save)
- [Platform 大插件](/plugins/platform)
- [Online 大插件](/plugins/online)
- [Author 大插件](/plugins/author)
- [规划中的大插件](/plugins/planned)
- [孤儿标记与清理](/architecture/orphans)
- [网页与 Tauri](/architecture/platform)
- [policy 与写边](/concepts/policy-and-writes)
