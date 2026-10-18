---
title: 网页与 Tauri
description: 网页基线、Tauri 增强、能力矩阵、零平台分支、UI 响应式、外部包与信任存储位置。
---

# 网页与 Tauri

框架只有一份核心代码。**网页版提供浏览器能实现的绝大部分功能，Tauri 只补差异**——这是不可动摇的定位。核心层不判断运行环境，平台差异只在宿主适配层落地。

相关接口见 [Platform 插件参考](/plugins/platform)；资源读取的跨平台行为见[资源管线](/architecture/asset)；安装与构建见[安装、运行与构建](/guide/install)。

## 六条硬性规则

| 编号 | 规则 |
| --- | --- |
| R1 | 核心层（Kernel 与全部大插件的逻辑部分）**必须**能在浏览器完整运行；禁止 import 任何 Tauri 或 Node API |
| R2 | 平台差异只能经 `caps:*`、`host:backend@1` 或宿主绑定暴露；能力缺失时必须降级或明确禁用，**禁止崩溃** |
| R3 | 任何浏览器可实现的功能，**必须**先在网页版实现；Tauri 只补差异 |
| R4 | 禁止平台强绑定代码；宿主差异**仅限** `host/` 与 `src-tauri/`；核心层禁止编译期条件分支 |
| R5 | Tauri 产物目标为全平台，均由同一份核心代码构建 |
| R6 | 宿主适配层必须通过同一套契约测试，两端各跑一遍 |

## 核心层零平台分支

| 位置 | 允许做的事 | 禁止做的事 |
| --- | --- | --- |
| `src/core/`、`src/shared/` | 只依赖浏览器标准能力 | import Tauri／Node API、判断运行环境、编译期条件分支 |
| `src/boot/` | **唯一**判断运行环境的位置，启动时判断一次 | 把环境判断散布到别处 |
| `src/host/web/`、`src/host/tauri/` | 网页与 Tauri 的宿主差异实现 | 被核心层直接 import |
| `src-tauri/` | 原生路由、文件访问、信任存储等敏感能力 | 把凭据或敏感结果交给网页侧自行裁决 |

启动流程在 `src/boot/main.ts` 中调用一次 `hasTauri()`：网页路径装载 `createWebHost()`，Tauri 路径先完成握手，再装载 `createTauriHost(tier)`。之后的 Kernel、大插件与扩展单元都只看见同一份宿主接口。

契约测试也按同一套用例跑：网页端用浏览器模式驱动系统 Edge；Tauri 端在 debug 构建的窗口里运行同一份用例包并回传结果。两端结果不能互相代替，也不能用单项通过代表全部验收。

## 能力矩阵

| 能力域 | 网页（基线） | Tauri（扩展） | 当前状态 |
| --- | --- | --- | --- |
| **定位** | 功能基线 | 只补浏览器做不到的差异 | 已完成 |
| **渲染** | Canvas 2D 默认；PixiJS（WebGL）按需载入 | 同网页，运行在系统 WebView 中 | 测试中 |
| **音频** | Web Audio；首次用户操作后解锁 | 同网页 | 测试中 |
| **存档与进度** | IndexedDB | 同网页，仍用 IndexedDB | 已完成 |
| **外部包来源** | 文件选择框选目录或 ZIP；拖入目录或 ZIP；具备 OPFS 时可列出站点私有存储中的产物 | 扫描应用数据目录 `packs/`；桌面端原生文件选择器；拖入 | 已完成 |
| **翻译产物写出** | 仅在 OPFS 与 Web Locks 都可用时写入站点私有存储；最后写完成标记 | 先写 `packs-staging/`，再原子改名到 `packs/` | 已完成 |
| **界面语言** | 宿主经 `platform:host` 报告浏览器语言；取不到时为 `und` | 同一接口，由 WebView 宿主报告 | 已完成 |
| **字体安装** | 宿主具备字体安装能力时提供；没有时跳过章节子集字体 | 同一接口，由 WebView 宿主提供 | 已完成 |
| **包内代码执行** | `blob:` URL 动态 `import()` | 一次性自定义协议模块地址，取走即删 | 已完成 |
| **信任存储** | 信任页独立源的 IndexedDB | Rust 侧持有的应用数据文件 | 已完成 |
| **文件所有者** | 不推测，只提供修改时间 | Windows 为 SID 与账户名，unix 为 uid 与用户名 | 测试中 |
| **原生路由** | 不存在 | 静态白名单；来源与按源发放的口令分别核验 | 已完成 |

矩阵中的「测试中」表示功能已落地，但 Phase 2 的真实内容复跑或对应平台验证尚未完成；不以网页端通过代替宿主端结果。

## 能力与降级

当前两端声明的能力完全一致：

| 能力 | 敏感度 | 可用 | 说明 |
| --- | --- | --- | --- |
| `caps:raw-bytes` | T3 | 是 | 原始字节通道，供隔离翻译器使用 |
| `caps:fs-read` | T2 | 是 | 由框架代单元读取用户本次选定的本地输入 |
| `caps:net-fetch` | T2 | 否 | 网络输入随后续阶段接入 |

`platform:host.info()` 返回独立快照：

```ts
{
  backend: string,
  tier: 'web' | 'tauri-desktop' | 'tauri-mobile',
  capabilities: Array<{ name, sensitivity, available }>
}
```

- 修改返回的数组或能力描述不会影响宿主提供的原始能力表。
- **能力不可用是报告事实**，不表示宿主为它提供替代实现；调用方必须降级或明确禁用。
- `select(name)` 选择已登记的宿主实现；未知名称抛出 `SlotError`，现有选择保留。
- 选择顺序目前是：显式选择 → 匹配宿主档的最早登记条目 → 默认条目。场景声明与选择持久化尚未接入。
- 当前两端都**不向单元交出能力对象**：`createCap` 对请求明确报错，能力只作为授权记录，由框架代隔离单元读取。
- `host:backend@1` 为 `single`，默认 `builtin`，卸载回落默认；Platform 自身不判断 Tauri、操作系统或浏览器类型。

宿主切换时广播 `platform:on-capability-change`。已装载单元保留原有能力对象，不迁移、不重新创建；后续装载使用新的当前后端。无法取得当前后端时，装载以 `GUARD_INDETERMINATE` 拒绝。

## UI 响应式

**桌面与移动同时支持，没有「某端优先」。** 设计基准端是横屏：参考内容本身是横屏布局，现代浏览器也支持横屏全屏。

| 场景 | 行为 |
| --- | --- |
| 桌面横屏 | 完整播放区、顶栏、左列与进度栏 |
| 矮屏横屏（手机横置） | 压缩顶栏、左列与进度栏，保留播放区 |
| 竖屏或窄屏 | 设置抽屉改为从底部升起；翻译等界面改为全屏、内容上下堆叠 |
| 横屏下的设置抽屉 | 自右侧滑出，开合不暂停剧情 |

实现位于 `src/shell/shell.css`、`src/shell/playback.css` 与 `src/shell/translate.css`，使用方向与高度媒体查询，不读取宿主类型。

界面层接口已登记：`ui:screen@1`（multi，按界面名分派）、`ui:navigator`（打开、返回、当前界面、订阅）与 `ui:skins` registry。外壳改用导航栈与皮肤尚未接入，Phase 3 为**实现中**。

## 安全关键 UI 不受资源包影响

| 约束 | 实现 |
| --- | --- |
| 安全关键 UI 只用内置字体与样式 | 信任页、准入裁决、签名提示不经过资源管线取任何资源 |
| 保留命名空间 | `assets/sui/` 下的文件不得由任何单元提供；含该类文件的单元在装载期被拒绝，原因码 `GUARD_SECURE_UI_OVERRIDE` |
| 皮肤开放范围 | 只覆盖外壳、内置对话框与选项、历史面板、设置、转场等普通界面；信任页与裁决界面不开放 |
| 换皮不改交互 | 皮肤只换外观，不改变控件位置、层级、命中区域或触控尺寸 |

这条约束与资源包的总体边界一致：资源包只能覆盖表现资产，不得触及布局与交互。详见[资源管线](/architecture/asset)与[信任与签名](/concepts/trust)。

## 外部包来源与信任存储位置

| 项目 | 网页 | Tauri | 关键约束 |
| --- | --- | --- | --- |
| 外部包选择 | 用户手势触发的文件选择框：目录逐文件或整个 ZIP；也支持拖入；具备 OPFS 时列出已完成产物 | 应用数据目录 `packs/` 扫描；桌面端原生选择器；拖入 | 网页必须在用户点击事件里同步打开选择框；包内路径取自选择结果；列表与写出能力分别检查 OPFS 与 Web Locks |
| 包读取 | 用户授权的目录或 ZIP，逐文件读取 | 原生按句柄读取，核对真实路径仍在登记时的包根内；大文件每块最多 64 MiB | 不按路径二次打开，防止检查后被换成链接；读取期间大小变化即拒绝 |
| 翻译产物 | OPFS + Web Locks 可用时写入；完成标记最后写 | `packs-staging/` → 原子改名到 `packs/`；文件在已核对的暂存目录句柄下逐级创建 | 网页完成标记 ≤4 KiB、已完成列表 ≤10,000；Tauri 暂存 ≤16 个、合计 4 GiB、空闲 1 小时回收；包列表 ≤10,000、句柄闲置 24 小时失效；产物不自动装载 |
| 信任页 | 独立源；正式部署的独立子域尚未确定 | 独立的自定义协议源 | 外壳与扩展代码在另一个源，读写不到信任存储 |
| 信任存储 | 信任页独立源的 IndexedDB | Rust 侧持有的应用数据文件 | 只有信任页源的路由可读写；不经 Cordis 服务暴露 |
| 原生路由 | 无 | `src-tauri/src/routes.rs` 的静态表 | 每条路由限定调用方（外壳源／信任页源）与渠道，来源与口令分别核验 |

补充规则：

- 信任存储不受 effect 管理、不参与热重载、永不可被 GC 处置；任何扩展单元都不得读写它。
- Tauri 握手会核对构建 ID 与清单哈希；不符即关闭全部原生路由，不留半启动状态。
- 调试路由只在 debug 构建注册；release 产物不注册 handler、不监听端口。
- Android 桥接的原始二进制请求先按 base64 编码长度核对，再解码；只有模块暂存入口允许 256 MiB，其余原始入口按 1 MiB，JSON 路由不能借用大上限。
- Tauri 请求池把排队与处理中的请求体合计限制为 1 GiB；Android 桥接按消息字符串长度计量同一在途配额。超出只拒绝该次请求；Android 页面销毁时取消排队任务，不把任务继续投递给已销毁的 WebView。
- 启动从读取 RPM 到内置包就绪共享 60 秒期限；到期以 `GUARD_INDETERMINATE` 拒绝，并逆序清理已建立资源。
- 文件所有者信息只在 Tauri 提供：Windows 为 SID 与账户名，unix 为 uid 与用户名；网页端不推测所有者，只提供修改时间。

### 网页发布构建

网页发布必须显式提供外壳源与信任页源，例如：

```bash
npm run build:web -- --shell-origin=https://game.example --trust-origin=https://trust.example
```

两个值必须是不同的、不带路径的 HTTPS 纯源；缺失、格式不合法或相同都会拒绝构建。也可用 `MR_WEB_SHELL_ORIGIN` 与 `MR_WEB_TRUST_ORIGIN` 环境变量提供它们。输出使用相对部署基址，并生成 `web-shell.csp` 与 `web-trust.csp`，部署方须把它们作为响应头策略下发。`build:release` 面向 Tauri，不包含网页源；把它当作网页部署产物会在启动时被拒绝。

## 实现位置

| 路径 | 职责 |
| --- | --- |
| `src/boot/main.ts` | 唯一的运行环境判断；选择宿主、信任页通道与包选择器 |
| `src/host/web/backend.ts` | 网页宿主：能力表、产物写出、`blob:` 模块执行 |
| `src/host/web/pack-picker.ts` | 网页选包：目录、ZIP、OPFS 产物列表 |
| `src/host/web/trust-store.ts` | 网页信任页的独立源存储 |
| `src/host/tauri/backend.ts` | Tauri 宿主：能力表、产物写出、自定义协议模块执行 |
| `src/host/tauri/pack-source.ts` | Tauri 外部包列举、读取与原生选择器 |
| `src/host/tauri/trust-store.ts` | Tauri 信任存储绑定 |
| `src-tauri/src/routes.rs` | 原生路由静态白名单与调用方校验 |
| `src-tauri/src/fsguard.rs` | 按句柄核对真实路径，防止检查后替换 |
| `src/core/platform/` | 契约、宿主服务、界面层与皮肤校验；不判断运行环境 |

## 当前状态

| 项目 | 状态 | 说明 |
| --- | --- | --- |
| 网页与 Tauri 宿主骨架 | 已完成 | Phase 0 交付；两端共用契约测试 |
| 外部包装载与产物写出 | 已完成 | 目录、ZIP、OPFS 与 `packs/` 路径均已接入 |
| 信任页与信任存储 | 已完成 | 独立源、Rust 侧存储、防回滚清单 |
| 界面层接口 | 实现中 | `ui:screen@1`、`ui:navigator`、`ui:skins` 已登记；外壳尚未接入 |
| 输入路由、性能分级、无障碍、离线模式 | 未实现 | Phase 4 |
| Windows WebView2 真实内容复跑 | 测试中 | Phase 2 出口复跑尚未完成 |
| Android | 测试中 | Phase 1 时 144 项共用契约通过；Phase 2 真实内容复跑待做 |
| Linux 原生程序 | 未实现 | 目前只单独编译过文件访问路径，整套 Tauri 依赖未跑 |
| macOS 与 iOS | 未实现 | 暂无设备验证 |

平台覆盖以实际证据为准，详见[当前状态与测试](/phases/status)与[Phase 4–6](/phases/phase-4-6)。

相关阅读：[Platform 插件参考](/plugins/platform)、[资源管线](/architecture/asset)、[隔离运行](/architecture/isolation)、[翻译层](/concepts/translation)、[装载管线与 guard](/architecture/loader-guard)。
