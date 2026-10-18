---
title: 当前状态与测试
description: 各阶段状态、测试记录、证据位置与尚未覆盖的平台，以及「已完成」的判定标准。
---

# 当前状态与测试

本页回答三个问题：现在处于什么状态、依据是什么、还有哪些环境没有验证。状态不是主观进度百分比，而是由**契约测试与出口条件**共同判定的结果。

## 「已完成」的定义

一个阶段标记为「已完成」，必须同时满足：

1. 该阶段登记的全部交付物已实现；
2. 该阶段的专属出口条件逐项核验；
3. **网页与宿主两端的契约测试都通过**；
4. 通用出口条件（接口登记、四档归属、guard 判定、两端测试）满足。

只在 Node 下通过、只在浏览器里手动操作成功、或只在单一宿主上跑通，都不构成「已完成」。测试数量增加也不自动改变状态。

## 状态快照

| 阶段 | 状态 | 判定依据 | 详情 |
| :--- | :---: | :--- | :--- |
| Phase 0 内核与契约 | 已完成 | 拒绝矩阵与装载闭环在两端通过；Rust 与宿主冒烟通过 | [Phase 0](/phases/phase-0) |
| Phase 1 翻译层与剧本播放 | 已完成 | 剧本 IR、隔离翻译、VM、分支与存档的契约测试在两端通过 | [Phase 1](/phases/phase-1) |
| Phase 2 演出与音频 | 测试中 | 功能链路与多数契约测试通过；两项功能性出口条件、多平台复跑与两端测试记录未闭合 | [Phase 2](/phases/phase-2) |
| Phase 3 玩法与内容 | 实现中 | 仅有战斗生命周期外壳与界面层接口；玩法出口条件均未闭合 | [Phase 3](/phases/phase-3) |
| Phase 4 进度进阶与平台适配 | 未实现 | 无本阶段实现 | [Phase 4–6](/phases/phase-4-6) |
| Phase 5 在线与运营 | 未实现 | 无本阶段实现 | [Phase 4–6](/phases/phase-4-6) |
| Phase 6 创作与后台 | 未实现 | 仅有 Phase 1 的 `editor:doc` 文档模型 | [Phase 4–6](/phases/phase-4-6) |

## 测试记录

| 日期 | 环境 | 结果 |
| :--- | :--- | :--- |
| 2026-10-18 | Windows：Node 与系统 Edge，`npm test -- --run` | 126 个测试文件通过，2 个跳过；881 项通过，74 项跳过 |
| 2026-10-18 | Windows：`npm run typecheck` | 通过 |
| 2026-10-18 | Windows：Rust（`src-tauri`，`debug-channel`） | 43 项通过 |
| 2026-10-18 | Windows：Rust（`acgcore`） | 16 项通过 |
| 2026-10-18 | 文档站构建、内容卫生与内部链接检查 | 全部通过 |
| 2026-10-17 | Windows：Node + 系统 Edge，全量契约 | 820 项通过，69 项跳过（浏览器专用用例在 Node 下跳过） |
| 2026-10-17 | Windows：Rust（`src-tauri` 与 `acgcore`） | 35 项与 16 项通过 |
| 2026-10-17 | Windows WebView2 调试版：宿主冒烟 | 25 项、10 项全部通过 |
| 2026-10-17 | Linux（WSL）：`src-tauri` 的 `fsguard` 单独编译 | 3 项全部通过；其余 unix 用例尚未在 Linux 整套运行 |
| 2026-10-17 | Linux（WSL Ubuntu 24.04）：Node、WebKit、Firefox | 414 项、391 项（跳过 6 项）、395 项通过；该轮为修复前基线，不作为当前结论 |
| 2026-10-16 | Windows WebView2（Edge 156）：Phase 1 共用契约 | 300 项通过 |
| 2026-10-16 | Android WebView 109：Phase 1 共用契约 | 144 项通过 |

记录只写环境与结果，不写提交哈希或本机路径。跨日期的记录不能互相替代：较新的修复不会自动让旧环境的结论继续有效。

## 测试层级

| 层级 | 位置 | 覆盖内容 | 是否算两端证据 |
| :--- | :--- | :--- | :---: |
| 单元测试 | `test/unit/` | 纯函数、解析、边界条件 | 否 |
| 契约测试（Node） | `test/contract/` 的 node 项目 | 无浏览器依赖的契约路径 | 一半 |
| 契约测试（Web） | `test/contract/` 的 web 项目 | 浏览器环境下的同一契约 | 一半 |
| 界面测试 | `test/ui/` | 外壳与渲染交互，只在浏览器运行 | 否 |
| Rust 测试 | `src-tauri/`、`acgcore/` | 宿主路由、文件守卫、解码与子集化 | 否 |
| 宿主冒烟 | `test/host/` | 真实 Tauri 宿主的装载、播放、写出与信任流程 | 是（宿主侧） |
| 产物扫描 | 构建流程 | 发布产物中的 dev 挂载符号、调试通道残留 | 否 |

「两端契约测试」指上表中的契约测试 node 与 web 两个项目，加上真实宿主冒烟所验证的同一批契约路径。Rust 测试和产物扫描是必要补充，但不能单独把阶段推成「已完成」。

## 各阶段证据

| 阶段 | 主要测试文件 | 说明 |
| :--- | :--- | :--- |
| Phase 0 | `kernel.test.ts`、`guard.test.ts`、`manifest.test.ts`、`signing-list.test.ts`、`host-switch.test.ts`、`dropped-input.test.ts`、`listing-limit.test.ts`、`boot-deadline.test.ts`、`web-origins.test.ts`、`registry-incremental.test.ts` | 装载、拒绝、签名、宿主切换、启动期限、网页源与输入边界 |
| Phase 1 | `ir.test.ts`、`isolated-codec.test.ts`、`translate.test.ts`、`asset.test.ts`、`scriptplay.test.ts`、`chapters.test.ts`、`i18n.test.ts`、`notify.test.ts`、`save.test.ts`、`author.test.ts` | IR、隔离翻译、播放、章节、语言、通知与存档 |
| Phase 2 | `asset-media.test.ts`、`isolated-media.test.ts`、`stage.test.ts`、`stage-director.test.ts`、`audio.test.ts`、`text.test.ts`、`text-fonts.test.ts`、`graphemes.test.ts`、`autoplay.test.ts`、`presentation.test.ts` | 表现层、音频、媒体取消、文本分段与字体、演出改写 |
| Phase 3 | `battle.test.ts`、`platform.test.ts` | 战斗外壳与界面层接口登记 |
| Phase 4–6 | — | 尚无本阶段测试 |

测试文件存在不代表覆盖完整；具体覆盖范围以测试断言与出口条件核验记录为准。

## 平台覆盖矩阵

| 环境 | Phase 0 | Phase 1 | Phase 2 | Phase 3 | 说明 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Windows：Node + 系统 Edge | 通过 | 通过 | 契约通过 | 部分 | 当前主验证环境 |
| Windows WebView2 | 通过 | 通过（Phase 1 基线） | 未复跑 | 未运行 | Phase 2 之后未重新执行共用契约 |
| Android WebView | 未单独记录 | 通过（Phase 1 基线） | 未复跑 | 未运行 | 需在 Phase 2 后重新执行 |
| Linux：Node／WebKit／Firefox | 通过 | 通过 | 未完整记录 | 未运行 | 契约可在非 Edge 引擎运行 |
| Linux：Tauri 原生 | 未覆盖 | 未覆盖 | 未覆盖 | 未覆盖 | 需要 webkit2gtk 开发库与 WebDriver |
| macOS／iOS | 未覆盖 | 未覆盖 | 未覆盖 | 未覆盖 | 暂无设备 |

## 尚未覆盖的平台

以下缺口直接影响「已完成」的判定，必须在对应阶段闭合：

- **Phase 2 之后的 Android 与 Windows WebView2 共用契约复跑**：Phase 1 基线的通过记录不能证明 Phase 2 新增的表现层与音频契约在 WebView 中成立。
- **Linux 版 Tauri 原生程序**：目前只单独编译并测试了 `fsguard` 的 unix 路径；整套 Tauri 宿主尚未在 Linux 上运行。
- **macOS 与 iOS**：暂无设备，未做任何原生验证。
- **真实输入设备**：触摸、手柄与多指手势属于 Phase 4，尚无验证记录。
- **真实在线环境**：账号、支付与热更新属于 Phase 5；未来也只能用可复现的替身服务做契约测试，不能把生产配置写进文档。

## 复跑与状态更新

阶段状态只在以下条件满足时更新：

1. 先跑 `npm test`，确认 node 与 web 两个契约项目都通过；
2. 再按需跑 `npm run typecheck`、Rust 测试与宿主冒烟；
3. 把日期、环境与结果补进测试记录；
4. 对照阶段页的出口条件逐项勾选；
5. 只有两端证据与出口条件都齐备，才把状态改为「已完成」。

Phase 2 当前保持「测试中」，直到「image 与 l2d 可切换且皆为插件」「全部演出资产可被资源包整体替换」、Phase 2 后的多平台复跑与两端契约测试记录闭合。Phase 3 保持「实现中」，直到战斗结算、玩法模块位与第三方小插件范例通过出口条件。

## 已知环境问题

- Linux 版 Chromium 在 WSL 镜像网络下大量并发加载模块时不稳定；同一引擎在 Windows Edge 上全部通过，因此记为环境问题，而不是契约失败。
- 没有系统 Edge 的环境可改用 Playwright 自带浏览器；WSL 镜像网络下需要调整测试主机地址，并在跑测试前移除代理变量。
- 宿主冒烟需要以调试版启动宿主并连接调试通道；发布版不注册、不监听调试接口。
- Android 请求桥的本轮限额与销毁处理尚未在 Android 设备上做构建和运行验证；当前 Windows Rust 与前端测试不能替代该平台证据。

## 相关页面

- [阶段总览](/phases/)
- [Phase 0](/phases/phase-0)
- [Phase 1](/phases/phase-1)
- [Phase 2](/phases/phase-2)
- [Phase 3](/phases/phase-3)
- [Phase 4–6](/phases/phase-4-6)
- [快速开始](/guide/)
- [安装、运行与构建](/guide/install)
- [故障排查](/guide/troubleshooting)
- [参与贡献](/project/contributing)
