---
title: Author 创作与后台
description: Author 大插件 author@1 的 editor:doc 草稿模型、接口声明与编辑器构建目标。
---

# Author（创作与后台）

Author 承载创作与后台能力。当前在内置编辑器工作台中已落地 `editor:doc`（含多图多章节只读查询）、单章与整项目标准 `bundle`（多图多章节、资源与可选签名命令插件）导出读回、媒体／多语言／控件皮肤／扩展工坊工作区、全项目同构试玩、`ops:console` 与 `telemetry:sink`；第三方扩展视图位 `editor:view@1` 与埋点接收位 `telemetry:sink-impl@1` 保持声明并默认空缺。本插件只进入 editor 构建目标的根插件名单，游戏运行时产物不含它。

## 顶部信息表

| 项 | 内容 |
| :--- | :--- |
| 契约版本 | `author@1` |
| 当前状态 | 已完成 |
| 源码目录 | `src/core/author` |
| 页面定位 | 说明草稿与多图多章节工作区的编辑导出语义、扩展访问边界、运营配置／匿名埋点约束及实现位空缺状态 |

## 职责

负责：

- 以内部剧本 IR 为文档的草稿模型，支持「积木」「并排」「代码」同步与节点、边、入口编辑；
- 多图多章节整项目工作区编排（跨图连线核验、`after`/`before` 章节顺序与成环/锚点检查、`requires`、`flagNamespaces`）、聚合媒体／多语言／控件皮肤资源、可选附带发布者签名的命令插件，以及按 `units/assets` → `units/plugins/<id>` → `units/data` 导出与跨会话读回标准 `bundle`；
- 由调用方显式发起的 IR v1 校验、单节点预览与单章／全项目同构试玩；
- 草稿保存与正式输出的区分，以及单章数据包与扩展工坊输出；
- 仅进编辑器构建的运营配置控制台（`ops:console`）与默认关闭的零 PII 匿名埋点接口（`telemetry:sink`）；
- 声明节点展示钩子、变更通知与第三方扩展视图／埋点接收实现位。

不负责：

- 游戏运行时的正式存档、结算推进与长期演出状态；
- 允许未声明或带写边的 Mod（含 `editor:resolve-node` 钩子）自动随整项目 `bundle` 打包分发；
- 游戏运行时端的在线运营接口，在线服务见 [Online 大插件](/plugins/online)。

## 对外接口

名称与 policy 以 `src/core/author/contract.ts` 为准。

| 名称 | 类别 | policy | 说明 |
| --- | --- | --- | --- |
| `editor:doc` | 服务 | `closed`（读方法 `public`；写与导出方法 `closed`） | 草稿与项目查询／编辑操作，写方法仅供内置编辑器经 `AuthorControl` 调用 |
| `ops:console` | 服务 | `closed`（只读/校验方法 `public`；管理发布方法 `closed` `async`） | 6 类运营配置本地校验、离线 JSON 导出与受控远端发布 |
| `telemetry:sink` | 服务 | `closed`（`status`/`auditLog` `public` `async`；`record` `trusted` `async`；开关与配置管理 `closed` `async`） | 默认关闭（`enabled: false`）、7 天 TTL 零 PII 白名单匿名埋点与审阅日志 |
| `editor:resolve-node` | 机制插槽 | `trusted` | 在预览与试玩时调整积木标题与已有参数提示，不改写原始草稿 |
| `editor:on-doc-change` | 通知 | — | 载入或修改成功后发出 `{ graphId }` |
| `editor:view@1` | 实现位（single） | `public`、`onUnload: vacant`、`selectPolicy: never` | 预留扩展视图实现位，当前默认空缺 |
| `telemetry:sink-impl@1` | 实现位（single） | `public`、`onUnload: vacant`、`selectPolicy: never` | 第三方匿名埋点接收实现位，当前默认空缺 |

### `editor:doc` 方法

只读查询方法（`mode: 'read'`、`policy: 'public'`）：

- `inspectBlockPalette()`：返回内置积木及已获准命令集指令的模板副本。
- `snapshot()`：返回当前剧图草稿的结构化克隆副本；尚未载入时返回 `undefined`。
- `validate()`：按 IR v1 校验当前草稿，返回 `{ ok: true }` 或 `{ ok: false, code, detail }`。
- `saveDraft()`：原样输出当前草稿文本。
- `checkIrCompatibility(ir)`：校验剧本版本或包清单兼容范围，不兼容时抛出错误。
- `projectSnapshot()`：返回当前整项目只读快照，包含当前激活剧图 ID（`activeGraphId`）、全部剧图拷贝（`graphs`）、章节编排（`chapters`）与项目声明的旗标命名空间（`flagNamespaces`）。
- `listGraphs()`：返回当前项目中按 ID 排序的字符串数组（`string[]`）；剧图副本见 `projectSnapshot().graphs`。
- `listChapters()`：返回当前项目中全部章节的定义副本（含 `id`、`title`、`entry`、`after`/`before`、`requires`）。

编辑与导出方法（`mode: 'write'`、`policy: 'closed'`，经 `AuthorControl` 仅限内置编辑器调用）：

- `load(草稿)`：接受未完成的 JSON 对象，显式声明过高或不受支持的 `ir` 时拒绝并保持原稿。
- `setEntry(nodeId)`、`putNode(id, node)`、`removeNode(id)`、`addEdge(edge)`、`removeEdge(index)`：变更当前剧图结构。
- `exportFormal()`：先校验，通过后输出规范化文本。
- `exportDatapack(options, format)`：从当前剧图导出单章数据包（ZIP 或目录）。

## 关键语义

### 草稿优先，校验显式

- 编辑操作本身不触发校验，草稿可以暂时不完整。
- 删除仍被引用的节点是允许的；引用完整性只在 `validate()` 或 `exportFormal()` 时暴露。
- 只拒绝非 JSON 数据等形状错误，例如不可结构化克隆的值、非对象草稿、非对象节点或边。
- `validate()` 由调用方显式发起；编辑预览不会自动触发。
- 校验失败时返回错误码与详情；正式输出失败时抛出带错误码的异常。

### 积木工作区操作

工作台默认打开积木视图。宽屏将分类积木库、当前节点脚本和实际节点预览分成三个区域；窄屏按同一顺序纵向排列。「并排」和「代码」仍可用于查看与编辑同一份 IR JSON。

- 从积木库拖到脚本开头、两条指令之间或末尾，在高亮插槽松开放置；拖动已有积木的手柄可调整顺序。点击模板会在节点的结束指令前添加，避免新内容落在结束之后。
- 键盘聚焦模板或手柄后按空格或 Enter 拿起，用上下方向键选择插槽，Home / End 移至首尾，再按 Enter 或空格放置；Esc 取消，Tab 离开也会取消。触屏使用同一插槽和放置流程。
- 拖动过程中只显示落点与浮动提示，确认有效插槽才写入草稿。移到脚本外松开、指针取消、切换视图或离开页面均不会提交本次拖动；表单输入与文本选择仍可正常使用。
- 条件编辑可组合 `all`、`any`、`not` 与 `flag`，嵌套条件沿用现有 IR 表达。代码尚有无效 JSON 时保留原文，并暂停积木写入，修正后继续同步。

节点预览继续使用正式播放实现。修改积木会更新预览；完整试玩与正式导出仍须通过原有校验。这里的拼接用于编辑本框架的指令序列，不引入另一套工程格式或虚拟机。

### 草稿保存与正式输出

| 方法 | 是否校验 | 输出 | 用途 |
| --- | :---: | --- | --- |
| `saveDraft()` | 否 | 当前草稿的 JSON 文本 | 编辑中的临时保存 |
| `exportFormal()` | 是 | 通过 IR v1 校验后的规范化 JSON | 交给运行时的正式产物 |

两者是不同行为，不能互相替代。`exportFormal()` 不通过校验就不输出任何正式文本。

### 边序号

`removeEdge(index)` 按当前数组序号删除。删除后其后的序号前移，调用方应重新取 `snapshot()` 再决定下一次删除，不能沿用旧序号。

### 变更通知

`editor:on-doc-change` 在草稿载入与每次修改成功后发出，载荷为 `{ graphId }`。草稿没有字符串 `id` 时，`graphId` 为 `undefined`。

### 多图多章节项目工作区与整包 `bundle`

内置编辑器通过 `AuthorControl` 提供多图多章节整项目工作区（`createProjectWorkspace` 与 `readProjectBundle`），不向外部扩展开放写入接口：

- **多图与章节校验**：核对每张剧图的 IR v1 合法性与跨图连线目标存在性，核对章节的 `entry` 引用、`after`/`before` 排序无缺锚点、无重复锚点、无环路以及合法的 `requires` 条件，并合并媒体（PNG／音频）、多语言文本表与可选控件级皮肤（皮肤在同源隔离 `<iframe>` 中实时预览）。
- **可选签名命令插件与紧凑产出**：可附带已在扩展工坊通过发布者签名核验的命令小插件；显式拒绝任何 `kind === 'mod'`、带写边或挂接 `editor:resolve-node` 钩子的扩展。导出标准 `kind: "bundle"` ZIP 或目录按 `units/assets` → `units/plugins/<id>` → `units/data` 紧凑顺序组织，可直接由游戏 `KernelControl.load()` 一次装载，也可跨会话读回继续编辑或启动全项目同构试玩。

### 构建目标

- 本插件只进入 editor 构建目标的根插件名单：`pnpm run build:editor` 输出 `dist-editor/`。
- 游戏运行时产物 `dist/` 不含 Author 及其工作区、`ops:console`、`telemetry:sink` 或整项目／皮肤导出逻辑。
- 开发时 `pnpm run dev:editor` 启动编辑器目标。
- 编辑器直接复用运行时的 IR 与 VM 进行节点预览、单章与全项目同构试玩，不另建文档模型。

## 当前实现范围

- **已完成**：`editor:doc` 读写契约与 `projectSnapshot`／`listGraphs`／`listChapters` 只读项目查询、多图多章节整项目工作区与 `bundle`（ZIP／目录）导出读回、单章数据包与媒体／多语言／控件皮肤（含隔离实时预览）／工坊插件工作区、单节点预览与全项目同构试玩、`editor:resolve-node` 节点提示钩子、`ops:console` 运营配置与 `telemetry:sink` 默认关闭零 PII 匿名埋点，已通过浏览器、Linux、Windows 11、Android 14 与 macOS 端测试。
- **可选实现位**：第三方扩展位 `editor:view@1` 与 `telemetry:sink-impl@1` 在没有外部插件登记时默认空缺（`selectPolicy: 'never'`）。
- **注意**：单步编辑操作不自动触发整图校验是设计行为；需要完整性时由调用方显式调用 `validate()`，或由正式导出与整项目导出前执行完整核验。

## 相关链接

- [插槽与实现位](/concepts/slots)：`editor:view@1` 等 single 实现位的空缺语义。
- [policy 与写边](/concepts/policy-and-writes)：`trusted` 服务与 `public` 实现位的差别。
- [装载管线与 guard](/architecture/loader-guard)：editor 构建目标如何只装载 Author 而不影响运行时。
- [剧本 IR](/concepts/ir)：`editor:doc` 直接使用的文档格式。
- [剧本 IR v1 Schema](/reference/ir-schema)：`validate()` 与 `exportFormal()` 的校验依据。
