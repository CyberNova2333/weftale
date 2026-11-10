# Weftale · 织叙

**简体中文** | [English](README.en.md)

> **以 Cordis 为插件内核、同一套代码运行在纯浏览器与 Tauri 2（桌面／移动）宿主中的通用 ADV 框架。**

[![License: GPL v3](https://img.shields.io/badge/License-AGPLv3-blue.svg)](LICENSE)
[![Core: Cordis](https://img.shields.io/badge/Core-Cordis%204.0.0--rc.11-6b5b95.svg)](https://cordis.moe/)
[![Runtime: Tauri v2](https://img.shields.io/badge/Runtime-Tauri%20v2-24c8db.svg)](https://tauri.app/)
[![Renderer: PixiJS 8.22](https://img.shields.io/badge/Renderer-PixiJS%208.22-e91e63.svg)](https://pixijs.com/)

---


## 项目简介

项目品牌为 **Weftale · 织叙**，应用显示名为 **Weftale**；技术标识统一使用 `ADV`／`adv` 前缀。代码仓库见 [GitHub](https://github.com/CyberNova2333/weftale)。

本框架面向视觉小说（ADV）类内容：剧本播放、演出、音频、文本排版、存档，以及后续阶段的玩法与在线功能。

- **功能由不可变的大插件承载**：大插件集合在构建期由根插件名单（RPM）焊死，大插件之间只经 Cordis 内核交流；具体实现由可替换的小插件提供。
- **扩展单元分四档**：数据包、资源包、插件、Mod。装载时统一经过准入判定与签名核验。
- **输入源与框架解耦**：特定输入源的剧本、逻辑与资源一律先经**隔离翻译层**转换成框架内部的通用协议（剧本 IR、数据包、资源包）。仓库本身不含任何第三方内容；不接入任何外部内容时，随产物内置的原创示例「一封晚到的信」即可完整体验分支、旗标与自动接章。
- **网页是基线，Tauri 只补差异**：核心层只依赖浏览器能力；宿主差异集中在 `src/host/` 与 `src-tauri/`。

> `main` 分支历史从通用框架重构开始，克隆目录示例使用 `weftale`。

---

## 核心设计理念

1. **Cordis 内核是唯一通道**：大插件之间不互相 import、不传闭包，能力经 `ctx.provide`／`inject` 提供与取用；唯一例外是信任存储（经宿主绑定直接访问，不属于扩展体系）。
2. **大插件焊死，小插件可变**：设计上共 16 个大插件，目前已实现 15 个（Kernel、Platform、Asset、ScriptPlay、Stage、Audio、Text、Save、Translate、Battle、Author、Extra、Explore、Growth、Collection）。RPM 只登记已实现的根插件，启动时核对清单哈希与各入口哈希，不符即拒绝启动。
3. **四档扩展与删除测试**：以「是否含代码」「是否产生写边」与删除测试区分四档扩展单元，见下文。
4. **Plugin 换实现，Mod 改机制**：被写目标静态声明 `closed`／`public`／`trusted`。Mod 只能经 `intercept`、机制插槽 hook 与 isolate 域内 `provide` 产生写边，且必须在清单 `writes` 中声明；运行期单元拿到的是按声明裁剪过的上下文，装载后再核对实际写边。**这些是流程约束的辅助，不是安全边界**：插件与 Mod 和框架运行在同一个 JavaScript realm，没有技术隔离（设计文稿 §8.9）。
5. **翻译器隔离运行**：翻译器（编解码器）只在不透明源的沙箱 iframe 与专用 Worker 中执行，拿不到网络、外壳存储与原生调用，受墙钟、输入、输出三项预算约束。
6. **信任与知情权**：官方签名清单用 Ed25519 签名、序号单调递增以防回滚；清单外的发布者、未签名单元与需同意的权限都要用户在独立源的信任页里裁决。
7. **两端同构**：`src/core/` 与 `src/shared/` 不 import 任何 Tauri 或 Node API，不判断运行环境，没有编译期条件分支；运行环境只在 `src/boot/` 判断一次。

---

## 实现进度

主动技能现可按显式养成等级在开局选择冷却与效果，当前场保持快照。技能依赖随存档保存，缺定义或等级旗标改绑时拒绝相关技能操作与开局；旧档须核对原包后迁移。详见 [Battle 技能交界](docs-site/plugins/battle.md#主动技能等级交界)。

状态只取「已完成／测试中／实现中／未实现」；「已完成」指两端契约测试都已通过。

| 阶段 | 状态 | 已交付 | 尚未完成 |
| :--- | :---: | :--- | :--- |
| **Phase 0** 内核与契约 | 已完成 | RPM 生成与启动校验；装载器（目录／ZIP／内置）；guard 准入与原因码；Ed25519 签名清单与信任裁决；能力注入；网页与 Tauri 宿主；内置外壳与信任页 | — |
| **Phase 1** 翻译层与剧本播放 | 已完成 | 剧本 IR v1；隔离翻译器与 ZIP 输入；Asset 最小版（`bytes`／`text`／`json`）；剧本 VM、旗标与章节推进；对话框与选项实现位；槽位存档与旗标归属登记；`editor:doc` | — |
| **Phase 2** 演出与音频 | 已完成 | Asset 完整版（`texture`／`stream`／`font`、变体、缓存）；Stage（Canvas 默认、Pixi 按需）、背景、立绘、镜头、过渡；Audio 四通道与语音音量；自动／快进／历史；字素簇逐字显示与台词子集字体；演出派发与 Mod 改写回滚 | 立绘切换、内置资产整体替换、真实章节与原生写出均已验收；Windows WebView2 与 Android 各 409 项通过，Android 13／WebView 109 的实际显示器截图可见背景与模型 |
| **Phase 3** 玩法与内容 | 实现中 | Battle 已完成 S5、策略替换生命周期、奖励领取／结算进度及本期伤害实现交界；Extra 已实现 `gameplay:module@1` 与受控生命周期；Explore 已完成地图、热区动作、会话内道具、确定性寻路与剧情导航；Growth 已完成等级、强化、显式旗标与独立养成页；Collection 已完成图鉴、任务、商店与购买事务，详见 [Explore 文档](docs-site/plugins/explore.md)、[Growth 文档](docs-site/plugins/growth.md)、[Collection 文档](docs-site/plugins/collection.md) 与 [Battle 文档](src/core/battle/README.md) | 觉醒、装备、技能强化及跨重启缺定义保护本期已完成，边界见 Growth 文档；Explore 不提供地图存档或跨进程恢复；阶段总体验收仍需按本期交付逐项核对；活动日程属于 Phase 5，兑换与持久续玩未纳入本期，不能把这些后续扩展当作 Phase 3 的必需出口 |
| **Phase 4** 进度进阶与平台适配 | 未实现 | — | 云存档、孤儿 GC 完整版、输入路由、性能分级、无障碍 |
| **Phase 5** 在线与运营 | 未实现 | — | 账号、热更新（不得更新大插件与 RPM）、社交、活动、扭蛋与支付（凭据在宿主侧） |
| **Phase 6** 创作与后台 | 未实现 | `editor:doc` 已随 Phase 1 实现 | 完整编辑器界面、本地化工作台、运营后台、埋点 |

各阶段的出口条件以设计文稿 §24–§30 为准（文稿只在开发者本机保留）。

---

### 大插件一览

| 大插件 | 契约 | 主要服务／插槽／实现位（以 `contract.ts` 为准） | 状态 | 文档 |
| :--- | :---: | :--- | :---: | :--- |
| **Kernel** | `kernel@1` | `kernel:loader`、`kernel:unit-files`、`guard:report`、`caps:*`、`kernel:pack-reader@1` | 已完成 | [README](src/core/kernel/README.md) |
| **Platform** | `platform@1` | `platform:host`、`platform:resolve-asset-url`、`host:backend@1`、`ui:screen@1`、`ui:navigator`、`ui:skins`、`ui:screen-defaults` | 实现中（导航、皮肤与独立设置已接入；Phase 4 平台适配未实现） | [README](src/core/platform/README.md) |
| **Asset** | `asset@1` | `asset:acquire`、`asset:release`、`asset:resolve-decoding`、`asset:variant-producer@1`、`asset:on-invalidate` | 已完成（Phase 2） | [README](src/core/asset/README.md) |
| **ScriptPlay** | `scriptplay@1` | `script:vm`、`script:flow`、`state:flags`、`script:resolve-presentation`、`dialog:renderer@1`、`history:view@1`、`autoplay:policy@1` | 已完成（Phase 2） | [README](src/core/scriptplay/README.md) |
| **Stage** | `stage@1` | `stage:bg`、`stage:cast`、`stage:camera`、`stage:compose`、`stage:compositor@1`、`stage:cast-renderer@1` | 已完成（Phase 2） | [README](src/core/stage/README.md) |
| **Audio** | `audio@1` | `audio:channel`、`audio:mixer`、`audio:resolve-mix`、`audio:output@1` | 已完成（Phase 2） | [README](src/core/audio/README.md) |
| **Text** | `text@1` | `text:view`、`i18n:runtime`、`text:shaper@1`、`text:fonts` | 已完成（Phase 2） | [README](src/core/text/README.md) |
| **Save** | `save@1` | `save:slots`、`save:orphans`、`progress:stats`、`save:backend@1` | 已完成（Phase 1 部分；GC 属 Phase 4） | [README](src/core/save/README.md) |
| **Translate** | `translate@1` | `translate:detect`、`translate:archive`、`translate:run`、`translate:codec@1`、`translate:emitter@1` | 已完成 | [README](src/core/translate/README.md) |
| **Battle** | `battle@1` | `battle:host`、`battle:state`、`battle:rewards`、`battle:growth-links`、`battle:resolve-reward`、`battle:disc-policy@1`、`battle:ai@1`、`battle:damage-pipeline@1` | 实现中（S5、AUTO、会话内序列与奖励领取已完成并通过双端及真实宿主验收；显式养成数值交界本期已完成；伤害实现选择、卸载回落、推演约束与公式记录本期已完成） | [README](src/core/battle/README.md) |
| **Author** | `author@1` | `editor:doc`、`editor:view@1`、`ops:console`、`telemetry:sink` | 实现中（`editor:doc` 已实现） | [README](src/core/author/README.md) |
| **Explore** | `explore@1` | `map:logic`、`explore:items`、`explore:maps`、`explore:presentations`、`explore:pathfinder@1` | 已完成（地图、会话内道具与剧情导航范围；无地图存档协议） | [文档](docs-site/plugins/explore.md) |
| **Growth** | `growth@1` | `growth:profiles`、`growth:tables`、`growth:items`、`growth:stats`、`growth:formula@1` | 实现中（等级与强化已完成并通过双端及真实宿主验收；觉醒、装备、技能强化及跨重启缺定义保护本期已完成，边界见 Growth 文档） | [README](src/core/growth/README.md) |
| **Collection** | `collection@1` | `archive:entries`、`quest:definitions`、`vendor:items`、`archive:gallery`、`quest:registry`、`vendor:shop`、`gallery:layout@1`、`quest:tracker@1` | 已完成（图鉴、任务、商店与购买事务范围；任务奖励未实现；活动日程属于 Phase 5） | [README](src/core/collection/README.md) |
| **Extra** | `extra@1` | `extra:modules`、`extra:resolve-module`、`gameplay:module@1` | 已完成（受控生命周期范围） | [README](src/core/extra/README.md) |
| **Online** | — | 文稿：`account:auth`、`update:hotfix`、`social:*`、`liveops:schedule`、`gacha:*`、`payment:*` | 未实现 | — |

---

## 核心架构与关键机制

### 根插件名单（RPM）

构建插件扫描 `src/core/*/contract.ts` 生成 `rpm.json`，记下各根插件的契约版本、入口哈希与清单哈希 `manifestHash`。启动时 boot 核对清单哈希与各入口字节的哈希，不符即拒绝启动；Tauri 宿主另把 `rpm.json` 与 boot 模块的哈希编进 Rust 常量，握手不符即关闭全部原生路由。第三方不能新增大插件。

### 扩展单元四档模型

```mermaid
flowchart TB
  n1["扩展单元"]
  n2{"包含可执行代码？"}
  n3{"清单声明了写边？<br/>(hook、intercept、isolate 域内 provide)"}
  n4{"作用面是什么？"}
  n5{"被写目标的 policy？"}
  n6["插件 (Plugin)<br/>注册实现位、订阅通知、只读查询"]
  n7["Mod：放行"]
  n8["Mod：提权并审计"]
  n9["拒绝装载<br/>(GUARD_POLICY_CLOSED)"]
  n10["数据包 (Datapack)<br/>内容面：写入 registry 条目"]
  n11["资源包 (ResourcePack)<br/>表现面：提供 assets/ 下的资产"]

  n1 --> n2
  n2 -->|"是"| n3
  n2 -->|"否"| n4
  n3 -->|"否"| n6
  n3 -->|"是"| n5
  n5 -->|"closed"| n9
  n5 -->|"public"| n7
  n5 -->|"trusted"| n8
  n4 -->|"内容（被解释、求值）"| n10
  n4 -->|"表现（被渲染、播放）"| n11
```

**删除测试**：把单元整体移除后，流程仍能完整推进、只是「看不到／听不到／读不懂」，归为资源包；流程因缺少条目而无法推进或无法被正确求值，归为数据包。

| 档次 | 含代码 | 作用 | 写边 |
| :--- | :---: | :--- | :--- |
| **数据包** | 否 | 写入剧本、规则、数值等 registry 条目 | 无 |
| **资源包** | 否 | 提供图像、音频、字体、语言表等资产 | 无 |
| **插件** | 是 | 在实现位登记实现、订阅通知 | 无；声明了写边却自报为插件即拒绝 |
| **Mod** | 是 | 改写机制插槽、拦截服务、在 isolate 域内替换服务 | 有；受被写目标的 policy 约束 |

代码单元只许一个打包后的单文件 ESM 入口（附录 D Q76）。

### policy 与 Mod 的三种写边

- **`closed`**：拒绝写入，如 `kernel:loader`、`guard:report`。
- **`public`**：放行，如 `text:resolve-style`。
- **`trusted`**：放行但须提权并审计，如 `script:resolve-presentation`、`stage:resolve-composition`。提权指单元由官方清单内的发布者签名，或用户在装载裁决界面逐条看过它要写的 `trusted` 目标并同意；每次 hook 生效与摘除都记入 `guard:report`。

Mod 只能经以下三种方式产生写边，且都须先在清单 `writes` 中声明：

- `ctx.intercept('<服务名>', 配置)`：改写目标服务的解析配置；
- `ctx['<机制插槽>'].hook('before' | 'after' | 'replace', fn)`：介入机制插槽，同一插槽的 `replace` 同时只允许一个；
- `ctx.isolate('<服务名>').provide('<服务名>', 实现)`：在本单元的 isolate 域内替换服务，只影响本单元的子树。

未声明的调用直接报错；在 isolate 域之外 `provide` 一律报错；声明了却没有发生的写边在装载后核验时判为不符并卸载（附录 D Q75）。monkey patch、改原型、绕过 `ctx` 等做法不被允许，但同 realm 内技术上拦不住，只能靠发布前审阅与卸载后的观测。

### 信任裁决与独立源信任页

```mermaid
sequenceDiagram
  autonumber
  participant Shell as 内置外壳
  participant Loader as Kernel 装载器
  participant Trust as 信任页（独立源）
  participant User as 用户

  Shell->>Loader: 装载扩展单元
  Loader->>Loader: 清单解析、签名核验、guard 准入
  alt 签名无效或被撤销
    Loader-->>Shell: 拒绝（GUARD_SIGNATURE_INVALID／GUARD_PUBLISHER_REVOKED）
  else 清单外发布者、同名异钥、未签名单元或需同意的权限
    Loader->>Trust: 经专用通道请求裁决
    Trust->>User: 展示发布者、完整指纹、文件表、来源与权限
    Note over Trust: 同意按钮先锁定倒计时，默认焦点在「拒绝」，Esc 即拒绝；覆盖旧密钥须二次确认
    User->>Trust: 批准或拒绝
    Trust-->>Loader: 裁决结果（信任记录只在信任页内写入）
    Loader->>Loader: 重读信任快照后重新判定
  end
```

- **独立源**：开发时外壳在 `http://localhost:5173`，信任页在 `http://localhost:5174`。Tauri 宿主里信任页是另一个自定义协议源（Windows／Android 为 `http://trust.localhost`，其他平台为 `trust://localhost`），信任存储由 Rust 侧持有，只有信任页源的路由能读写。网页正式部署的独立子域尚未确定。
- **内置字体**：信任页只用随产物内置的思源黑体 SC 与 Source Code Pro，不经资源管线取任何资源；任何单元提供 `assets/sui/` 下的文件即被拒绝。
- **防回滚**：官方签名清单序号不大于当前清单时不予接受；撤销只拒绝新装载，已装载单元继续运行。

### 隔离翻译层

1. **隔离运行**：翻译器的入口字节只在不透明源的沙箱 iframe（只许 `allow-scripts`）启动的专用 Worker 里执行；主线程按调用时的获准目录代为读取输入，不向 Worker 交出能力对象、网络、外壳存储或原生调用。
2. **acgcore**：ZIP（存储与 deflate）、HCA 解码与字体子集化由仓库内与游戏无关的 Rust crate [`acgcore`](acgcore/Cargo.toml) 实现，构建时离线编译为 `wasm32-unknown-unknown`，只在隔离环境中实例化。
3. **预算**：墙钟默认 30 分钟、可调 30–240 分钟；输入与输出各默认 1 GiB、可调 1–8 GiB；超限即终止并销毁隔离环境。每个产物包另受单元包预算约束（单个文件 256 MiB、文件数 100,000、总量 1 GiB）。
4. **产物写出**：产物以数据包与资源包写出（Tauri 先写 `packs-staging/` 再原子改名到 `packs/`，网页写 OPFS 并最后写完成标记），**不自动装载**；装载时照常经 guard 判定，未签名产物要用户批准。

### 资源管线（Asset）

资源按虚拟路径（VPath，`assets/<ns>/<类型>/<路径>`）取用，经五段管线：① 解析来源与重定向 → ② 读取字节 → ③ 预算核对 → ④ 解码或经生成器产出 → ⑤ 缓存与交付。

- 交付形态：`bytes`、`text`、`json`（深冻结）、`texture`（`ImageBitmap`）、`stream`（PCM，带循环点）、`font`（`FontFace`，可按台词子集化）。
- 变体：字符串变体 `v` 取同目录、扩展名前插 `@v` 的文件（如 `a.png` → `a@2x.png`），没有就回退原文件。
- 失效：资源包装载、卸载、遮住已有路径，或 Asset 的实现位与机制插槽变化时，相关缓存失效并广播 `asset:on-invalidate`。

### 旗标归属与孤儿数据

- **已实现**：单元写旗标前须在清单 `flagNamespaces` 中声明命名空间，Save 记录归属（稳定 ID、版本、数据块、UTF-8 字节数、首次写入与最后认领时间、可清理性）。单元卸载只把归属标为孤儿，**不删除任何进度**；缺失单元的存档读档时只提示、保留原值。
- **未实现**：孤儿 GC（在 `boot:settled` 后扫描、不阻塞首帧、提示 UI 与用户配置）属于 Phase 4。
- Tauri 宿主启动时会清除 `packs-staging/` 下崩溃留下的未提交产物目录（附录 D Q48 修订、Q76），与存档的孤儿数据无关。

---

## 网页与 Tauri 的差异

| 项目 | 网页 | Tauri |
| :--- | :--- | :--- |
| 定位 | 功能基线 | 只补差异 |
| 渲染 | Canvas 2D（默认）；PixiJS（WebGL，按需载入） | 同网页，运行在系统 WebView 中 |
| 音频 | Web Audio（首次操作后解锁） | 同网页 |
| 存档与进度 | IndexedDB | 同网页 |
| 外部包来源 | 文件选择框选目录或 ZIP；拖入目录或 ZIP | 应用数据目录 `packs/` 扫描；桌面端原生文件选择器；拖入 |
| 翻译产物写出 | 站点私有存储（OPFS） | 应用数据目录（`packs-staging/` → `packs/`） |
| 包内代码执行 | `blob:` URL 动态 `import()` | 一次性 `advmod` 自定义协议地址 |
| 插件与 Mod | 与框架同 realm，没有技术隔离 | 同网页 |
| 翻译器 | 沙箱 iframe + 专用 Worker | 同网页 |
| 文件所有者 | 不推测，只有修改时间 | Windows 为 SID 与账户名，unix 为 uid 与用户名 |
| 信任存储 | 信任页独立源的 IndexedDB | Rust 侧持有的应用数据文件 |
| 原生路由 | — | 静态白名单；来源与按源发放的口令分别核验 |

宿主上限（请求体、并发、暂存）与外部包的读取规则见 [src-tauri/README.md](src-tauri/README.md)。

---

## 代码目录结构

```text
weftale/
├── acgcore/            # 与游戏无关的 Rust crate：ZIP、HCA 解码、字体子集化（编译为 wasm32）
├── build/              # Vite 构建插件与脚本（RPM 生成、内置包、隔离页、发布产物扫描）
├── builtin/            # 随产物内置的原创示例包
├── guardrails/         # 本机提交护栏（钩子与策略）
├── keys/               # 官方根公钥 root.pub 与已签名清单 signing-list.json
├── public/             # 静态文件与第三方许可原文（licenses/）
├── schema/             # 剧本 IR 的 JSON Schema（ir-1.schema.json）
├── src-tauri/          # Tauri 2 宿主（Rust 路由、外部包、写出器、信任存储）
├── src/
│   ├── boot/           # 启动：外壳入口 main.ts、信任页入口 trust.ts
│   ├── core/           # 已实现的 11 个根插件，各带 contract.ts 与 README
│   ├── host/           # 宿主差异（shared／web／tauri）
│   ├── isolation/      # 隔离运行的启动页
│   ├── shared/         # 跨模块的纯函数、契约类型与 IR 定义
│   ├── shell/          # 内置外壳（顶栏、播放区、离线翻译看板、设置抽屉）
│   ├── trust/          # 信任页界面与内置字体
│   └── types/          # 全局类型声明
├── test/
│   ├── contract/       # 契约测试（Node 与浏览器各跑一遍）
│   ├── fixtures/       # 自造的最小夹具
│   ├── helpers/        # 测试辅助
│   ├── host/           # 真实宿主的冒烟脚本
│   ├── ui/             # 界面测试（只在浏览器里跑）
│   └── unit/           # 单元测试
└── tools/              # 根密钥与签名清单工具
```

---

## 开发

### 前置要求

- Node.js：开发与测试使用 24.x（Windows 与 Linux 均实测 24.21）。
- Rust 稳定版：宿主代码用到 `Option::is_none_or`，需 1.82 及以上；须安装 `wasm32-unknown-unknown` 目标（acgcore 离线编译，依赖只取锁文件与本机 cargo 缓存）：
  ```bash
  rustup target add wasm32-unknown-unknown
  ```

### 应用标识与已有数据

Weftale 的应用标识为 `io.weftale.app`，新构建使用新的应用与网页存储命名空间。旧应用目录、存档、信任记录与网页数据保留在原位置，不自动迁移或删除；新构建首次运行不会自动接续旧状态。

### 运行与构建

```bash
pnpm install
pnpm run dev              # 外壳 http://localhost:5173，信任页源 http://localhost:5174
pnpm run dev:editor       # 编辑器目标：http://localhost:5173/editor.html（RPM 含 Author）
pnpm run build:debug      # 调试版前端产物
pnpm run build:release    # 发布版前端产物（剔除调试通道；给 Tauri 用，不含网页源）
pnpm run build:web -- --shell-origin=https://… --trust-origin=https://…   # 网页发布版（附录 D Q83）
pnpm run build:editor     # 编辑器产物，输出到 dist-editor/
pnpm run scan:release -- dist/   # 扫描产物或二进制中的调试标记
```

网页发布版须给出外壳源与信任页源（https、互不相同、不带路径），没给即拒绝构建；产物用相对基址，可部署到子路径，另输出 `web-shell.csp`、`web-trust.csp`、`codec-sandbox.csp` 三份 CSP，由托管方作为响应头分别下发给外壳页、信任页与隔离页。`build:release` 的产物不含网页源，被当作网页部署时启动即拒绝。生产子域仍待定（TBD 16）。release 构建要求工作区没有未提交改动。

Tauri 桌面调试版：

```bash
pnpm run build:debug
cargo run --manifest-path src-tauri/Cargo.toml --features debug-channel
```

### 根密钥与签名清单

私钥只写到仓库外的路径，工具不打印、不上传私钥；设置 `ADV_ROOT_KEY_PASSPHRASE` 时私钥以该口令加密保存。

```bash
node tools/root-keys.mjs init --private <仓库外路径> --days <清单有效天数>
node tools/root-keys.mjs sign --private <私钥路径> --days <清单有效天数> --add-publisher "<名字>=<公钥 Base64>"
```

---

## 测试

```bash
pnpm test                 # node 项目 + web 项目（系统 Edge 无头）
pnpm run test:node        # 只跑 node 项目
pnpm run test:web         # 只跑 web 项目
pnpm run typecheck
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
cargo test --manifest-path acgcore/Cargo.toml --offline
```

- 没有系统 Edge 的环境（如 WSL）：`ADV_TEST_BROWSER=webkit|chromium|firefox` 改用 Playwright 自带的浏览器。WSL 镜像网络模式下进程连不上自己的 `127.0.0.1`，另设 `ADV_TEST_HOST=127.0.0.2`；若环境里带着代理变量，跑测试前先去掉 `http_proxy`／`https_proxy`。浏览器项目的默认端口不可用时，可设 `ADV_TEST_PORT` 为 1–65535 的其他整数端口；它只覆盖 web 测试项目的监听端口。
- 真实宿主的冒烟脚本在 [test/host/](test/host/)：先以调试版启动宿主并开放 WebView2 远程调试端口 9437，再用 Playwright 连接执行，详见各脚本开头的说明。

### 测试记录

| 日期 | 环境 | 结果 |
| :--- | :--- | :--- |
| 2026-11-10 | 伤害实现、公式组合与推演；Node／系统 Edge、Windows、MuMu Android | 完整回归 1392 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 499 项共用契约通过、4 项按条件跳过，包含全部 9 项伤害实现契约。类型检查、前端及两端原生构建通过；界面表现验证来自系统 Edge，Android 为模拟器。 |
| 2026-11-10 | 主动技能等级交界、技能依赖与实际重启；Node／系统 Edge、Windows、MuMu Android | 完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。 |
| 2026-11-10 | 觉醒依赖存档与跨重启缺定义保护；Node／系统 Edge、Windows、Android | 完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。 |
| 2026-11-10（保护补充前） | Growth 觉醒、装备、技能强化；Node／系统 Edge、Windows WebView2 158、MuMu Android 15／WebView 110 | 完整回归 1322 项通过、87 项跳过；两种原生宿主各 468 项通过、2 项跳过，含新增 13 项共用契约；类型检查、前端与两端原生构建通过；页面键盘在系统 Edge 验证，跨重启缺定义保护待设计审阅 |
| 2026-11-07 | Growth／Battle 显式数值交界；属性、可选等级、公式、撤层、序列与 Save；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1296 项通过、84 项跳过（`ADV_TEST_PORT=65315`，两个 worker）；两种真实宿主各 455 项通过、2 项跳过，含全部 7 项交界契约与存档后再次开局；类型检查、前端调试构建与两端原生构建通过。觉醒、装备、技能强化与跨进程战斗续玩不在本期范围 |
| 2026-11-07 | Battle 奖励表、解析机制、幂等领取、结算页、序列与 Save 往返；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1277 项通过、83 项跳过（`ADV_TEST_PORT=65315`，两个 worker）；两种真实宿主各 448 项通过、2 项跳过，含全部 5 项奖励契约与真实存档往返；类型检查、前端调试构建与两端原生构建通过。活动日程、兑换与跨进程战斗续玩不在本期范围 |
| 2026-11-07 | Collection 图鉴、任务、商店、购买事务与 Save 往返；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1266 项通过、82 项跳过（`ADV_TEST_PORT=65315`，两个 worker）；两种真实宿主各 443 项通过、2 项跳过，Collection 与存档往返均通过；类型检查、前端调试构建与两端原生构建通过。奖励、活动日程与兑换不在本期范围 |
| 2026-11-06 | Growth 等级、强化、显式旗标、养成页与 Save 往返；Battle 策略替换生命周期；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1252 项通过、81 项跳过（`ADV_TEST_PORT=65315`，两个 worker）；两种真实宿主各 438 项通过、2 项跳过，Growth 与策略替换契约均通过；类型检查、前端调试构建与两端原生构建通过。Growth 的觉醒、装备、技能强化和 Battle 数值交界不在本期范围 |
| 2026-11-05 | Explore 地图、表现、会话内道具、寻路、界面与剧情导航；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1228 项通过、80 项跳过（两个 worker）；两种真实宿主各 432 项通过、2 项跳过，Explore 两份共用契约均通过；类型检查、前端调试构建与两端原生构建通过。真实键盘与图片纹理由浏览器界面用例核验；地图与库存不自动写 Save |
| 2026-11-05 | Battle S5 完整范围：C2、属性／统计、AUTO、会话内序列；Windows Node + 系统 Edge；Windows WebView2；MuMu Android 15／WebView 110 | 完整回归 1204 项通过、80 项跳过（两个 worker）；两种真实宿主各 424 项通过、2 项跳过，场景、AUTO 与序列契约均通过；类型检查与两端原生构建通过 |
| 2026-11-05 | Extra 受控生命周期：Windows Node + 系统 Edge；Windows WebView2；标准 Android 13／WebView 109；TypeScript、前端与原生构建 | 完整回归 1173 项通过、80 项跳过；两种真实宿主各 420 项通过、2 项跳过，其中 Extra 的 7 项均通过；类型检查与两端原生构建通过 |
| 2026-11-04 | Phase 2 完整真实章节与原生写出：Windows WebView2 157；MuMu Android 15／WebView 110 | 两端各 409 项通过，覆盖两条分支、6 次真实信任批准、三组原生写出及 173 个产物文件读回、5 个模型与 16 条语音路径；每端每分支 14 次非零 PCM 调度，三类错误为零。Q70 双语范围仍为两张各 451 条的前端语言表；Android 屏幕采集黑帧未闭合，不计为实际视觉通过 |
| 2026-11-04 | Phase 2 Android 视觉补验：标准 Android 13 x86_64／WebView 109，主显示器 | 同一真实章节验收 409 项通过；实际显示器截图可见背景与真实模型。CDP 截图省略 WebGL 层，不据此误判渲染失败 |
| 2026-11-04 | Phase 2 立绘实现切换：系统 Edge；Windows WebView2 157；MuMu Android 15／WebView 110 | 三种环境各 86 项检查通过；image 与 l2d 均分类为插件，同一立绘 ID 双向切换及真实模型像素验证通过；页面错误、控制台错误与请求失败均为零。仅覆盖单模型内存夹具，不代替完整真实章节、真实信任页或原生磁盘出口；在场模型热失效不自动重取，不记为热替换完成 |
| 2026-11-04 | Phase 2 内置资产整体替换：Node + 系统 Edge；Windows WebView2 157；MuMu Android 15／WebView 110；TypeScript | 1160 项通过、79 项跳过；两种真实宿主各 413 项通过、2 项跳过，均包含逐路径替换与回落；类型检查通过 |
| 2026-11-04 | Battle S5 首批（Q109）：Windows Node + 系统 Edge；Windows WebView2 157；MuMu Android 15／WebView 110；TypeScript 与文档检查 | 1156 项通过、79 项按环境跳过；两种真实宿主各 411 项通过、2 项按条件跳过且均含 S5；类型检查与文档检查通过 |
| 2026-10-24 | S4 技能冷却加速：Windows Node + 系统 Edge；TypeScript 类型检查 | 1130 项通过、78 项按环境跳过；包含两端技能冷却契约及图标、界面回归；类型检查通过 |
| 2026-10-24 | 系统 Edge 页面实测：冷却加速图标与中文说明、鼓舞冷却从 3 降为 1 再归零，随后完成战斗并返回剧情 | 18 项通过，页面错误 0；本轮未重测 Android／WebView2 |
| 2026-10-24 | S4 审查修复与我方主动技能重抽：Windows Node + 系统 Edge；TypeScript 类型检查 | 1114 项通过、78 项按环境跳过；包含两端重抽契约与界面回归；类型检查通过 |
| 2026-10-24 | 系统 Edge 页面实测：剧情进入战斗、聚能重抽清空旧选择且不推进回合、继续出卡至结算并返回剧情分支 | 15 项通过，页面错误 0；浏览器运行后已关闭 |
| 2026-10-23 | Battle 纵切片 S4 主体（Q101–Q105：主动技能与被动能力、开场 MP）与依赖钉版本（vitest 5.0.5）之后：Windows Node + 系统 Edge；TypeScript 类型检查 | 1096 项通过、78 项跳过；Node 与网页端分开跑也全部通过（615 通过／76 跳过、479 通过／2 跳过）；类型检查通过 |
| 2026-10-23 | 系统 Edge 冒烟（开发服务）：S1–S3 的流程之外，开战被动给苔的屏障叠在血条上、晨的主动技能「鼓舞」按名字显示、生效后我方 4 人带攻击上升且仍在第 1 回合、按钮转为冷却 | 13 项全部通过，全程无页面错误 |
| 2026-10-19 | Battle 纵切片 S3（Q100：强化状态与辅助效果、强化状态图标）：Windows Node + 系统 Edge；TypeScript 类型检查；系统 Edge 冒烟 | 1086 项通过、78 项跳过；类型检查通过；冒烟全流程通过、页面错误 0（据 Codex 会话记录） |
| 2026-10-19 | Battle 纵切片 S2（Q99：增减益与异常状态、状态图标）：Windows Node + 系统 Edge；TypeScript 类型检查 | 1053 项通过、78 项跳过；类型检查通过 |
| 2026-10-19 | 系统 Edge 冒烟（开发服务）：同 S1 的流程，另在演出中核对接力效果给的增益图标经 Asset 取到并画在名牌上（48×48） | 10 项全部通过，全程无页面错误 |
| 2026-10-19 | Battle 纵切片 S1（Q96–Q98）：Windows Node + 系统 Edge；TypeScript 类型检查 | 1023 项通过、78 项跳过；类型检查通过 |
| 2026-10-19 | 系统 Edge 冒烟（开发服务）：主页第 3 章「夜巡」→ 剧情触发 `battle:encounter` → 战场背景与 7 名单位立绘上台、Esc 开关战斗菜单 → 打到胜利 → 「继续」回剧情并按结果分支 | 9 项全部通过，全程无页面错误 |
| 2026-10-19 | DSH 交付复核之后（Q95：返回键转给信任页、画面组恢复默认、补足区不挡子按钮、九宫格保留底色、默认皮肤对话框配色）：Windows Node + 系统 Edge；TypeScript 类型检查 | 981 项通过、76 项跳过；类型检查通过 |
| 2026-10-19 | Android 模拟器（API 33 x86_64，WebView 109）：信任页开着时的返回键与 `configChanges`（Q95） | 12 项全部通过：主页与设置上返回键只关信任管理页、不退栈；剧情里开关菜单照常；改显示密度与系统字体大小后 Activity 未重建、原生桥与返回键照常（测试设备已复原） |
| 2026-10-19 | Windows WebView2 156 调试版（同一轮代码，CDP 9437）：`tauri-smoke`、`pack-writer-smoke`、共用契约 | 25 项、10 项全部通过；395 项通过、2 项按条件跳过 |
| 2026-10-19 | Android 模拟器（API 33 x86_64，WebView 109，同一轮代码）：`tauri-smoke`、`pack-writer-smoke`、共用契约 | 25 项、10 项全部通过；395 项通过、2 项按条件跳过 |
| 2026-10-19 | 系统 Edge 冒烟（默认皮肤下）：导航、设置、12 个内置界面皮肤名覆盖；对话框、存读档、历史面板在浅深两种主题下截图核对 | 全部通过。修正前：浅色主题对话框深字压在深色贴图上、工具条文字溢出，存读档与历史面板透出底下界面，章节卡片的补足区挡住「进入本章」 |
| 2026-10-19 | 内置默认皮肤（Q73、Q92）：系统 Edge 与 Android 模拟器上首启即套用，`--accent` 由内置 `#6c5ce7` 变为 `#2563eb` | 两处均列 2 个章节、皮肤名「核心内置默认皮肤」；显式不换皮后刷新不回落、选回即恢复 |
| 2026-10-19 | Battle 运行载荷与状态机（Q93）：`pnpm test` 的 `battle-runtime` 与 `battle` 用例 | 958 项通过、76 项跳过（新增 11 项：种子与封装校验、原子回滚、终局、单次结算、快照隔离、可重放） |
| 2026-10-18 | 共享 mulberry32 随机算法后：Windows Node + 系统 Edge；TypeScript 类型检查 | 948 项通过、76 项跳过；类型检查通过。新增随机用例尚未在原生 WebView 中复跑 |
| 2026-10-18 | 同步界面层交付后的回归：Windows Node + 系统 Edge；Windows Rust 宿主 | 936 项通过、76 项跳过；Rust 46 项通过 |
| 2026-10-18 | Android 32 位目录类型兼容修正：`cargo check --offline`，`armv7-linux-androideabi` 与 `i686-linux-android` | 两个目标均通过；其中 armeabi-v7a 已在应用宝上实跑（见下表），i686 尚无设备实测 |
| 2026-10-18 | Windows：Node + 系统 Edge（`pnpm test`，Q81–Q85 落地之后） | 893 项通过，75 项跳过（浏览器专用用例在 Node 下跳过） |
| 2026-10-18 | Windows：Rust（src-tauri／acgcore，同上） | 43 项／16 项通过 |
| 2026-10-18 | Windows WebView2 调试版：`tauri-smoke`、`pack-writer-smoke`（同上，含分块读取与暂存配额） | 25 项、10 项全部通过 |
| 2026-10-18 | Windows WebView2 共用契约（WebView2 156，`pnpm run test:tauri`，调试渠道开 CDP 9437） | 393 项通过，2 项按条件跳过 |
| 2026-10-18 | Linux（WSL）：src-tauri 的 `fsguard` 单独编译（unix 的 `unlinkat`／`renameat2`／`mkdirat`／`openat` 路径） | 5 项全部通过；src-tauri 其余 unix 用例需整套 Tauri 依赖，尚未在 Linux 上跑 |
| 2026-10-18 | Android：请求池的 1 GiB 在途配额与 `shutdownNow`（Kotlin，`:app:compileArm64DebugKotlin`） | 编译通过 |
| 2026-10-18 | Android 模拟器（API 33 x86_64，WebView 109）调试版：`tauri-smoke`、`pack-writer-smoke`（原生来源桥按 args 原文限长之后） | 25 项、10 项全部通过 |
| 2026-10-18 | Android WebView 109 共用契约（Phase 3 之后，`pnpm run test:tauri`） | 387 项通过，2 项按条件跳过 |
| 2026-10-18 | 电脑版应用宝（Android 13，WebView 128，Intel 平台，`x86_64` 原生）调试版：`tauri-smoke`、`pack-writer-smoke`、共用契约 | 25 项、10 项全部通过；393 项通过、2 项按条件跳过 |
| 2026-10-18 | 电脑版应用宝（同上，强制 `armeabi-v7a` 走 32 位转译）：启动、`tauri-smoke`、`pack-writer-smoke` | 启动就绪；25 项、10 项全部通过（32 位目录类型修正的实际运行验证） |
| 2026-10-18 | Android 模拟器（API 33 x86_64，WebView 109）：物理返回键逐项实跑（主页吸收、设置退栈、剧情开菜单、对话框隐藏时先恢复、模态先关） | 11 项全部通过，应用全程未退出 |
| 2026-10-18 | Windows：Node + 系统 Edge（`pnpm test`，Phase 3 界面层：导航外壳、core:home／core:settings／core:story、皮肤引擎与皮肤名全覆盖，Q84–Q90） | 936 项通过，76 项跳过（浏览器专用用例在 Node 下跳过） |
| 2026-10-18 | 系统 Edge 冒烟（开发服务）：主页→进入本章→Esc 菜单→返回主页、栈底 Esc 吸收；设置界面五组、恢复确认、主题联动、Esc 退栈；真实应用里逐个打开 12 个内置界面核对皮肤名覆盖 | 全部通过 |
| 2026-10-17 | Linux（WSL Ubuntu 24.04）：Node、WebKit 27.2、Firefox 157（P1 修复之前） | 414 项、391 项（跳过 6 项）、395 项全部通过 |
| 2026-10-16 | Windows WebView2（Edge 156）共用契约 | 300 项通过（Phase 1 时） |
| 2026-10-16 | Android WebView 109 共用契约 | 144 项通过（Phase 1 时） |

尚未覆盖：

- Linux 版 Tauri 原生程序（需 webkit2gtk 开发库与 WebDriver 驱动）；
- macOS 与 iOS（暂无设备）。

Linux 版 Chromium 在 WSL 镜像网络下大量并发加载模块时不稳定，同一引擎在 Windows Edge 上全部通过，记为环境问题。

---

## 协作约定

- 设计文稿是最高指示，只在开发者本机保留，不进任何仓库；接口与名词的改动须先经开发者授权修改文稿，再改代码。
- 文档、注释、提交正文一律中文；代码标识符保持英文。
- 直接推 `main`，一个功能一条提交，提交时 `pnpm test` 全绿；提交须 SSH 签名。

### 接口命名

| 类别 | 命名 | 示例 |
| :--- | :--- | :--- |
| 大插件契约版本 | `<大插件名>@<主版本>` | `scriptplay@1`、`asset@1` |
| 服务 | `<域>:<名>` | `script:vm`、`save:slots` |
| 通知 | `<域>:on-<事件>` | `script:on-choice`、`audio:on-voice` |
| 机制插槽（改写型） | `<域>:<动词>-<对象>`，动词只取 `resolve-`、`filter-`、`render-`、`compute-` | `script:resolve-presentation`、`text:compute-measure` |
| 实现位 | `<域>:<名>@<主版本>` | `stage:cast-renderer@1` |
| 能力 | `caps:<名>` | `caps:fs-read`、`caps:raw-bytes` |

---

## 许可与致谢

### 代码许可

框架代码以 **[GNU Affero General Public License v3.0](LICENSE)** 授权。

### 应用图标

Weftale · 织叙的原创标识与各平台应用图标随项目以 **AGPLv3** 授权。图标来源与生成方式见 [src-tauri/icons/README.md](src-tauri/icons/README.md)；第三方组件与字体仍适用各自许可。

### 第三方组件

| 组件 | 用途 | 许可 |
| :--- | :--- | :--- |
| [Cordis](https://cordis.moe/) | 插件内核与生命周期 | MIT |
| [Tauri](https://tauri.app/) | 桌面与移动端宿主 | MIT／Apache-2.0 |
| [PixiJS](https://pixijs.com/) | Stage 的 Pixi 合成器（按需载入） | MIT |
| [@noble/ed25519](https://github.com/paulmillr/noble-ed25519) | 两端统一的 Ed25519 验签（许可原文见 `public/licenses/`） | MIT |
| [miniz_oxide](https://github.com/Frommi/miniz_oxide) | acgcore 中的 deflate 解压 | MIT／Apache-2.0／Zlib |
| 思源黑体 SC、Source Code Pro | 信任页内置字体（许可原文见 `src/trust/fonts/`） | SIL Open Font License 1.1 |
| Unicode confusables 18.0.0 | 发布者名称的易混字符检查（许可原文见 `build/unicode/`） | Unicode License |

## 源码阅读与文档站

从[中文源码阅读路径](repo-docs/README.md)进入[启动校验主流程](repo-docs/walkthroughs/one-real-run.md)，再用[代码地图](repo-docs/code-map.md)定位修改。范围限定在启动交接，业务插件和旧测试记录保留原有专题，不声明本轮双端验收。

现有 VitePress 已接入同一份指南，正文以 repo-docs 为单一来源。仓库根执行：

```sh
pnpm --dir docs-site install --frozen-lockfile
pnpm --dir docs-site run docs:dev
pnpm --dir docs-site run docs:build -- --outDir D:/Projects/CyberNova2333/temp/weftale-docs-20261102
```

其他克隆请把输出参数换成自己的独立绝对目录；本轮不覆盖正在预览的 .vitepress/dist、不推进全站内容基线，也不部署。维护方式见 [文档站说明](docs-site/README.md)。
