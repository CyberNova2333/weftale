# 术语表

| 术语 | 项目里的意思 | 延伸阅读 |
| --- | --- | --- |
| RPM（根插件名单） | 构建期扫描核心插件契约生成的不可变结构化清单，包含 `buildId`、`buildChannel`、根插件集合、服务与插槽清单、注册表与内置包哈希 | [构建期 RPM 与 60 秒启动期限](./modules/rpm-and-boot.md) |
| `manifestHash` / `rpm.manifestHash` / `computeManifestHash` / `isRpmShape` | `rpm.manifestHash` 是冻结在 RPM 清单上的 `sha256:...` 摘要字段；`computeManifestHash` 与 `isRpmShape` 分别承担双端同算摘要与闭集形状校验 | [构建期 RPM 与 60 秒启动期限](./modules/rpm-and-boot.md) |
| `parseManifest` | 在取证阶段（`inspect`）之前运行于 `pack.json` 的纯形状解析器，校验 `format: 1`、包类型、`persistence`、`writes.invokes` 与目录格式边界 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `writes.invokes` | `pack.json` 的可选声明字段（`<service>` 或 `<service>#<method>`），供 `plugin` / `mod` 在装载阶段一次完成 `trusted` 方法授权 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `ctx.provide` | Cordis 上下文注册核心服务能力的方法；根插件经由 `Kernel` 核验后通过此方法向容器提供受 Policy 约束的服务 | [一次真实启动主流程](./walkthroughs/one-real-run.md) |
| `frame.dispose` | 独立信任页通信通道的撤销回调，在 Step 2 建立通道后立即注册进 `BootRun`，用于启动失败或超时时清理隔离框架 | [一次真实启动主流程](./walkthroughs/one-real-run.md) |
| `pnpm run test:node -- rpm` | 运行 `test/unit/rpm.test.ts` 的 Node 定向测试命令，核验 `runtime`/`editor` 根插件集与前后端摘要一致性 | [构建期 RPM 与 60 秒启动期限](./modules/rpm-and-boot.md) |
| `DEFAULT_BUDGET` | 内核默认扩展包资源预算上限：归档不超过 1 GiB、文件数不超过 `LISTING_LIMIT`、单文件不超过 256 MiB、膨胀比不超过 100 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `TrustBinding` / `TrustSnapshot` | 内核与独立信任存储之间的只读绑定接口及单次裁决冻结快照，装载器每次判定前拉取，禁止 `judge` 自行访问存储 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `Verdict` | `judge` 返回的三态不可变裁决结果结构，取值为 `allow`、`reject` 或 `pending` | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `UnitPolicyGrant` / `PermissionNode` | Phase A 准入判定编译生成的单元权限树与快速查表快照，支撑运行期 `KernelGuard` O(1) 同步判定 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `GuardRule` / `BUILTIN_GUARD_RULES` / `createGuardPipeline` | 可组合的 Guard 守卫规则阶段接口、内置规则集合与管线构建器，支持通过 `LoaderConfig.guardRules` 拓展准入策略 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `evaluateGuard` | 扩展版纯函数准入入口：除返回兼容三态 `Verdict` 外，一并输出编译好的不可变 `UnitPolicyGrant` 与主体上下文 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `KernelGuard` / `resolveStateForContext` | 挂在 Cordis 内核中的统一 AOP 代理拦截层及其通过私有 `#byContext` / `#byFiber` WeakMap 查找单元权限状态的内部解析入口 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `ask-on-use` / `'ask-on-use'` | 仅允许在契约中显式标记 `async: true` 的服务方法上声明的延迟提权策略，运行期首次调用时弹出信任确认并记忆同归档授权 | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `guard:report` | 仅在 Kernel 隔离域内提供给控制面与内置 UI 的只读安全审计报告服务，记录拒绝码、`AUDIT_TRUSTED_WRITE_*` 与 `AUDIT_DEPRECATED_SLOT` | [七步单元装载管线与细粒度 Guard 守卫架构](./modules/loader-and-guard.md) |
| `BOOT_DEADLINE_MS` / `BootRun` | 启动全链路共享的 60,000 毫秒总时限与支持后进先出撤销的启动事务，超时或任一步失败立即逆序回滚 | [从构建启动到内核挂载的单次运行走查](./walkthroughs/one-real-run.md) |
| `withDeadline` / `run.live()` | 启动期限事务封装函数及其检查点守卫：`withDeadline` 到期即触发逆序撤销，`run.live()` 用于在异步恢复点阻断已超时的后续逻辑 | [构建期 RPM 与 60 秒启动期限](./modules/rpm-and-boot.md) |
| `CONTENT_ROOTS` | 除清单与签名文件外，扩展包内允许出现的三个顶层目录白名单（`data/`、`assets/`、`code/`） | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| 本次翻译会话／`KernelOnlineSession`／`KernelControl.openOnlineSession` | 由启动层与内置外壳协调、绑定实际 codec 作用域的临时产物会话；逐包普通准入，结束时先卸载再释放内存来源，不是网络获取权限 | [装载与释放边界](./modules/loader-and-guard.md) |
| 自动变体旁文件／`.variants.json` | 为原始资源路径提供按形态、精确语言与性能档位匹配的有序候选；显式变体优先，缺失候选也参与缓存失效 | [代码地图](./code-map.md) |
| `CODEC_SLOT` | 对应 `translate:codec@1` 实现位的常量标识；登记该位置的实现必须声明去重 `formats` 并强制在隔离域执行 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `pnpm run test:node -- layering` | 运行 `test/unit/layering.test.ts` 的 Node 定向测试命令，静态校验核心与共享层的四条依赖隔离红线 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| Cordis 根插件 | 位于 `src/core/<id>/` 的核心功能大插件；互相禁止直接导入，仅以 `import type` 引用 `cordis`，通过服务、事件与插槽交互 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `Kernel` | 框架核心大插件，负责系统生命周期协调、七步单元装载管线、权限裁剪注入与审计留痕 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| 扩展单元（`UnitKind`） | 四类可装载扩展包与分发包，包括 `datapack`、`resourcepack`、`plugin`、`mod` 与不可嵌套的 `bundle` | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `persistence` | 代码单元（`plugin` / `mod`）必须在 `pack.json` 声明的持久数据可清理级别：`none`、`closed` 或 `public`，缺失即被 guard 拒绝 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `guard` / `judge` | 内核准入判定纯函数，不持有状态也不直接访问存储，根据取证事实与外部传入的信任快照返回 `allow`、`reject` 或 `pending` | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `fail-closed` | 安全默认拒绝原则：字段未知、所需参照缺失、快照不完整或超时等不确定状态不得降级放行；未签名须按构建渠道与单元类型分别拒绝或挂起等待批准 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| Policy（`closed` / `public` / `trusted`） | 决定外部单元对核心服务、插槽或注册表条目的读写与覆盖边界，确保内部状态与关键策略不被低权限扩展改写 | [构建期 RPM 与启动期限](./modules/rpm-and-boot.md) |
| 信任页与独立源 | 运行在与外壳完全隔离的源（开发默认 `5174`，外壳为 `5173`；Tauri 使用独立协议源）的专用授权页面，独自持有信任存储 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `Author` / `editor` 目标 | 面向创作工具的根插件；仅在 `dev:editor` 与 `build:editor` 产物进入 RPM（16 个根插件），`runtime` 产物（15 个）不包含它 | [构建期 RPM 与启动期限](./modules/rpm-and-boot.md) |
| `release` / `debug` 渠道 | 区分交付与本地调试的构建渠道；`release` 产物禁绝调试路由与内部标记，需通过 `scan:release` 扫描验证 | [全仓代码地图与覆盖范围](./code-map.md) |
| `translate:codec@1` | 负责格式转码的核心实现位，强制要求在清单中声明去重的 `formats` 并被装载器放入隔离域执行 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `SaveGcControl` / `SaveCloudControl` / `SaveAutoQuickControl` / `boot:settled` | 经私有钩子 `onGcControl`、`onCloudControl` 与 `onAutoQuickControl` 专供内置外壳的孤儿清理、云同步与自动／快速存档控制句柄，以及首帧渲染完成后按先 `cloud.syncNow()` 再 `gc.scan()` 的顺序非阻塞触发的统一时机 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `SaveBundle` / `save:cloud` | 带 JCS + SHA-256 整体摘要校验的跨端存档互导包（`format: 1`、`bundle: 'weftale-save-bundle'`），以及暴露离线同步队列、三路冲突裁决与云端孤儿墓碑查询的存档云同步服务 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `pnpm run test:tauri` / `pnpm run test:tauri:linux` | 分别经 9437 CDP（Windows／Android）与 `WebKitWebDriver` + `tauri-driver`（Linux WebKitGTK）在真实原生调试窗运行共用契约与冒烟的验证命令 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `debug-channel` | Cargo 调试特性开关（`--features debug-channel`）；仅在其启用下注册 `Channel::Debug` 路由与测试用商店根／回环基址覆盖，`Release` 构建自动剔除 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `Callers::TrustFrame` | Tauri 原生静态路由表中的独立信任源调用身份限制，仅允许信任页源经 `advipc` 访问 `host.trust.*`、`host.registry.*` 与 `host.online.*` 敏感路由 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `NotSupportedError` | 原生 WebCrypto 不支持某后量子算法（如旧环境缺失 `ML-DSA-65` 或 `SLH-DSA-SHA2-192s`）时抛出的标准错误；只有检测到该错误时才经可信 `verifyFallback` 回退验签，其余密钥或格式错误一律拒绝 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `host:backend@1` | Platform 注册的宿主后端单实例实现位（`onUnload: fallback`），承载默认宿主能力并支持独立设置持久化切换与卸载回落内置；不对纯数据包开放自动声明 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `trusted-realm` | 涉及同 JS realm 扩展运行权限的高敏商店标签与勾选门禁；安装时须在信任弹窗单独勾选确认，运行期命中吊销则持久化隔离标记并要求干净重启 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `GUARD_BUDGET_EXCEEDED` | guard 准入拒绝原因码之一，表示待装载单元归档大小、文件数、单文件字节或解压膨胀比超出默认或自定义资源预算 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `Root v1` | 官方扩展商店离线签发的 2-of-3 `SLH-DSA-SHA2-192s` 根信任锚点（随 `keys/registry-root.json` 静态校验并注入 `EMBEDDED_REGISTRY_ROOT`） | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `KernelControl.loadManaged` | 仅由启动层与商店协调器持有的受管 ZIP 装载入口，结合一次性 `ManagedLoadLease` 复核归档摘要与权限并发放作用域 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `SlotError` | 机制插槽、受控方法生命周期或持久化校验违反契约边界时抛出的明确错误类型 | [七步单元装载管线与三态 guard 裁决](./modules/loader-and-guard.md) |
| `blob.read` | Tauri 原生商店存储只读分块读取路由（`host.registry.blob.read`），统一拦截符号链接并将首次缺失归档映射为缓存未命中 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `bootSteps` | `src/boot/main.ts` 编排的启动阶段函数，在 60 秒 `BootRun` 事务下依次清理安装碎片、挂载外壳、建立独立信任通道、核对清单并移交控制面 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `issueManaged` | `BootResult.registry.issueManaged` 提供的私有一次性许可签发函数，供商店协调器经 `KernelControl.loadManaged` 装载受管扩展闭包，对 `shell` 与插件不可见 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `serveTrustPage` | `src/boot/trust.ts` 挂载独立源信任决策界面的入口函数，在独立源内渲染授权对话、已签名发布者管理、在线凭据与支付隔离代理 | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `launch.take` / `meta.fetch` | 限定 `Callers::TrustFrame` 的 `host.registry.*` Tauri 原生路由，分别用于消费系统深链安装意图与拉取白名单商店元数据 JSON | [分层守卫、双端宿主与独立信任通道](./modules/host-and-trust.md) |
| `host.online.authed` | 限定 `Callers::TrustFrame` 的 Tauri 原生受限在线鉴权代理路由，负责邮件、社交与扭蛋请求并显式拒绝支付路径 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `trust-origin-redirect` | 网页端在线支付核验采用的独立信任源重定向及 WebCrypto HMAC-SHA256 回调验证链路，在隔离边界外剥离高敏凭据 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `input:scheme@1` | Platform 注册的第三方剧情输入方案实现位（`onUnload: fallback`），支持独立设置持久化切换并在卸载或切回时恢复内置剧情键盘 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `gacha:rng@1` | Online 注册的离线模拟抽卡随机器实现位（`selectPolicy: 'never'`），不触网且绝不改动单机存档 | [一次真实主流程](./walkthroughs/one-real-run.md) |
| `payment:provider@1` | Online 注册的第三方支付提供方实现位（`selectPolicy: 'never'`），缺方法时明确报错且不静默回落内置保险库 | [一次真实主流程](./walkthroughs/one-real-run.md) |

证据状态：除特别标注外，本页基于当前源码已确认。
