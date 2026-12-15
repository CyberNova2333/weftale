# 分层守卫、双端宿主与独立信任通道

**为什么信任页不能和主界面放在同一个页面源**：在浏览器或 WebView 模型里，只要两个视图共享同一个源（Origin），外壳中挂载的第三方扩展或异常脚本原则上就有机会触碰同一作用域下的 IndexedDB 或本地存储。Weftale 将「环境判定」、「核心业务逻辑」与「用户信任存储」拆到三条相互正交的边界上，并通过机械测试持续守卫。

## 机械强制的四层依赖边界

仓库通过 `test/unit/layering.test.ts` 对 `src/core/` 与 `src/shared/` 下的所有 TypeScript 源码执行静态导入检查，确保底层代码不渗入宿主实现细节：

| 检查规则 | 源码路径约束 | 允许的交互方式 |
| --- | --- | --- |
| 核心与共享层不依赖具体宿主或运行环境 | `src/core/` 与 `src/shared/` 禁止导入 `node:*`、`@tauri-apps/*`、`src/host/`、`src/boot/` | 仅通过依赖注入接收 `HostBackend` 与 `TrustBinding` |
| 根插件之间完全解耦 | `src/core/<A>/` 禁止直接导入 `src/core/<B>/` | 经由 Cordis 服务、事件与插槽通信 |
| 根插件仅在类型层引用容器 | `src/core/` 中导入 `cordis` 必须为 `import type` | 运行期上下文由 `boot` 与 `kernel` 装配注入 |
| 共享基础工具不反向依赖核心 | `src/shared/` 禁止导入 `src/core/` 或 `src/shared/dom` | 保持纯数据结构、编解码、校验与协议定义 |

## 唯一的环境分叉点：`src/boot/`

整套前端架构把「当前运行在 Tauri 原生 WebView 还是纯浏览器」的判断收敛在 `src/boot/` 两个入口文档中：

- **主界面入口（`src/boot/main.ts`）**：调用宿主判定选择 `host/tauri` 适配器或 `host/web` 适配器，读取运行通道后挂载 Cordis 根上下文与 RPM 中的根插件。
- **信任页入口（`src/boot/trust.ts`）**：作为独立 HTML 文档的入口运行在单独源上，通过 `src/host/tauri/ipc.ts` 的 `hasTauri()`（同时检查 `'__TAURI_INTERNALS__' in globalThis || '__ADV_HOST_INVOKE__' in globalThis`，以兼容 Linux WebKitGTK／macOS 下 `trust://localhost` 自定义协议子 iframe 未注入 `__TAURI_INTERNALS__` 的情形）选择 `tauriTrustStorage()`（Rust 侧应用数据文件）或 `indexedDbTrustStorage()`（独立源下的 IndexedDB），并绑定宿主持有的 Online 凭据保险库（Tauri 下转发至 17 条 `Callers::TrustFrame` 专属 `host.online.*` Rust 路由——含受限代理 `host.online.authed` 与 Rust 回环 HMAC-SHA256 支付隔离路由 `host.online.payment.*`；网页端使用独立源 `adv-online-vault` IndexedDB 与 `trust-origin-redirect` WebCrypto 支付验签），调用 `serveTrustPage(...)` 渲染决策界面、已签名发布者列表管理、在线凭据与支付隔离代理及主题同步。

## 固定的商店宿主身份与密码学绑定

构建从 `src-tauri/tauri.conf.json` 的 `version` 字段读取发行版本，并核对 `Cargo.toml` 的 package version；缺失、非法或不一致会拒绝构建。当前配置值为 `0.1.0`，它与 Git 提交、RPM buildId 分别表示不同身份，也不表示已经公开发行。虚拟构建模块（`build/signing-list.ts`、`build/rpm-plugin.ts`）向 boot 提供 `frameworkVersion`，并校验已嵌入的官方 `Root v1` 公钥锚点 `keys/registry-root.json` 后注入 `EMBEDDED_REGISTRY_ROOT` 供 `src/boot/trust.ts` 写入 `createRegistryVault`；Tauri 启动握手还会核对原生常量和前端版本。

boot 返回冻结的 `BootResult { control, registry }`。内置外壳只接收 `control`；`registry` 包含冻结的 `RegistryHostContext { frameworkVersion, environment, verifyFallback }`、私有许可签发函数 `issueManaged` 与商店协调器 `coordinator`（`RegistryCoordinator`），不写入全局、Cordis 或可切换的 `host:backend@1`。因此扩展选择执行后端不能改写商店看到的真实启动环境或发行版本。

`src/host/shared/registry-context.ts` 复用现有签名实现和固定密码学依赖，只接受 ML-DSA-65 与 SLH-DSA-SHA2-192s，验证协议层提供的完整原消息，不另加预哈希或 context。历史包的 Ed25519 兼容不扩展到 Registry。协议层继续负责签名角色、指纹及仅在原生 `NotSupportedError` 时使用兼容实现。

受管模块导入复核失败时，Tauri 通过 `host.module.discard({ url })` 撤销本次暂存。路由沿用握手、来源和调用口令校验，只允许外壳提供本机模块源下的精确一次性地址；立即删除字节、队列项和计数，重复撤销或已消费返回 `false`。它不接受任意 URL 或文件路径。

## 扩展商店宿主集成（P3）

商店安装与维护通过 `src/shared/registry-types.ts`、`src/trust/registry/` 与 `src/boot/registry-coordinator.ts` 接入独立信任通道，复用 `KernelControl.loadManaged` 与既有离线/手动导入链路而不改写 `src/core/`：

- **TrustFrame 协议核与确认界面（`src/trust/registry/`、`src/trust/registry-vault.ts`、`src/trust/ui/registry-dialog.ts`）**：在独立信任页内完成 `ml-dsa-65` 与 `slh-dsa-sha2-192s` 的 2-of-3 Root 及 Delegated 签名链验证（原生 WebCrypto 优先；仅当原生明确抛出 `NotSupportedError`，或如 WebKit 因 WebIDL 枚举转换对 `raw-public` 抛出 `TypeError` 且以标准 `raw` 格式二次探测仍明确返回 `NotSupportedError` 时，才回退至 `RegistryHostContext` 的 `verifyFallback`，其余密钥/签名错误一律直接拒绝）、严格 JCS（单文档 8 MiB、状态合并 16 MiB CAS）、DAG 闭包求解、权限升级 Diff、`weftale://install` 意图解析（`parseInstallIntentUrl` 同时兼容现代 WHATWG 的 `hostname === 'install'` 与 Android 14 Chromium 113（`com.google.android.webview` 113.0.5672.136）等 Chromium &lt;130 对非特殊协议的透明路径 `hostname === ''` + `pathname === '//install'` / `'//install/'`，继续严格拒收用户信息、端口、多余路径与 `weftale:///install`）、一次性 `OperationApproval` 与 `trusted-realm` 独立勾选门禁（经 `registryConfirmDialog` 挂载，报错统一兼容 `Error` 与 Tauri IPC 字符串拒收信息）；Web 本地 ZIP 事实由自包含的 `src/trust/registry/zip-facts.ts`（`extractAndVerifyZipFacts`）提取，不引入工作工坊或路径助手模块，保持 `serveTrustPage` 闭包边界。
- **双端存储与严格 CSP 维持（`src/host/web/registry-store.ts`、`src/host/tauri/registry-store.ts`、`src-tauri/src/registry_store.rs`、`src-tauri/src/routes.rs`、`src-tauri/src/debug.rs`）**：Web 通过 `indexedDbRegistryStorage` 使用 IndexedDB `adv-registry-v1` 存储 CAS 状态与缓存 ZIP；Tauri 通过 `tauriRegistryHost` 经 `advipc` 调用 `Channel::Release` 下限定 `Callers::TrustFrame` 的 7 条 `host.registry.*` 原生路由（`state.load`、`state.cas`、`meta.fetch`、`blob.download`、`blob.read`、`blob.gc` 与 `launch.take`）。其中 `blob.read` 使用 `fsguard::is_link` 统一识别符号链接与 Windows 重解析点/junction 异常，并将缓存目录或归档文件的 `NotFound` 映射为 `"缓存归档不存在"`，`tauriRegistryHost().storage.readBlob` 据此将缓存缺失映射为 `null` 以触发首次 `downloadBlob`；`serve_trust` 维持严格 `connect-src advipc: http://advipc.localhost;` CSP，外部元数据与归档均由原生 Rust 代理拉取并校验允许名单、阻断元数据重定向（下载仅按人工重定向策略核验 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`）、精确字节长度、SHA-256 及 `.part` 清理。仅在 `debug-channel` 构建下，通过 `Channel::Debug` 路由 `host.debug.registry.root`（`ADV_DEBUG_REGISTRY_ROOT_FILE`）与回环基址覆盖（`ADV_DEBUG_REGISTRY_META_BASE`、`ADV_DEBUG_REGISTRY_RELEASE_BASE`）支持封闭端到端测试。
- **启动协调与最小暴露（`src/boot/registry-coordinator.ts`、`src/boot/main.ts`、`src/host/shared/trust-frame.ts`）**：`bootSteps` 在装载 Kernel、根插件或恢复任何已安装扩展之前，先同步捕获并清理 Web `/install#...` 地址栏碎片；协调器统一接管该安装意图、自定义协议深链 `weftale://install` 与 128 位 / 60 秒 challenge 的 `postMessage` 三类非特权安装入口；浏览器多页签通过 Web Locks（`ifAvailable: true`，锁缺失或被占用时返回 `ACTIVATION_DEFERRED`）排他激活；经 `issueManaged` 与 `KernelControl.loadManaged` 拓扑装载，中途失败自动逆序卸载并保持回执未提交；断网重启后从本地已提交回执与缓存 ZIP 调用 `restoreInstalledGraph` 恢复已装扩展图；启动及 5 分钟/`online` 周期巡检触发吊销即时卸载（若命中 `trusted-realm` 则持久化隔离并要求干净重启）。`BootResult.registry` 与 `frame.registry` 对 `shell`、`root` Cordis 上下文、`host:backend@1` 及 `globalThis` 完全不可见。

## 独立双源与调试隔离

在 `vite.config.ts` 中，开发模式默认启动两个彼此隔离的源：

- **外壳源（Shell Origin）**：默认 `http://localhost:5173`，承载游戏与编辑器外壳、PixiJS 渲染与用户扩展作用域。
- **信任源（Trust Origin）**：默认 `http://localhost:5174`，专用于承载信任决策与本地签名信任存储；生产 Web 构建可通过 `ADV_WEB_SHELL_ORIGIN` 与 `ADV_WEB_TRUST_ORIGIN` 指定独立部署域，Tauri 宿主则使用各自的自定义协议源并辅以握手建表校验（调试通道仅在 `debug` 构建开启 9437 CDP 端口，`release` 构建不注册任何调试路由）。

### 网页离线启动

网页发布构建为外壳和信任页分别生成带摘要的文件清单。信任页独立检查本站文件后经专用通道报告可用版本，外壳核对版本才登记自己的离线入口。浏览器整批写入静态文件；旧外壳的窗口关闭后才启用完整的新版。闲置的信任页尺寸为零且退出键盘导航，打开时占满窗口。信任决定仍由独立页保存。本机包、存档和云同步队列沿用各自的存储。

裸静态发布（`--pages`）使用各自不可变版本作用域。首次准备页展示应用、信任源各自的已校验字节和文件进度；Worker 先轻量激活，再由引导页驱动最多四个并行任务的准备批次。超过 512 KiB 的原始文件使用独立摘要分块，已校验分块暂存，重组后再校验整文件；中断后重试复用已完成分块和文件，直到完整版本就绪才返回受保护响应。无进展与总准备期限分别为 120 秒和 30 分钟，从版本准备开始计时，并覆盖获取、注册版本 Service Worker 的平台调用；连续调用共用剩余期限。超时或页面既有生命周期取消后，迟到结果不能触发后续注册、更新或消息发送；停止等待不代表撤销已经发起的浏览器原生注册。批次结果与信任源消息也必须在刷新有效进度或接受就绪前复核原有期限，不依赖超时定时器先被调度；信任消息原有来源、窗口和版本校验继续执行。未就绪时仅允许校验后的惰性引导页，不以部分缓存放行。信任页的完整内置字体、双源、原许可及原响应头托管路径均不改变。本轮候选在本机实际限速 320 KiB/s、注入一次 HTTP 503 并退出浏览器后继续准备，141.81 秒进入 Runtime；已校验的五个分块全部复用，Editor 与完整断网冷启动也通过。正式公网验收另记。

完整文件通过原长度和 SHA-256 校验并成功写入版本缓存后，Worker 在批次结束时回收其不再被未完成文件依赖的重复分块，避免同时保留所有完整文件与全部分块。写入失败时分块继续保留；浏览器重启后，先重验对应完整文件，再清理其遗留重复分块。清理仅作用于当前不可变版本的分块缓存，不触碰其他版本、存档或信任数据库。最终就绪标记仍要求所有完整文件重新校验通过。

进度中的字节数与文件数分别表示已经校验的载荷和已经组装完成的文件。字节满而文件尚未齐全时显示组装阶段，不代表版本已经可用。错误提示仅包含受控的下载／校验／组装／写入／回收阶段、清单内相对资源名与网络／完整性／存储／配额类别，不输出底层异常原文。浏览器明确报告配额不足时立即提供存储说明和重试按钮，其他暂时失败仍在原有期限内重试；无原因的页面停滞不能直接判定为配额故障。

主站首页、运行时与编辑器初始化页、真实断网首页和对应源码索引共用 `build/pages-ui.mjs` 的完整静态模板，包含品牌区、主导航、内容卡片、显示设置与页尾。模板直接读取文档站主题 CSS（移除字体加载声明）、项目 PNG 标志及昼夜切换插画，资源随页提供；内联样式和显示脚本均以精确 SHA-256 加入 CSP。窄屏使用手机导航和单列卡片，并响应减少动态效果偏好。昼夜与质感／简约切换只保存 `weftale-pages-appearance`、`weftale-pages-effects` 两个显示偏好。

在线首页链接到实际版本的准备页；初始化页中的原生进度条、错误提示和重试按钮继续由原准备脚本驱动。根启动器只登记完成准备的应用入口，断网访问根地址时用同一模板呈现这些记录，缺少记录时提示联网完成准备；缓存仍须有效，页面记录不能代替应用与信任源的完整性校验。准备完成后会在后台检查根 Worker 更新，沿浏览器正常生命周期启用新入口模板。根入口登记的 8 秒总预算从查询注册之前开始，共同约束注册、激活和消息确认；超时或失败不阻止已完整校验的应用进入，页面生命周期已结束时则不再跳转。相关等待结束时清理定时器、监听器和本页的消息接收端口。独立信任源继续使用最小引导文档。

`build/pages-stage.mjs` 将完整引导 HTML 的摘要登记为 `bootstrapDocument`，纳入应用内容版本标识，因此呈现文档变化会生成新应用作用域。`build/pages-compose.mjs` 对旧格式继续使用原有内容标识核验，使已发布作用域保持可验证。

### 公开仓库下的双源预览发布流

公开预览站由 `.github/workflows/preview-pages.yml` 与 `build/pages-preview.py` 在 `main` 上手动触发，使用 `build/pages-stage.mjs` 与 `build/pages-compose.mjs` 按固定 UTC `BUILD_DATE` 与 `github.sha` 组装单版本体验站点（包含合并的运行时／编辑器下拉入口、官方扩展商店入口、`/offline-app/<hash>/`、`/experience-release.json` 及指向公开源码提交树并附带四份原许可文件的对应源码说明页），实现零中间预览 Release 与零源码 ZIP 堆积。

三种入口都会交付并引用来自 `public/licenses/runtime-dependencies.txt` 的第三方许可文件。其中保留实际打包的 JavaScript 依赖、内置 WebAssembly 组件、字体和数据的声明；发行构建会依据 Vite 输出模块核对 npm 包名称、版本及许可原文。

发布编排先读取独立信任源 `release-receipt.json`；若尚未同步到本次期待摘要，则通过限定到单仓的短期 App Actions 令牌派发独立信任仓构建工作流，直接从公开提交确定性生成信任页并核对精确摘要；主站临部署再次复核独立信任源回执，部署后核对公网 `/experience-release.json` 收敛，再并发运行三引擎在线验收。日常文档增量更新则由 `.github/workflows/docs-pages.yml` 独立构建发布快照并通知中央站，与双源预览完全解耦。完整流程见[双源体验发布运维](../../build/pages-publication.md)。

### 代表性允许 vs 拒绝交互场景

- **允许通道（待用户裁决回流）**：当未签名插件触发 `judge` 返回 `pending` 时，装载器挂起当前单元并通知界面打开独立源的信任页；用户点击确认信任后，信任页写入独立存储，`loader.ts` 重新向 `TrustBinding` 拉取最新 `TrustSnapshot` 并重跑 `judge`，只有新快照满足授权才继续进入挂载步骤。
- **拒绝通道（跨层越权访问）**：若任意插件模块尝试在 `src/core/` 内直接引入 `@tauri-apps/api`、`src/host/tauri`、或直接跨插件静态引用其他核心子目录，在编码提交前的 `pnpm run test:node -- layering` 即直接红灯失败；若外壳与扩展代码尝试在浏览器中直读信任存储，因处于不同源而被浏览器同源策略物理隔离。

## 关键源码与验证入口

- 裸静态准备、逐文件分块回收与受控故障提示：`build/pages-worker.js`、`build/pages-bootstrap.js`、`test/unit/pages-worker.test.ts`、`test/unit/pages-bootstrap.test.ts`
- 裸静态发布组装与校验：`build/pages-stage.mjs`、`build/pages-compose.mjs`、`test/unit/pages-stage.test.ts`
- 手动预览编排与公网三引擎核验：`build/pages-preview.py`、`.github/workflows/preview-pages.yml`、`test/host/pages-preview-test.py`
- 官方扩展商店根锚点：`keys/registry-root.json`、`build/signing-list.ts`、`build/rpm-plugin.ts`
- 机械分层测试：`test/unit/layering.test.ts`
- 主应用与信任页入口：`src/boot/main.ts`、`src/boot/trust.ts`
- 双源开发配置与环境变量：`vite.config.ts`（`5173` / `5174`、CSP 与构建宏）
- 宿主原生与网页适配器：`src/host/tauri/`、`src/host/web/`、`src/trust/`
- 自动化验证：`pnpm run test:node -- layering`、`pnpm run test:node -- web-origins`、`pnpm run test:tauri`（Windows／Android CDP）与 `pnpm run test:tauri:linux`（Linux WebKitGTK `test/host/linux-webdriver.mjs`）

网页冷启动专项接受两个干净提交构建的不同 release 目录，以及与产物一致的 `--shell-origin` 和 `--trust-origin`。例如，两版都用 `https://shell.weftale.test:42441` 与 `https://trust.weftale.test:42442` 构建，再运行：

```sh
node test/host/offline-web.mjs <旧版目录> <新版目录> \
  --shell-origin=https://shell.weftale.test:42441 \
  --trust-origin=https://trust.weftale.test:42442
```

脚本先逐文件核对两版离线清单摘要、构建渠道、部署来源与实际 CSP，再用独立浏览器资料目录、仅在该浏览器进程内生效的域名映射和临时证书公钥指纹连接本机 HTTPS 服务。它不修改系统 DNS、证书信任或 release 的非回环来源校验。两个站点同时停止响应后，脚本反复退出并重新启动整个浏览器进程，验证完整缓存、缺包保档、读档分支、新版准备失败回退和重新联网升级；测试结束清理浏览器、服务和临时目录。

Linux 原生专项用 `test/host/linux-webdriver.mjs --mode offline`，在只有回环网络的环境中运行，反复退出和启动同一个应用以验证读档；扩展商店实机全链路验收使用 `node test/host/linux-webdriver.mjs --mode registry`（对应实现位于 `test/host/linux-registry-e2e.mjs`），在 `debug-channel` 原生二进制上完整验证 `weftale://install` 302 下载、SUI 与 Guard TOFU 确认、真断网重启恢复、联机吊销 `seq=2` 即时卸载以及 `trusted-realm` 独立勾选门禁与吊销持久化隔离重启。

## 继续阅读

- 追踪单元如何过审并进入裁剪后的 Cordis 上下文：[七步单元装载管线与三态 guard 裁决](./loader-and-guard.md)
- 回顾从启动命令到挂载完成的全局时序：[从构建启动到内核挂载的单次运行走查](../walkthroughs/one-real-run.md)

证据状态：除特别标注外，本页基于当前源码已确认；全量 Node + Web Chromium 回归（`pnpm test --maxWorkers=2`：319 文件通过／11 跳过，2,915 项通过／203 跳过／0 失败）、Cargo `--features debug-channel --lib`（73 项通过）、跨目标 Rust `cargo check --features debug-channel --lib`（`x86_64-pc-windows-gnu` 与 Android `x86_64` / `aarch64` / `armv7` / `i686` 四架构通过）、真实 Linux WebKitGTK 原生端（`smoke` 57/57、`contract` 1,157 通过／19 跳过／0 失败、`--mode registry` 4 阶段实机 E2E）、真实 Android 14 模拟器 System WebView（API 34、`com.google.android.webview 113.0.5672.136`：`tauri-smoke.js` 46/46 与 P3 原生契约 55 通过／2 跳过／0 失败）、真实 Windows 11 原生端（NTFS 原生 Rust 单元测试 70/70 通过；交互桌面 WebView2 `Edg 158.0.4370.61` 下 `tauri-smoke.js` 46/46 与 P3 原生契约 55 通过／2 跳过／0 失败）、真实 macOS 15.8.3 原生端（`24H241`、`x86_64`、`rustc 1.100.1`：原生 Rust `--lib` 单元测试 73/73 通过、`debug-channel` Mach-O 二进制构建通过、`AppleWebKit 605.1.15` WKWebView 下 P3 原生契约 55 通过／2 跳过／0 失败，Aqua 会话双阶段实时 Tauri IPC 冒烟验证 `loading`→`ready` 及深链经 `launch.take` 到 `meta.fetch` 回环请求全链路通过）以及干净工作树 `build:release`（`buildId: 2026.12.07-d68e4736`，`manifestHash: sha256:9693b1057de322c3bce3738be4f28ab0e64061ca7901e8d041c2448ee59dbbdd`，非 `debug-channel` Rust 库单元测试 72/72 通过，`release` 原生二进制与 `dist` 均通过 `scan:release` 无调试标记扫描）均已验证通过；官方 `Root v1` 离线根锚点已签发并嵌入 `keys/registry-root.json`，独立扩展商店站已部署上线。
