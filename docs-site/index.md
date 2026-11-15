---
layout: home

hero:
  name: Weftale
  text: 织叙 · 通用 ADV 框架
  tagline: 以 Cordis 为插件内核，同一套代码同构运行在浏览器与 Tauri 2 宿主中。
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 1. 起步与部署
      link: /guide/
    - theme: alt
      text: 2. 契约与扩展
      link: /concepts/
    - theme: alt
      text: 3. 架构与源码导读
      link: /repo-guide/

features:
  - title: Cordis 唯一能力通道
    details: 根插件之间不互相 import、不传私有闭包；能力统一通过 ctx.provide 与 inject 提供，扩展介入必须走可撤销登记。
  - title: 四档扩展与准入守卫
    details: 数据包、资源包、插件、Mod 按「是否含代码」与「是否产生写边」分级，装载时经取证、签名校验与纯函数 judge 裁决。
  - title: 构建期冻结的 RPM
    details: 已落地 15 个大插件（runtime 14 个、editor 含 Author 15 个；Online 尚在规划），构建期生成不可变清单并在启动 60 秒内完成哈希核验。
  - title: 隔离翻译层与剧本 IR
    details: 外部剧本与资源先经隔离 Worker 与 Rust/WASM（acgcore）解码转译为中立 IR v1，核心引擎不依赖任何特定外部格式。
  - title: 浏览器与 Tauri 双端同构
    details: 核心层仅依赖标准浏览器能力并受静态分层测试守卫；宿主差异集中于 src/host/ 与 src-tauri/，只在启动入口判定一次。
  - title: 独立源信任通道
    details: Ed25519 签名清单与独立源信任页（开发默认 5174 / 外壳 5173；Tauri 独立自定义协议源），保证扩展代码与用户信任存储物理隔离。
---

## 这是什么

Weftale（织叙）是一个面向视觉小说（ADV）类内容的通用框架，覆盖剧本播放、PixiJS 舞台演出、音频混音、字体与排版、本地存档，以及扩展玩法、探索、养成与图鉴商店系统。框架把「扩展可控、宿主隔离、协议中立」写进代码分层而不是停留在文档口号上：

- **大插件集合在构建期写死**，具体功能实现与机制调整由四档外部单元通过注册表、实现位和写边注入；
- **网页端是功能基线**，桌面与 Android 端通过 Tauri 2 补齐本地文件句柄、安全存储与返回键原生桥接；
- **任何未通过校验、缺少声明或超时的启动/装载路径**均默认按 fail-closed 拒绝并逆序回滚。

## 按身份 / 目标快速入口

文档体系按四阶段递进组织，请按你当前要完成的任务直接切入对应入口：

| 你的身份与当前目标 | 建议进入阶段 | 直达页面 |
| :--- | :--- | :--- |
| **首次体验或部署运行**（装依赖、启动开发服、打包 Web / Tauri） | `1. 起步与部署` | [快速开始](/guide/) · [安装与构建](/guide/install) · [双端环境矩阵](/architecture/platform) · [排错手册](/guide/troubleshooting) |
| **编写数据包、资源包、插件或 Mod**（写 `pack.json`、剧本 IR、接口扩写） | `2. 契约与扩展` | [四档扩展模型](/concepts/four-tiers) · [大插件契约总表](/plugins/) · [剧本 IR v1 Schema](/reference/ir-schema) · [装载原因码](/reference/error-codes) |
| **审计内核、安全与源码交接**（追启动闭环、读懂 `judge` 与分层守卫） | `3. 架构与内核原理` | [源码导读总览](/repo-guide/) · [单次运行走查](/repo-guide/walkthroughs/one-real-run) · [全仓代码地图](/repo-guide/code-map) · [架构总览](/architecture/) |
| **评估演进路线与兼容变更**（查阶段状态、决策取舍、版本与协作） | `4. 版本变更与迁移` | [当前状态与测试](/phases/status) · [架构决策摘要](/reference/decisions) · [更新记录](/project/changelog) · [参与贡献](/project/contributing) |

## 默认快速起步与模式对照

准备 Node.js 24.x、`pnpm` 与 Rust 1.82+（含 `wasm32-unknown-unknown` 目标）后，按最常用路径启动网页端双源开发服务（默认外壳 `5173`、信任页 `5174`）：

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

| 目标场景 | 命令 | 详细说明 |
| :--- | :--- | :--- |
| 创作模式预览（纳入 `Author` 共 15 个根插件） | `pnpm run dev:editor` | [安装、运行与构建](/guide/install) |
| Tauri 2 桌面/移动端调试宿主（含 9437 调试通道） | `pnpm tauri dev` | [双端部署与环境矩阵](/architecture/platform) |
| 生产级网页构建与独立源参数配置 | `pnpm run build:web` | [安装与构建 · 网页构建](/guide/install#网页构建) |
| 发布扫描与 Node 侧单元测试 | `pnpm run scan:release -- dist/` / `pnpm run test:node` | [当前状态与测试](/phases/status) |

## 阶段实测状态概览

实现状态严格限定为「已完成 / 测试中 / 实现中 / 未实现」，其中「已完成」须同时满足网页端与 Tauri 原生宿主共用契约测试通过与阶段出口闭合：

| 阶段 | 核心目标 | 涉及大插件 | 当前状态 |
| :--- | :--- | :--- | :---: |
| **Phase 0** | 内核与契约底座 | Kernel、Platform | 已完成 |
| **Phase 1** | 翻译层与剧本播放 | Translate、ScriptPlay、Asset、Save、Text、Author | 已完成 |
| **Phase 2** | 演出与音频管线 | Stage、Audio、Asset、Text、ScriptPlay | 已完成 |
| **Phase 3** | 玩法、内容与导航皮肤 | Battle、Platform、Explore、Growth、Collection、Extra | 实现中 |
| **Phase 4** | 进阶进度与平台适配 | Save（GC 完整版）、Platform | 未实现 |
| **Phase 5** | 在线与运营体系 | Online（尚无 `contract.ts`） | 未实现 |
| **Phase 6** | 完整创作工作室 | Author（完整界面） | 未实现 |

完整测试范围、双端验收批次与未闭合缺口请查阅[阶段总览](/phases/)与[当前状态与测试](/phases/status)。若文档表述与代码存在出入，一律以仓库最新代码与契约测试为准，并可通过[反馈渠道](/project/feedback)提交修正。
