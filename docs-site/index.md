---
layout: home

hero:
  name: Weftale
  text: 织叙 · 视觉小说框架
  tagline: 同一套作品，可直接运行在现代浏览器与桌面／移动应用中，开箱支持内容包扩展、离线游玩与界面换皮。
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 五分钟快速开始
      link: /guide/
    - theme: alt
      text: 常见概念浅解
      link: /concepts/
    - theme: alt
      text: 网页与原生版对比
      link: /guide/platforms
    - theme: alt
      text: 开发者底层规范 ↗
      link: https://docs.cbnv.me/weftale-spec/

features:
  - title: 开箱体验与多端同构
    details: 内置原创示例故事，无需任何外部素材即可试玩对话、分支与存档；支持网页、Windows、macOS、Linux 与 Android。
  - title: 轻松导入内容包与换皮
    details: 支持目录与 ZIP 形态的剧本包、资源包、界面皮肤和扩展功能包，加载时清楚列明权限并由独立页面确认。
  - title: 离线启动与多档存档
    details: 支持 20 个手动槽、10 个本地自动存档槽、6 个快速槽（F5/F9）、新周目继承及断网后直接从本机恢复游玩。
  - title: 按需裁剪与清晰边界
    details: 纯单机作品可彻底剥离在线、商店与创作工坊模块；编辑器、商店、服务端与底层契约分别独立维护。
---

## 五分钟在本地跑起来

```bash
# 1. 安装依赖（需 Node.js 24.x 与 Rust 1.82+，含 wasm32-unknown-unknown 目标）
pnpm install --frozen-lockfile

# 2. 启动本地网页端预览（包含外置创作工作台可通过 pnpm run dev:editor 启动）
pnpm run dev

# 3. 以桌面原生应用模式运行（或执行 pnpm run build:web 打包网页发布版）
pnpm tauri dev
```

打开浏览器后无需单独准备第三方素材，直接进入内置短篇示例《一封晚到的信》，体验剧情推进、分支选择、皮肤切换与存读档。完整前置要求与更多运行命令见[环境与依赖](/guide/requirements)与[安装、运行与构建](/guide/install)。

## 按你的身份选择阅读路径

| 你是谁 | 这里能帮你解决什么 | 推荐入口 |
| :--- | :--- | :--- |
| **玩家与试玩体验者** | 在网页或桌面打开应用、导入本地内容包/ZIP、切换皮肤与手柄、解决无声或报错 | [快速开始](/guide/) · [首次运行导览](/guide/first-run) · [常见问题 FAQ](/guide/faq) |
| **剧本与美术创作者** | 理清数据包、资源包、皮肤包与插件的区别，看懂为什么会弹出信任确认窗口 | [核心概念与五域概览](/concepts/) · [包与扩展怎么选](/concepts/packs-and-extensions) · [信任与安全常识](/concepts/safety-and-trust) |
| **功能状态与维护关注者** | 查询各模块当前进展、双端实测范围、更新记录与问题反馈模板 | [当前功能与进展](/project/status) · [更新记录](/project/changelog) · [反馈渠道](/project/feedback) |
| **框架／插件开发者与工具链维护者** | 查看五域架构决策（ADR）、JSON Schema、RPM、双阶段 Guard、TOFU 与资产/孤儿协议 | [Weftale 契约与架构规范站 (`weftale-spec`)](https://docs.cbnv.me/weftale-spec/) |

::: tip 双层文档说明
本站（`weftale/docs-site`）聚焦**安装使用、操作指引、通俗概念与常见问题**；涉及内核调度、签名校验算法、Schema 定义与跨仓边界的底层原理，统一维护在独立契约规范站 [`weftale-spec`](https://docs.cbnv.me/weftale-spec/)。
:::
