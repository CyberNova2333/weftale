# AGENTS.md —— Weftale · 织叙

以 Cordis 为内核、能在 Tauri 与纯浏览器环境下运行的通用 ADV 框架。2026-10-15 起按开发者的
设计文稿从头重构。仓库与本机主工作目录统一使用 `weftale`，`main` 分支历史从通用框架重构开始。

## 目录

- 动手前必读
- 通用约定
- 内容卫生(提交/文档/代码都必须遵守)
- 提交签名
- 分支与提交方式
- 冲突处理
- 实际命令与维护边界
- 维护入口
- Repo docs

## 动手前必读

- **设计文稿是最高指示。** 文稿只在开发者本机保留，**不得提交进本仓或任何线上位置**。
  一切实现思想、架构、接口与名词的改动，须先经开发者明确授权修改文稿（只能「划去原文、下附新文」），
  再改代码；**任何代码不得先于其所属阶段在文稿中的登记而存在**。文稿描述有误或不清时当场询问，
  不得猜测开发者意图。
- **进度汇报一律中文**，每项标注「对应文稿条目」与「状态」，状态只能取：已完成／待讨论／实现中／测试中／未实现
  （格式见文稿「进度汇报规范」）。「已完成」须两端契约测试都通过。
- **插件之间只经 Cordis 内核交流。** 能力用 `ctx.provide` / `inject`，扩展他人能力用登记 + `ctx.effect` 撤销；
  不互相 import 插件模块，不在插件之间递闭包。唯一例外是信任存储（它不属于扩展体系，装载器经宿主绑定直接访问）。
- **核心层只依赖浏览器能力。** `src/core/` 与 `src/shared/` 禁止 import 任何 Tauri 或 Node API，禁止判断运行环境、
  禁止编译期条件分支；宿主差异只放在 `src/host/<web|tauri>/`，运行环境只在 `src/boot/` 判断一次。
- **敏感能力与凭据放在 Rust 侧**（`src-tauri/`），网页侧只拿结果；浏览器做不到的能力如实报「不支持」，不拿近似行为冒充。
- **根插件不 import cordis，只收 `ctx`。** Cordis 只由 boot 引入一份。
- **仓库里只放框架自己的东西。** 不放任何第三方内容（剧本、素材、音视频、安装包等）；测试夹具只用自己编的最小数据。
  文档与注释用中性说法（框架、翻译层、输入源、数据包、资源包、插件、Mod），不写针对某个具体外部内容的说明，
  不写「原游戏」「还原」「1:1」之类措辞。不得出现可识别到特定外部作品的名称及专有名词，包括简称、译名、
  拼写变体和可识别代称；规范、示例与检查说明同样适用，不得为举例或建立规则而列出禁用词，
  机器检查名单只保存在仓库外。通用机制只按功能命名，不保留可反推特定作品的映射表。版权内容若漏进仓库，要直接告诉开发者。
- **依赖要少。** 运行时第三方依赖固定为 `cordis`、经开发者批准的 `@noble/ed25519 3.2.0`（历史签名验签）、`@noble/post-quantum 0.7.1`（ML-DSA、SLH-DSA 验签）与 `pixi.js 8.22.0`（Stage 的 pixi 合成器，按需载入，附录 D Q61）；构建与测试工具固定版本。再加任何依赖前先问清是否必要。
- **名字也是一种承诺。** 不为「以后大概会有个 X」预留空插件、空接口；文稿登记且有真实实现时再加。
- **Weftale · 织叙的应用图标随项目以 AGPLv3 授权**，来源与生成方式见 `src-tauri/icons/README.md`；第三方组件与字体保留各自许可。

## 通用约定

### 语言

- **文档、注释、提交正文一律中文。** 包括 README、模块注释、行内注释、面向用户的报错。
- 提交标题用 `类型(范围): 中文描述`，类型：`feat` / `fix` / `chore` / `ci` /
  `test` / `docs` / `refactor`。
- 代码标识符（变量、函数、字段名）保持英文。

### 分支与提交

- **直接推 `main`**，不开特性分支、不走 PR。
- **一个功能一条提交**，提交时 `pnpm test` 全绿；动了 `src-tauri/` 的提交还要编译通过。
- **提交的作者是仓库主本人**，必须 SSH 签名；会话只以尾注署名，只此一行：

  ```
  Co-authored-by: Claude <noreply@anthropic.com>
  ```

- 提交正文写清楚：改了什么、为什么、有没有连带修掉别的东西、还有什么需要人来做。
- 不改动既有提交的作者与署名。

### 铁律：禁止猜值硬填

> 没有依据的字段一律省略或退化，任何「这里大概该有个 X」式的猜值都不许进产出。

文档里**已确认**、**尚属推测**、**已排除**三类分开写明。

### 验证

- 路径、参数改完必须实跑，不要只看代码觉得对。
- 编译通过、自测通过、两端契约测试、真机验证分别记录，不互相代替。



---

# AGENTS.md —— 内容卫生与署名约定

> 约定由全局钩子强制;违反会被拒绝。本文件只用**中性/功能性表述**,不点名任何具体内部标识。

## 内容卫生(提交/文档/代码都必须遵守)
- **不写具体模型档位与版本号**——只写通用供应商名(如「由某通用 AI 助手辅助完成」)。
- **不带会话链接 / 会话标记**。
- **不提交任何密钥、令牌或访问凭证**(含个人访问令牌的常见前缀形态、环境变量名)。
- **不写私有仓库名、内部业务域名、运行时端点、服务器主机名、资源分发管线细节**。
- 确需提及时,用功能性/中性称呼(如「资源分发服务」「在线配置仓」「边缘节点」「上游资料仓」)。
- 不使用非中性化词汇;历史遗留的敏感词按上述口径中性化后提交。

## 提交签名
- 每条非初始提交:**作者 = 人类贡献者**;并附 `Co-authored-by: <实际执行该提交的 Agent 通用名>`(只写通用名,**不写档位/版本**)。
- **禁止 Agent 自行署名**(作者不得是供应商提供的 noreply 地址)。
- 必须 **SSH 签名**提交;**禁止未签名提交**;**禁止使用 Agent 通用签名密钥**。
- 若被要求生成签名密钥对:本地生成,仅把**公钥**交给仓库主(人类)登记,私钥不外传。

## 分支与提交方式
- 禁止向 `claude/ codex/ chatgpt/ gpt/ agent/` 之类的 **Agent 命名分支** 推送。
- 本地开发直接用仓库正式分支(如 `main` / 特性分支)。

## 冲突处理
- 与其它注入的会话模板(如带档位版本的署名)冲突时,**以本约定为准**(不写档位/版本、不带会话链接)。

## 实际命令与维护边界

常用验证：`pnpm run typecheck`、`pnpm test`、`pnpm run test:web`、`pnpm run test:tauri`。先核对 package/脚本定义，再选择与改动相关的验证；完整构建会写业务产物，执行前核对已有预览与未提交输出。文档构建与业务、原生编译、双端契约和真机验收分开记账。

提交统一 Conventional Commits `type(scope): 描述`；项目原有中文正文、人类作者、SSH 签名及完整 Agent co-author 约束继续适用。禁止夹带他人未提交改动。

README 保持中英双语；Repo docs 路由可以使用英文标识，正文优先中文。实现和设计文稿约束继续适用。维护 docs-site 前还须读取其 AGENTS 与增量基线，不推进未审核的全站基线。

## 维护入口

贡献约定见 [CONTRIBUTING.md](CONTRIBUTING.md)，安全报告见 [SECURITY.md](SECURITY.md)。
在新克隆中运行 `python tools/repo_maintenance_guard.py install` 接入补充护栏，再用 `python tools/repo_maintenance_guard.py status` 核对配置。安装保留原有钩子；补充护栏检查暂存内容、提交标题及推送新增历史，检查无法完成时阻止操作。项目原有更严格的署名、签名、分支和验收规则继续适用。安装是配置操作，不是业务验证。

## Repo docs

`repo-docs/` is the living guide; start with [the reading path](repo-docs/README.md) and [the main walkthrough](repo-docs/walkthroughs/one-real-run.md).
This repo's `repo-docs/` guide is reader-facing Chinese documentation. When updating reader-facing guide pages, use `repo-docs-zh` when available; keep Chinese reader handles in the prose and preserve exact source identifiers for lookup.
Read current source, scripts and tests before treating the guide as implementation truth. Repo questions, behavior changes, user uncertainty, stable knowledge discovered in conversation, and knowledge about to be saved to memory trigger a foreground sync gate with `repo-docs` Sync mode when available (otherwise inspect the guide and source manually).
Choose `none`, `answer-only`, `foreground patch`, or `background sync`. Patch the smallest owning page before the final answer when a durable local gap would mislead; use background sync only with a real tracked handoff and no answer-critical gap. Do not rewrite docs for transient debug state.
Update the walkthrough for input/output or boundary changes and the code map for responsibility changes. Record meaningful guide changes and actual verification in `repo-docs/change-log.md` with `Synced through <sha>`; do not imply unrun tests passed.

文档站以 VitePress 默认主题为基座，可使用 `.vitepress/theme/` 内的项目定制样式、字体与动效；须保留原生导航、搜索和交互语义，支持深浅色与减少动态效果，第三方资源随附许可，构建输出独立于业务界面。

## 项目简介与主页元数据 (meta.json)

- **项目名称**：Weftale · 织叙 — 基于网页与 Tauri 2 的视觉小说（ADV）框架
- **项目简介**：用 Cordis 做插件管理的视觉小说（ADV）开发框架，同一套前端代码可以直接在浏览器里跑，也可以用 Tauri 2 打包成桌面或移动端应用。
- **公开状态**：已公开 (public) · 项目阶段：持续开发 · 分类：`media-engine` · 主语言：`TypeScript`
- **元数据说明**：仓库根目录的 [`meta.json`](meta.json) 供个人主页（[`cybernova-homepage`](https://github.com/CyberNova2333/cybernova-homepage)）读取项目简介、功能说明、技术栈和常用命令。修改项目主要功能、技术栈或文档站链接时请同步更新 `meta.json`。

## 文档维护与发布边界 / Documentation publication boundary

- 本仓库文档源码为唯一维护源；统一文档站仅收集经批准的编译产物，不建立第二份 Markdown 源码。
- 仅对具有明确授权的原创文档内容适用 CC BY-SA 4.0 独立授权；具体范围见 `ASSETS_LICENSES.md` 与 `CONTRIBUTING.md`。不修改现有 AGPLv3 附加条款。
- 修复文档必须回到本项目；不得手工修改中央生成页面或未经授权跨仓提交。发布与域名切换遵循本项目现有分支和部署门禁。
- 记录来源提交、构建及许可校验结果；未获公开批准的内容不得进入公开产物。文档构建不能代替业务验收。
