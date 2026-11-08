---
layout: home

hero:
  name: Weftale
  text: 织叙 · 通用 ADV 框架
  tagline: 以 Cordis 为插件内核，同一套代码运行在浏览器与 Tauri 2 宿主中。
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/
    - theme: alt
      text: 架构总览
      link: /architecture/
    - theme: alt
      text: 大插件参考
      link: /plugins/

features:
  - title: Cordis 是唯一通道
    details: 大插件之间不互相 import、不传闭包；能力经 ctx.provide 与 inject 提供和取用，扩展他人能力必须走登记与撤销。
  - title: 四档扩展模型
    details: 数据包、资源包、插件、Mod 按「是否含代码」与「是否产生写边」区分，删除测试决定内容与表现的边界。
  - title: 构建期焊死的 RPM
    details: 16 个大插件的集合由根插件名单在构建期确定；启动时核对清单与入口哈希，第三方不能新增大插件。
  - title: 隔离翻译层
    details: 特定输入源的剧本、逻辑与资源先经隔离 Worker 与 Rust/WASM 解码转译为通用协议，框架自身不识别任何外部格式。
  - title: 网页与 Tauri 同构
    details: 核心层只依赖浏览器能力；宿主差异集中在 src/host/ 与 src-tauri/，运行环境只在启动时判断一次。
  - title: 信任与知情权
    details: Ed25519 签名清单、单调序号防回滚、独立源信任页与 TOFU 裁决；涉及信任状态变更时必须向用户展示完整信息。
---

## 这是什么

Weftale 是一个面向视觉小说（ADV）类内容的通用框架：剧本播放、演出、音频、文本排版、存档，以及后续阶段的玩法、在线与创作工具。

它的核心取舍写在架构里，而不是写在口号里：

- **功能由不可变的大插件承载**，具体实现由可替换的小插件提供；
- **扩展单元分四档**，装载时统一经过准入判定、签名核验与写边核对；
- **输入源与框架解耦**，外部格式只在隔离翻译层里处理，内部协议保持中立；
- **网页是功能基线**，Tauri 宿主只补浏览器做不到的差异。

## 怎么用 / 快速开始

```bash
# 1. 安装依赖（Node 24.x + Rust 1.82+）
pnpm install

# 2. 网页端快速启动与剧本预览
pnpm dev

# 3. 编译并以 Tauri 桌面应用启动
pnpm tauri dev
```

完整安装依赖门禁与外部 target 细节请见[环境与依赖](/guide/requirements)与[安装、运行与构建](/guide/install)。

## 当前进度

状态只取「已完成／测试中／实现中／未实现」；「已完成」指网页与宿主两端的契约测试都已通过。

| 阶段 | 目标 | 覆盖大插件 | 状态 |
| :--- | :--- | :--- | :---: |
| **Phase 0** | 内核与契约 | Kernel、Platform | 已完成 |
| **Phase 1** | 翻译层与剧本播放 | Translate、ScriptPlay、Asset、Save、Text、Author | 已完成 |
| **Phase 2** | 演出与音频 | Stage、Audio、Asset、Text、ScriptPlay | 已完成 |
| **Phase 3** | 玩法与内容、界面层 | Battle、Platform、Explore、Growth、Collection、Extra | 实现中 |
| **Phase 4** | 进度进阶与平台适配 | Save、Platform | 未实现 |
| **Phase 5** | 在线与运营 | Online | 未实现 |
| **Phase 6** | 创作与后台 | Author | 未实现 |

完整交付范围与出口条件见[阶段总览](/phases/)；逐项实现证据见[当前状态与测试](/phases/status)。

## 文档怎么读

::: tip 按身份选择入口
- **第一次接触项目**：从[快速开始](/guide/)读起，先在本机跑起来，再回来看概念。
- **要写扩展包**：先读[四档扩展模型](/concepts/four-tiers)与[分发包与包结构](/concepts/packaging)，再看[剧本 IR](/concepts/ir)与[包清单](/reference/manifest)。
- **要读或改框架代码**：从[架构总览](/architecture/)进入，按[大插件总表](/plugins/)定位契约，最后查[接口命名规范](/architecture/naming)。
- **关心安全与信任**：直接读[信任与签名](/concepts/trust)与[装载管线与 guard](/architecture/loader-guard)。
:::

## 文档基线

本轮仅同步品牌、技术命名、存储边界与构建部署说明，未推进全站内容基线。本站原有内容已按 **2026-10-19** 的已提交实现核对，覆盖导航与皮肤、Android 返回键及 Battle 运行载荷与机制校验；详见[更新记录](/project/changelog)。未提交的工作区修改不计入已交付内容。设计文稿是项目内部的最高设计约定，只在开发者本机保留，不随本站发布。文档中的实现状态以仓库内的契约测试与构建产物为准，不以单项通过代替全部验收。

发现文档与代码不一致时，以代码与测试为准，并通过[反馈渠道](/project/feedback)告知维护者。
