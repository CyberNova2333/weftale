# Tauri ADV Framework

> **基于 Cordis 内核构建、跨纯浏览器与 Tauri（桌面/移动）双端同构运行的现代通用 ADV 游戏引擎与扩展生态框架。**

[![License: GPL v3](https://img.shields.io/badge/License-AGPLv3-blue.svg)](LICENSE)
[![Core: Cordis](https://img.shields.io/badge/Core-Cordis%20v4-6b5b95.svg)](https://cordis.moe/)
[![Runtime: Tauri v2](https://img.shields.io/badge/Runtime-Tauri%20v2-24c8db.svg)](https://tauri.app/)
[![Renderer: PixiJS v8](https://img.shields.io/badge/Renderer-PixiJS%20v8-e91e63.svg)](https://pixijs.com/)
[![Status: Phase 2 Exported / Phase 3 In Progress](https://img.shields.io/badge/Status-Phase%202%20Exported%20%7C%20Phase%203%20WIP-success.svg)](#实现进度与路线图)

---

## 项目简介

**Tauri ADV Framework** 是一个以 **Cordis** 为统一插件内核，专为跨端视觉小说（Visual Novel / ADV）打造的高安全性、高扩展性游戏引擎。

本项目以经典二次元游戏《外部作品》（external work）及其衍生扩展系统为首个范本验证目标，但**内部协议完全中立、通用且与具体游戏解耦**。通过将外部数据与剧本经由**隔离翻译层**转换为框架通用的剧本 IR、标准资源包与数据包，框架既能完整还原复杂的演出、音频、Live2D、分支剧本、状态旗标与战斗玩法，又保持了对任何现代原创 ADV 内容的通用承载力。

框架设计遵循**网页优先基线（Web-First）**：纯现代浏览器即可获得 WebGL/WebGPU 渲染、WebAudio 混音、OPFS/IndexedDB 存档与离线运行的完整能力；在桌面与移动端，通过 **Tauri v2** 接入原生文件系统、多窗口管理与进程级安全能力，核心逻辑代码**零平台分支、完全同构**。

---

## 核心设计理念

1. **Cordis 插件内核为唯一通道**：
   框架内部所有大插件与小插件之间的交互**严格通过 Cordis 上下文（Context）与服务注入**完成，严禁绕过内核建立私下跨插件旁路。
2. **大插件焊死，小插件可变**：
   框架功能由 16 个核心大插件承载，其清单在构建期由**根插件名单（RPM, Root Plugin Manifest）**焊死，第三方不得新增大插件。整块架构稳定不可变，小插件提供具体实现替换。
3. **四档扩展与删除测试（The Delete Test）**：
   扩展生态分为**数据包（Datapack）**、**资源包（ResourcePack）**、**插件（Plugin）**与**模组（Mod）**四档。以「是否包含代码」、「是否产生写边」以及「删除测试」作为客观判据，彻底厘清扩展边界。
4. **Mod 权力白名单与 Policy 审计**：
   Mod 改机制，Plugin 换实现。被写目标静态声明开放策略（`closed` / `public` / `trusted`）。Mod 仅能通过 `intercept`、机制插槽 `hook` 与 `isolate` 局部 `provide` 产生写边，且必须在清单显式报备，受到 Guard 运行期准入判定与审计跟踪。
5. **协议中立与沙箱翻译解耦**：
   内部剧本 IR、资产 VPath 与 Registry 体系保持通用中立。任何特定游戏源文件（如外部作品）必须经由运行在专用 Web Worker + Rust WASM（acgcore）内的隔离翻译层转译，受严格的墙钟与 I/O 预算约束，禁止网络与宿主存储访问。
6. **零信任安全治理与知情权原则**：
   核心产物全面封禁 `unsafe-eval`。扩展单元依托 Ed25519 签名清单防回滚；未签名单元采用**首次使用即信任（TOFU）**机制。安全关键界面（信任页）通过独立源（Port 5174）建立带有时钟倒计时锁定与物理防伪的通信通道，保障用户知情权。
7. **双端完全同构**：
   核心层（Kernel 及全部大插件）100% 可在浏览器环境运行。宿主差异统一收敛在 `host/` 抽象层，核心代码严禁编译期条件分支与平台强绑定 API。

---

## 实现进度与路线图

本项目遵循严格的规范先导与分阶段路线推进：**先声明规范，再声明架构，最后分阶段实现。**

### 阶段里程碑与交付验收

| 阶段 | 状态与完成度 | 核心交付物 | 关键接口与产物 | 出口验收条件 |
| :--- | :---: | :--- | :--- | :--- |
| **Phase 0**<br>内核与契约 | ✅ **已完成**<br>(100% 出口) | • RPM 生成器与启动校验<br>• 装载器 (目录/ZIP/Builtin)<br>• Guard 准入判定与审计<br>• Ed25519 签名与 TOFU 信任<br>• 能力注入与双端宿主抽象<br>• 应用外壳 (Shell) 骨架 | `rpm.json`、`manifestHash`<br>`kernel:loader`、`kernel:pack-reader@1`<br>`guard:report`<br>`platform:host`、`host:backend@1`<br>独立源信任页 (Port 5174) | §15.8 矩阵两端全绿；验证 L5 定律（注册为 Plugin，替换为 Mod）；核心代码两端同构，Release 产物无 dev 标记。 |
| **Phase 1**<br>翻译层与剧本播放 | ✅ **已完成**<br>(100% 出口) | • 内部剧本 IR v1 契约<br>• 沙箱 Worker + Rust WASM 解码<br>• Asset 最小版管线 (`bytes`/`text`/`json`)<br>• 剧本 VM、指令集推进与条件分支<br>• 对话框/选项渲染实现位替换<br>• 槽位存档与孤儿归属登记<br>• 剧情编辑草稿模型 (`editor:doc`) | `ir-1.schema.json`<br>`translate:codec@1`、`translate:run`<br>`asset:acquire`<br>`script:vm`、`dialog:renderer@1`<br>`save:slots`、`save:orphans`<br>`editor:doc` | 通关一条含分支外部作品剧本并读档接章；产物以包落盘；翻译器超预算中止；换渲染器无 Mod 审计（验证 L5）。 |
| **Phase 2**<br>演出与音频 | ✅ **已完成**<br>(本机出口覆盖) | • Asset 完整版与 LRU 缓存回收<br>• Stage 舞台 (Canvas/Pixi 双合成器)<br>• 立绘动作差分、背景/CG、镜头与过渡<br>• Audio 混音四通道总线与实时口型音量<br>• 播放控制 (AUTO/SKIP) 与历史回看面板<br>• 字素簇排版断行与按需台词子集字体<br>• 演出派发机制与 Mod 审计回滚 | `asset:variant-producer@1`<br>`stage:compositor@1`、`stage:cast-renderer@1`<br>`audio:mixer`、`audio:channel`<br>`text:shaper@1`、`font-subset`<br>`history:view@1`<br>`script:resolve-presentation` | 完整章节含语音/立绘/转场/多语言；image 与 l2d 可切换且为 Plugin；Mod 改写演出派发在卸载时成功回滚审计。 |
| **Phase 3**<br>玩法与内容 | 🚧 **进行中**<br>(约 15%) | • Battle 最小生命周期外壳 (已就绪)<br>• 通用规则管线骨架 (已就绪)<br>• 战斗数值、盘系统与连携 (待实现)<br>• Explore 地图与热区调查 (待实现)<br>• Growth 角色养成与数值 (待实现)<br>• Extra 玩法插槽 (待实现) | `battle:host`、`battle:state`<br>`battle:disc-policy@1`<br>`battle:ai@1` (空缺)<br>`map:logic` (规划)<br>`growth:stats` (规划)<br>**`gameplay:module@1`** (关键开放插槽) | 战斗可完整打完并结算；第三方小游戏小插件落于 `gameplay:module@1` 可拔插不影响内核；Mod 可改写伤害公式。 |
| **Phase 4**<br>进阶进度与平台适配 | 📅 **规划中**<br>(0%) | • 云存档与跨端同步<br>• 启动期孤儿垃圾清理 (GC) 完整版<br>• 多端输入路由 (手柄/触屏)<br>• 性能分级与画质档位<br>• 无障碍辅助 (a11y) | `save:backend@1` (云)<br>`save:gc`、应用内确认模态层<br>`host:backend@1`、`input:route`<br>`perf:tier`<br>`a11y:*` | 同一份存档双端互通；低配档位自动降级不影响逻辑；GC 在 `boot:settled` 触发、不阻塞首帧、用户可关闭免打扰。 |
| **Phase 5**<br>在线与运营 | 📅 **规划中**<br>(0%) | • 账号登录与跨端引继<br>• 资源分发热更新 (Hotfix)<br>• 在线社交与活动日程 (LiveOps)<br>• 扭蛋系统与安全支付 (Host 强隔离) | `account:auth`<br>`update:hotfix`<br>`social:*`、`liveops:schedule`<br>`gacha:*`、`payment:*` (Host 强隔离) | 账号可登录、资源可热更新；支付凭据不进 WebView；Hotfix 绝对无法触及大插件与 RPM（有自动化测试保障）。 |
| **Phase 6**<br>创作与后台 | 📅 **规划中**<br>(已备 doc) | • 可视化剧情编辑器完整 GUI<br>• 资源管理与多语言本地化工作台<br>• 运营管理后台<br>• 合规数据埋点与监控 | `editor:doc` (已实现)<br>`editor:view@1`<br>`ops:console`<br>`telemetry:sink` | 编辑器直接产出标准数据包与资源包，能在不改一行引擎运行时代码的前提下被游戏无缝加载。 |

---

### 16 大插件实现状态矩阵

框架所包含的 16 个核心大插件均已在架构规范中定稿并锁死，当前实现情况如下：

| 大插件 | 功能定位 | 所属阶段 | 契约版本 | 核心服务 / 插槽 / 实现位 | 当前落地状态 | 对应文档 |
| :--- | :--- | :---: | :---: | :--- | :---: | :--- |
| **Kernel** | 内核与生命周期、Guard 准入、签名核验 | Phase 0 | `kernel@1` | `kernel:loader`, `caps:*`, `guard:report`, `kernel:pack-reader@1` | **已完成 (Phase 0 出口)** | [README](src/core/kernel/README.md) |
| **Platform** | 宿主抽象、双端能力桥接、重定向 | Phase 0/4 | `platform@1` | `platform:host`, `platform:resolve-asset-url`, `host:backend@1` | **已完成 (Phase 0 核心出口)** | [README](src/core/platform/README.md) |
| **Asset** | 五段式资源管线、变体生成、缓存控制 | Phase 1/2 | `asset@1` | `asset:acquire`, `asset:resolve-decoding`, `asset:variant-producer@1` | **已完成 (Phase 2 完整版)** | [README](src/core/asset/README.md) |
| **ScriptPlay**| 剧本 VM、指令推进、演出派发、播放控制 | Phase 1/2 | `scriptplay@1` | `script:vm`, `script:flow`, `script:resolve-presentation`, `history:view@1` | **已完成 (Phase 2 完整版)** | [README](src/core/scriptplay/README.md) |
| **Stage** | 演出舞台合成、立绘/背景、镜头、过渡 | Phase 2 | `stage@1` | `stage:bg`, `stage:cast`, `stage:compositor@1`, `stage:cast-renderer@1` | **已完成 (Phase 2 出口)** | [README](src/core/stage/README.md) |
| **Audio** | 音频混音、多通道控制、实时口型音量 | Phase 2 | `audio@1` | `audio:channel`, `audio:mixer`, `audio:resolve-mix`, `audio:output@1` | **已完成 (Phase 2 出口)** | [README](src/core/audio/README.md) |
| **Text** | 文本渲染、逐字显示、排版断行、字体子集 | Phase 1/2 | `text@1` | `text:view`, `i18n:runtime`, `text:shaper@1`, `text:fonts` | **已完成 (Phase 2 出口)** | [README](src/core/text/README.md) |
| **Save** | 槽位存档、旗标归属、已读记录、孤儿登记 | Phase 1/4 | `save@1` | `save:slots`, `progress:stats`, `save:orphans`, `save:backend@1` | **已完成 (Phase 1 核心出口)** | [README](src/core/save/README.md) |
| **Translate** | 离线翻译沙箱、格式检测、规则流水线 | Phase 1 | `translate@1` | `translate:detect`, `translate:run`, `translate:codec@1`, `translate:emitter@1` | **已完成 (Phase 1 出口)** | [README](src/core/translate/README.md) |
| **Battle** | 战斗系统、盘系统、连携、AI 与结算 | Phase 3 | `battle@1` | `battle:host`, `battle:state`, `battle:disc-policy@1`, `battle:ai@1` | **进行中 (已落地最小生命外壳)** | [README](src/core/battle/README.md) |
| **Explore** | 地图逻辑、场景点击、热区调查 | Phase 3 | `explore@1` | `map:logic`, `map:hotspot` | **待开发 (Phase 3 规划)** | — |
| **Growth** | 角色养成、等级强化、素材消耗 | Phase 3 | `growth@1` | `growth:stats`, `growth:consume` | **待开发 (Phase 3 规划)** | — |
| **Collection**| 图鉴、成就、任务、商店与货币 | Phase 3 | `collection@1`| `archive:gallery`, `vendor:shop`, `task:quest` | **待开发 (Phase 3 规划)** | — |
| **Extra** | 扩展玩法、第三方小游戏独立插件位 | Phase 3 | `extra@1` | **`gameplay:module@1`** (关键开放插槽) | **待开发 (Phase 3 规划)** | — |
| **Online** | 账号鉴权、资产热更新、社交、安全支付 | Phase 5 | `online@1` | `account:auth`, `update:hotfix`, `gacha:*`, `payment:*` | **待开发 (Phase 5 规划)** | — |
| **Author** | 剧情编辑文档模型、可视化编辑后台 | Phase 1/6 | `author@1` | `editor:doc` (已实现), `editor:view@1`, `ops:console` | **部分完成 (文档模型已出口)** | [README](src/core/author/README.md) |

---

## 核心架构与关键机制

### 大插件模型与根插件名单 (RPM)

框架的核心功能由 16 个不可变的大插件承载，其集合在构建期由**根插件名单（RPM, Root Plugin Manifest）**扫描生成并焊死（`rpm.json`）。大插件之间**无直接上下级调用关系**，所有跨模块交互与依赖注入必须且仅能通过 **Cordis** 上下文与服务代理进行。

- **封闭边界**：根插件集合属于框架核心基础设施，第三方不得动态新增大插件；扩展新玩法通过 `Extra` 大插件的 `gameplay:module@1` 插槽挂载，或通过 Fork 仓库构建专属产物。
- **构建焊死与启动校验**：构建阶段自动生成 `rpm.json` 并计算 `manifestHash`。应用启动时严格比对哈希值，任何清单篡改或未登记的大插件都将直接导致启动拒绝。
- **热更新边界**：后续 Phase 5 的在线热更新严格限定在资源包与数据包范畴，**绝对禁止热更新大插件或 RPM**。

---

### 扩展单元四档模型与删除测试

框架将所有扩展单元严格区分为四档，严禁定位模糊：

```mermaid
flowchart TB
  n1["扩展单元 (Extension Unit)"]
  n2{"包含可执行代码？"}
  n3{"产生写边？<br/>(改变自身 subtree 外既有节点行为)"}
  n4{"作用面是什么？"}
  n5{"被写目标的 Policy？"}
  n6["插件 (Plugin)<br/>只读/订阅通知/注册实现位"]
  n7["模组 (Mod - 放行)<br/>改写 public 机制插槽"]
  n8["特权模组 (Mod - 提权/审计)<br/>改写 trusted 机制插槽"]
  n9["直接拒绝加载<br/>(GUARD_WRITE_CLOSED)"]
  n10["数据包 (Datapack)<br/>内容面：写入 Registry 条目"]
  n11["资源包 (ResourcePack)<br/>表现面：覆盖资产路径"]

  n1 --> n2
  n2 -->|"是"| n3
  n2 -->|"否"| n4
  n3 -->|"否 (无写边)"| n6
  n3 -->|"是 (有写边)"| n5
  n5 -->|"closed"| n9
  n5 -->|"public"| n7
  n5 -->|"trusted"| n8
  n4 -->|"内容 (语义解释/求值)"| n10
  n4 -->|"表现 (渲染/音效/文本)"| n11
```

#### 删除测试（The Delete Test）
> **删除测试判定准则**：将该单元整体移除后，若框架核心业务逻辑与流程**仍然完整可推进**，仅表现为「看不到／听不到／语言读不懂」，则归类为**表现 → 资源包**；若流程因缺失条目无法推进或无法被正确解释求值，则归类为**内容 → 数据包**。

| 档次 | 是否含代码 | 核心作用 | 写边与 Policy 约束 | MC 类比 |
| :--- | :---: | :--- | :--- | :--- |
| **数据包 (Datapack)** | 否 | 注入剧本、关卡、数值、Registry 条目 | 无代码，无写边 | 数据包 (Datapack) |
| **资源包 (ResourcePack)**| 否 | 覆盖纹理、音频、CG、字体文件 | 无代码，无写边 | 材质/材质包 |
| **插件 (Plugin)** | 是 | 注册小插件实现位、订阅通知事件 | **无写边**：只读/只订阅通知/填补实现位 | 服务端 Plugin |
| **模组 (Mod)** | 是 | 拦截服务、改写机制插槽、隔离域替换 | **有写边**：必须受写目标 Policy 约束并报备审计 | 客户端 Forge/Fabric Mod |

---

### Policy 开放度与 Mod 权力白名单

为了彻底避免传统插件系统中的无序猴子补丁与原型链污染，框架要求被写目标自主静态声明开放策略：

1. **`closed`**：绝对闭合。任何外部写操作直接拒绝（例如内核装载器、启动校验、核心安全设置）。
2. **`public`**：公开改写。向所有已装载 Mod 开放（如对话渲染器、自定义指令集）。
3. **`trusted`**：特权改写。需高权限签名或显式经过用户二次授权裁决，并记录不可篡改的审计追踪（如核心剧本流机制、演出派发机制）。

#### Mod 权力白名单三件套
Mod 产生写边**仅限**以下三种手段，其余手段（如污染全局对象、篡改原型）一律视为非法并受 CSP 与代码审计限制：
- `ctx.intercept(target, config)`：对特定服务的方法进行透明拦截包装。
- `ctx.hook(slot, handler)`：挂载并介入改写型机制插槽。
- `ctx.isolate.provide(service, impl)`：在局部隔离作用域内提供覆盖服务。

---

### 零信任安全与双源安全 UI (TOFU)

```mermaid
sequenceDiagram
  autonumber
  participant App as 应用外壳 (Port 5173 / Tauri)
  participant Guard as Kernel Guard
  participant TrustUI as 独立源信任页 (Port 5174 / trust.html)
  participant User as 用户

  App->>Guard: 请求装载扩展单元
  Guard->>Guard: 检查 Ed25519 签名清单与防回滚序号
  alt 未签名单元或首次发现的未知发布者 (TOFU)
    Guard->>TrustUI: 通过专用隔离通道唤起裁决
    TrustUI->>User: 渲染安全裁决弹窗（展示发布者、哈希、所有者、权限要求）
    Note over TrustUI: 锁定倒计时，默认焦点置于「拒绝」，Esc 键即拒绝
    User->>TrustUI: 显式确认批准
    TrustUI-->>Guard: 返回批准凭据并安全写入独立信任数据库
    Guard->>App: 准入通过，挂载执行
  else 签名篡改或冲突
    Guard->>TrustUI: 警告：同名不同公钥冲突！
    TrustUI->>User: 强制二次确认，阻断自动化绕过
  end
```

- **双源隔离架构**：在开发态外壳运行在 `localhost:5173`，而安全关键界面（信任页）强制运行在 `localhost:5174` 的独立源中；生产态通过独立 WebView 或隔离通道隔离，杜绝主界面的 CSS 穿透与点击劫持。
- **纯离线内嵌字体**：信任页仅加载随包内置的「思源黑体 SC」与「Source Code Pro」，禁止从外部网络获取字体，避免字体指纹追踪与排版欺诈。
- **防回滚与强一致性**：官方签名清单自带严格单调递增的序号，低序号或被撤销的清单将被立即拦截。

---

### 沙箱隔离翻译层 (Translate & acgcore)

为解决商业游戏原格式（如外部作品的加密资源、复杂打包格式）直接在主线程运行带来的安全隐患与内存泄露风险，框架构建了专门的沙箱翻译子系统：

1. **专用 Worker 隔离**：外部编解码逻辑仅在专用 Web Worker 中执行，完全切断网络连接（Fetch/WebSocket）、外壳存储（IndexedDB/LocalStorage）与原生 Tauri IPC 接口。
2. **Rust + WASM 核心驱动**：底层的 ZIP 归档解析、Deflate 算法、HCA 音频解码由纯 Rust 编写的 [`acgcore`](acgcore/Cargo.toml) crate 承担，在构建时离线编译至 `wasm32-unknown-unknown`，保证高效、确定性与内存安全。
3. **强制资源预算门禁**：主线程对 Worker 执行硬性资源限制：
   - **时间预算**：默认 30 分钟，最高 240 分钟。
   - **I/O 预算**：输入与输出各 1 GiB ~ 8 GiB 动态配置，超出限制强制杀死 Worker。
4. **两阶段产物交付**：沙箱产物以标准数据包与资源包形式写入宿主临时区（Tauri 写 `packs-staging/`，网页写 OPFS），经哈希与完整性校验后再交由用户逐项决定是否装载。

---

### 五段式资源管线 (Asset Pipeline)

所有资源均通过虚拟路径（VPath，格式为 `assets/<ns>/<category>/<path>`）进行统一取用，走严格定义的五段式流水线：

```mermaid
flowchart LR
  S1["① 解析 (Resolve)<br/>确定来源栈与重定向"] --> S2["② 获取 (Acquire)<br/>读取原始二进制字节流"]
  S2 --> S3["③ 校验 (Verify)<br/>大小检查与内存预算审计"]
  S3 --> S4["④ 解码 (Decode)<br/>转换为句柄交付对象"]
  S4 --> S5["⑤ 交付 (Deliver)<br/>LRU 缓存管理与自动释放"]
```

- **多形态交付**：
  - `bytes`：独立副本 `ArrayBuffer`。
  - `text`：UTF-8 `string`。
  - `json`：深层冻结的对象（Deep Frozen Object）。
  - `texture`：高性能 `ImageBitmap`，使用完毕即释放。
  - `stream`：WebAudio PCM 采样缓冲，附带循环点（Loop Points）。
  - `font`：原生 `FontFace` 对象，附带台词动态子集化。
- **变体与失效联动**：支持 `@2x` 等分辨率变体与动态子集化变体；当资源包被卸载或更新时，触发 `asset:on-invalidate` 级联清理内存缓存。

---

### 启动期孤儿标记与垃圾回收 (GC)

在长期游玩或频繁装卸扩展单元过程中，存档与进度数据库可能会遗留由于某个扩展包被删除而产生的「孤儿数据」。

- **写入即登记**：任何扩展单元在通过 `Save` 写入旗标或数据时，必须首先由其声明的 `flagNamespaces` 命名空间完成所有权登记。
- **稳定身份绑定**：归属记录记录包的稳定 UUID、版本号、字节大小及首次认领时间。
- **状态迁移与 GC 触发**：
  - 单元正常装载：`ACTIVE`。
  - 单元被卸载：立即转为 `ORPHAN`（孤儿状态），但**绝不静默删除**用户进度。
  - GC 仅在系统启动就绪事件 `boot:settled` 后静默扫描，不阻塞游戏首帧。
  - 发现可清理孤儿数据时，通过应用内非模态提示告知用户，由用户决定一键清理或保留。

---

## 平台能力矩阵 (Web vs Tauri)

| 能力域 | 纯网页版 (Web Baseline) | Tauri 桌面/移动端 (Tauri Native) |
| :--- | :--- | :--- |
| **定位原则** | **框架功能全集基线**（所有核心 ADV 功能全可用） | **宿主能力扩展**（增强文件与系统交互） |
| **图形渲染** | WebGL / WebGPU / Canvas 2D | 平台原生 WebView + 硬件加速 |
| **音频输出** | WebAudio API（手势解锁机制） | WebAudio + 原生低延迟音频栈 |
| **数据持久化**| IndexedDB、OPFS、Cache Storage | 本地安全应用目录（`packs/`）、任意目录选择 |
| **包导入方式**| 浏览器原生拖拽 / 文件选择框 (File API) | 系统原生文件对话框、不透明安全文件句柄 |
| **代码隔离** | Web Worker + 沙箱 Realm + CSP (无 `unsafe-eval`) | 原生沙箱进程 + 自定义应用协议 |
| **文件所有者**| 由浏览器提供时间戳，不推测宿主用户 | 精确识别 Windows SID 与 Unix UID/用户名防篡改 |
| **安全信任库**| 独立源 LocalStorage / IndexedDB | 操作系统原生隔离文件存储 |

> **硬性同构规则**：
> 1. 核心层代码**严禁**引入任何 `@tauri-apps/*` 或 Node.js 原生包；
> 2. 核心层代码**禁止**存在针对操作系统或运行时的条件编译分支（如 `if (isTauri)`）；
> 3. 所有平台差异必须通过 `Platform` 插件与 `host:backend@1` 实现位隔离。

---

## 代码目录结构

```text
tauri-adv-framework/
├── acgcore/                   # 纯 Rust crate：ZIP/Deflate、HCA 解码、字体子集化 (编译至 wasm32)
├── build/                     # Vite 构建与代码扫描脚本 (RPM 生成、发布安全扫描)
├── guardrails/                # 自动化安全与架构防护配置
├── keys/                      # 官方 Ed25519 根公钥 (root.pub) 与已签名清单 (signing-list.json)
├── public/                    # 静态资产与第三方开源许可声明 (licenses/)
├── schema/                    # 规范 Schema (ir-1.schema.json 等)
├── src-tauri/                 # Tauri v2 原生工程 (Rust 宿主路由、文件句柄、安全通道)
├── src/                       # 前端与引擎核心源码 (TypeScript)
│   ├── boot/                  # 引导装载入口 (main.ts 外壳引导、trust.ts 信任页引导)
│   ├── core/                  # 16 大插件实现核心 (Kernel 统一调度)
│   │   ├── asset/             # Asset 资源管线 (五段管线、缓存、变体)
│   │   ├── audio/             # Audio 音频系统 (混音、实时音量、手势解锁)
│   │   ├── author/            # Author 创作文档模型 (editor:doc)
│   │   ├── battle/            # Battle 战斗系统 (生命周期、规则管线骨架)
│   │   ├── kernel/            # Kernel 内核 (RPM 校验、装载器、Guard 准入、签名核验)
│   │   ├── platform/          # Platform 平台适配 (宿主抽象、包内重定向)
│   │   ├── save/              # Save 进度存档 (IndexedDB、孤儿归属、已读记录)
│   │   ├── scriptplay/        # ScriptPlay 剧本播放 (VM、指令派发、AUTO/SKIP、历史面板)
│   │   ├── stage/             # Stage 演出舞台 (Pixi/Canvas 合成器、立绘差分、镜头转场)
│   │   ├── text/              # Text 文本系统 (字素排版、逐字动画、i18n、字体子集)
│   │   └── translate/         # Translate 翻译层 (规则识别、隔离沙箱 Worker 代理)
│   ├── host/                  # 宿主差异抹平层 (web / tauri)
│   ├── isolation/             # 沙箱环境专用引导器与隔离执行代码
│   ├── shared/                # 跨模块通用契约、IR 定义、类型与工具函数
│   ├── shell/                 # 内置外壳 UI (顶部控制条、离线翻译看板、设置抽屉、播放视口)
│   ├── trust/                 # 独立源安全关键 UI (信任裁决弹窗、内置防伪字体)
│   └── types/                 # 全局声明与类型补充
├── test/                      # 自动化测试套件
│   ├── contract/              # 跨端契约一致性测试 (Node / Edge / WebView2 共用)
│   ├── fixtures/              # 夹具包、测试用剧本与插件
│   ├── helpers/               # 测试断言与模拟工具
│   ├── host/                  # 真实宿主自动化冒烟脚本 (Playwright / Tauri 路由)
│   ├── ui/                    # UI 交互与视觉测试
│   └── unit/                  # 单元功能测试
└── tools/                     # 开发者辅助脚本 (root-keys 签名与密钥管理)
```

---

## 快速开始与开发指南

### 前置要求

- **Node.js**：`>= 20.0.0`
- **Rust**：`>= 1.80.0`
- **WASM 编译目标**：须安装 `wasm32-unknown-unknown`
  ```bash
  rustup target add wasm32-unknown-unknown
  ```

### 安装与运行

1. **安装依赖**：
   ```bash
   cd tauri-adv-framework
   npm install
   ```

2. **启动本地开发调试环境**：
   ```bash
   npm run dev
   ```
   *启动后开发服务器将分别提供应用外壳（`http://localhost:5173`）与安全信任页（`http://localhost:5174`）。*

3. **启动剧情编辑器开发模式**：
   ```bash
   npm run dev:editor
   ```
   *打开独立编辑器工作区，加载 Author 插件草稿模式。*

### 构建与打包

1. **构建纯前端运行时**：
   ```bash
   npm run build:debug      # 构建 Debug 调试版本
   npm run build:release    # 构建生产 Release 版本（严格剔除调试通道）
   ```

2. **构建剧情编辑器产物**：
   ```bash
   npm run build:editor     # 产物输出至 dist-editor/
   ```

3. **运行 Tauri 桌面端调试**：
   ```bash
   npm run build:debug
   cargo run --manifest-path src-tauri/Cargo.toml --features debug-channel
   ```

4. **发布包安全扫描**：
   ```bash
   npm run scan:release -- dist/
   ```
   *自动化扫描静态产物与二进制文件，确保未残留任何开发期后门标记或调试路由。*

### 签名与根密钥维护

官方与可信发布者通过内置工具维护 Ed25519 签名清单：

```bash
# 生成新的根密钥对（私钥安全保存在仓库外目录，严禁提交到 git）
node tools/root-keys.mjs init --private <仓库外绝对路径> --days 365

# 为新的发布者签名并增量更新清单
node tools/root-keys.mjs sign --private <私钥路径> --days 365 --add-publisher "Alice=公钥Base64"
```

---

## 测试与质量验证矩阵

本项目采用业界最高标准的严苛质量验证体系，确保核心代码在纯 Web 与原生 Tauri 间的一致性。

### 测试命令

```bash
# 运行完整的跨端契约回归测试 (Node + 系统 Edge)
npm test

# 仅运行 Node 环境测试
npm run test:node

# 运行浏览器契约测试 (系统 Edge 无头驱动)
npm run test:web

# 运行真实 Tauri 原生 WebView2 / Android 契约回传测试
npm run test:tauri

# 检查前端与构建脚本 TypeScript 类型
npm run typecheck

# 运行 Rust 宿主与 acgcore 解析单元测试
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
cargo test --manifest-path acgcore/Cargo.toml --offline
```

### 已验证测试证据记录

以下为本项目在最新里程碑（Phase 2 出口）下的真实运行实测证据（2026-10-16 记录）：

1. **Node 与系统 Edge 回归**：
   - **622 项** 自动化测试全部通过；43 项纯浏览器专用用例在 Node 下安全跳过。
2. **Windows WebView2 (Edge 156) 原生契约**：
   - **300 项** 共用契约测试全量通过，无任何跳过，零未处理错误。
   - 覆盖包内逻辑地址重定向、作用域隔离、Translate/Author 运行时、资源管线与渲染器动态替换。
3. **Android WebView 109 兼容性**：
   - 当期 **144 项** 契约测试在真实 Android WebView 109 上全绿；经原生 WebCrypto 与兼容库完成 Ed25519 交叉验签。
4. **沙箱隔离与写出器安全**：
   - 网页端真实 OPFS 写出与原子提交通过验证。
   - Windows Tauri 原生写出路由（`host.packs.create/put/commit`）通过 10 项深度实测（含磁盘原子重命名、重复写入拦截与路径越界防范）。
   - 隔离沙箱 10 项安全契约全部通过，超时后主 Worker 与嵌套 Worker 均能 100% 干净关闭。
5. **发布产物纯净度**：
   - 2026-10-16 的 Windows Release 构建通过完整扫描，`dist/` 与 Release 二进制均未检出调试路由与 Dev 标记；调用 `host.debug.report` 严格返回未注册错误。

---

## 开发规范与协作准则

### 架构与开发协作准则
- **规范先导**：一切架构设计、接口命名、模块划分与安全策略必须严格遵照框架既定规范；任何代码不得先于其接口与契约在规范中的登记而存在；
- **决策收敛**：代码实现严格遵循已确认的架构决策，禁止自行臆测未定的设计；遇到边界模糊或契约冲突的情形，须由核心开发者裁定确认；
- **接口稳定性**：所有改动须保持契约版本兼容性，禁止随意引入未声明的副作用或全局写边。

### 接口命名封闭规范
框架的所有对外接口命名遵循严格分类，禁止随意发明新格式：

| 接口类型 | 命名范式 | 规范示例 | 限制说明 |
| :--- | :--- | :--- | :--- |
| **大插件契约版本** | `<插件名>@<主版本>` | `scriptplay@1`, `asset@1` | 单调递增版本 |
| **通用服务** | `<域>:<名称>` | `script:vm`, `save:slots` | 仅限已登记域 |
| **通知型插槽** | `<域>:on-<事件>` | `script:on-choice`, `audio:on-voice` | 广播，不接收返回值 |
| **机制插槽** | `<域>:<动词>-<对象>` | `script:resolve-presentation` | **动词严格限定四种**：`resolve-`、`filter-`、`render-`、`compute-` |
| **实现位** | `<域>:<名称>@<主版本>` | `stage:cast-renderer@1` | 小插件替换锚点 |
| **Capability** | `caps:<能力名>` | `caps:fs-read`, `caps:raw-bytes` | 细粒度特权门禁 |

---

## 开源许可与鸣谢

### 代码开源许可
本项目核心引擎与框架代码基于 **[GNU Affero General Public License v3.0 (AGPLv3)](LICENSE)** 协议开源。

### 视觉美术资产权利声明
本项目的**应用图标（App Icon）与专属品牌视觉标识为约稿定制美术资产**，版权受保护，**仅授权本项目作为官方客户端展示使用，严格禁止商业使用**，不随 AGPLv3 许可证附赠。详见 [src-tauri/icons/README.md](src-tauri/icons/README.md)。

### 第三方组件与开源致谢

本项目使用了以下优秀的开源软件与组件，在此向其作者与开源社区表达诚挚感谢：

| 组件 / 项目 | 作用说明 |
| :--- | :--- |
| [**Cordis**](https://cordis.moe/) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/cordisjs/cordis/blob/master/LICENSE) | 框架微内核架构、生命周期管理与插件依赖注入系统 |
| [**Tauri**](https://tauri.app/) [![License: MIT / Apache-2.0](https://img.shields.io/badge/License-MIT%20%2F%20Apache--2.0-blue.svg)](https://github.com/tauri-apps/tauri) | 跨平台轻量级桌面与移动端宿主运行时容器 |
| [**PixiJS**](https://pixijs.com/) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/pixijs/pixijs/blob/dev/LICENSE) | 演出舞台的高性能 2D WebGL/WebGPU 渲染合成器 |
| [**@noble/ed25519**](https://github.com/paulmillr/noble-ed25519) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](public/licenses/noble-ed25519.txt) | 零依赖纯 JavaScript 的 Ed25519 签名验证库（许可原文随产物保留于 `public/licenses/`） |
| [**miniz_oxide**](https://github.com/Frommi/miniz_oxide) [![License: MIT / Apache-2.0 / Zlib](https://img.shields.io/badge/License-MIT%20%2F%20Apache--2.0%20%2F%20Zlib-blue.svg)](https://github.com/Frommi/miniz_oxide) | `acgcore` 中纯 Rust 实现的高效 Deflate 解压缩算法 |
