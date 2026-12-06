---
title: 阶段总览
description: Weftale 的 Phase 0–6 路线图：目标、覆盖大插件、实现状态与出口条件。
---

# 阶段总览

框架按 Phase 0–6 顺序推进。阶段划分表达的是**交付依赖**，不是日期承诺：只有前一阶段的可交付物稳定，后一阶段才有可靠的集成面。每个阶段都以一组**可验证的出口条件**收束，而不是以「代码写完」收束。

状态只取四种：**已完成／测试中／实现中／未实现**。其中「已完成」的严格含义是：网页与宿主两端的契约测试都通过，且该阶段的出口条件逐项核验完毕。单项测试通过、或只在一种宿主上跑通，都不算「已完成」。

## 阶段一览

| 阶段 | 目标 | 覆盖大插件 | 状态 | 出口条件摘要 | 详情 |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **Phase 0** | 内核与契约：可装载、可拒绝、可审计的最小闭环 | Kernel、Platform | 已完成 | 拒绝用例矩阵全绿；空数据包、空资源包、插件、Mod 均可装载；`closed` 写入被拒；卸载无残留；两端同构；发布产物无 dev 挂载符号 | [Phase 0](/phases/phase-0) |
| **Phase 1** | 翻译层与剧本播放：把输入源变成可运行的通用内容 | Translate、ScriptPlay、Asset、Save、Text、Author | 已完成 | 通关一条含分支的示例剧本并读档回到分支点；翻译产物落盘为数据包与资源包；隔离翻译超预算可中止；替换对话框实现位改变外观且不触发 Mod 审计 | [Phase 1](/phases/phase-1) |
| **Phase 2** | 演出与音频：完整表现层与资源管线 | Asset、Stage、Audio、ScriptPlay、Text | 已完成 | 含语音、立绘、转场、多语言的完整章节；image 与 l2d 可切换且皆为插件；资产可被资源包整体替换；Mod 可改写演出机制并通过审计回滚 | [Phase 2](/phases/phase-2) |
| **Phase 3** | 玩法与内容：从可读到可玩，提供导航与皮肤容器 | Battle、Explore、Growth、Collection、Extra、Platform | 已完成 | 战斗可完整打完并按结算结果幂等领取奖励；第三方小插件落在 `gameplay:module@1`；Mod 可替换伤害公式并通过审计；地图、养成、图鉴商店与导航皮肤双端契约通过 | [Phase 3](/phases/phase-3) |
| **Phase 4** | 进度进阶与平台适配 | Save、Platform | 实现中 | 已落地完整孤儿 GC（`boot:settled` 触发、用户配置与可关闭防打扰）、云存档宿主契约／离线同步队列／三路冲突裁决／跨端 `SaveBundle` 互导／云端孤儿删除传播、`DB_VERSION = 5` 自动与快速存档槽（`auto-01`–`auto-10`、`quick-01`–`quick-06`）、`host:backend@1` 本机持久化、剧情输入 `input:route`（含六项多指手势）与 `input:scheme@1`、全玩法控件级皮肤覆盖、Linux WebDriver 自动化与 Android／Windows／macOS 原生闭环；内置舞台按画质档位和系统「减少动态效果」偏好播放震动；应用级离线模式已通过网页及四端原生验收。实体手柄、移动物理真机触控、macOS 历史 Pixi WebGL 复验与 iOS 设备验收待完成 | [Phase 4–6](/phases/phase-4-6) |
| **Phase 5** | 在线与运营 | Online | 已完成 | 全部四批 `online@1` 底座、开放 REST/JSON v1 协议（36 端点／32 错误码）、17 条 `Callers::TrustFrame` 限定 `host.online.*` 路由、`account:auth`、`update:hotfix`（禁改大插件／RPM 硬约束与远程签名清单同步）、`liveops:*`、`social:*`、`gacha:*`（含 `gacha:resolve-pool`、`gacha:rng@1`）、`payment:*`（`payment:provider@1` 与 Rust 回环／独立源 HMAC-SHA256 回调核验、绝不改动单机 Save）及顶栏／设置界面已通过网页与四端原生 24/24 共享契约 | [Phase 4–6](/phases/phase-4-6) |
| **Phase 6** | 创作与后台 | Author | 已完成 | 全部四批创作与运营工坊（分类可吸附积木与代码双向编辑工作区、节点预览与全图／全项目同构试玩、扩展命令与节点钩子隔离、「我的积木」后量子签名工坊〔默认 ML-DSA-65、离线托底 SLH-DSA-SHA2-192s，兼容历史 Ed25519 验签〕、多图与音视频／多语言／控件级皮肤资源包工作区、`ops:console`、`telemetry:sink` 及多图多章节整项目 `bundle` 导出读回）已通过浏览器及四端原生验收；Author 严格只随 `editor` 构建分发，产包无需修改运行时代码即可加载 | [Phase 4–6](/phases/phase-4-6) |

## 依赖顺序

<DiagramFrame
  src="/diagrams/phases-roadmap.html"
  title="Weftale Phase 0–6 交付依赖路线（交互式动态图表）"
  aspect="930 / 326"
  new-tab-label="在新窗口全屏打开 ↗"
/>

Phase 5 的完成范围是框架协议、宿主桥接与客户端流程；接入真实在线业务仍需兼容服务端及支付提供方，缺少必需能力会明确失败。Phase 6 的 Author 只随独立 `editor` 构建分发。图中完成标记不表示待办硬件验收或生产服务接入已经完成。

依赖是**功能依赖**，不是禁止并行。例如 Phase 2 的表现层接口可以在 Phase 1 末期先定型；但任何接口只有在所属阶段登记并实现后，才会出现在公开文档里。

## 通用出口条件

每个阶段在专属条件之外，都必须同时满足以下四条：

- [ ] 新增接口已登记到契约（名称、版本、shape 与 policy）。
- [ ] 每个交付单元的四档归属明确，并通过删除测试校验。
- [ ] guard 判定通过：分类、写边、签名与 policy 均无违例。
- [ ] 网页与宿主两端的契约测试均通过。

专属条件写在各自的阶段页中；通用条件不在阶段页重复展开。

## 当前落点

| 判断 | 说明 |
| :--- | :--- |
| 已稳定的底座 | 内核、装载与准入（含细粒度策略树与运行期 AOP 代理）、信任裁决、剧本 IR、翻译隔离、Asset 管线、剧本 VM、槽位存档 |
| 已完成的演出、玩法、在线与创作层 | Phase 2 表现层与音频、Phase 3 五大玩法（Battle S5／策略替换／奖励／伤害实现、Explore 地图／道具／剧情导航、Growth 等级／觉醒／装备／技能强化／跨重启保护、Collection 图鉴／任务及可选静态奖励发放／商店、Extra 受控生命周期）、Platform 导航栈与默认皮肤、Phase 5 `Online` 全部四批（开放协议 v1／凭据保险库／`account:auth`／分发热更新 `update:hotfix`／`liveops:*`／`social:*`／扭蛋 `gacha:*`／宿主持有凭据支付通道 `payment:*`），以及 Phase 6 `Author` 全部四批创作与运营工坊均已在网页端与四个真实原生宿主完成验收 |
| 实现中（Phase 4） | Phase 4 的 Save `DB_VERSION = 5` 自动与快速存档槽、完整孤儿 GC、云存档宿主契约与同步、宿主后端 `host:backend@1` 本机持久化、剧情输入 `input:route`（含六项多指手势）与 `input:scheme@1`、全玩法控件级皮肤覆盖、画质分级、减少动态效果及应用级离线模式已在网页与四个原生宿主通过契约 |
| 硬件与特定环境待收口 | Phase 4 实体手柄、Android 物理真机人手触控、macOS 稳定 WebGL Pixi 复验与 iOS 设备验收 |

完整证据、测试记录与未覆盖平台见[当前状态与测试](/phases/status)。

## 怎么读路线图

| 你想了解 | 建议入口 |
| :--- | :--- |
| 现在能做什么、不能做什么 | [当前状态与测试](/phases/status) |
| 某个大插件的交付范围 | [大插件总表](/plugins/) |
| 内核与装载契约 | [Phase 0](/phases/phase-0)、[装载管线与 guard](/architecture/loader-guard) |
| 翻译与剧本如何接入 | [Phase 1](/phases/phase-1)、[翻译层](/concepts/translation)、[剧本 IR](/concepts/ir) |
| 表现层与资源管线 | [Phase 2](/phases/phase-2)、[资源管线](/architecture/asset) |
| 后续平台与在线能力 | [Phase 4–6](/phases/phase-4-6)、[网页与 Tauri](/architecture/platform) |

## 相关页面

- [当前状态与测试](/phases/status)
- [大插件总表](/plugins/)
- [架构总览](/architecture/)
- [快速开始](/guide/)
- [术语速查](/reference/glossary)
