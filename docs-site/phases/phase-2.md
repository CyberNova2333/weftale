---
title: Phase 2 演出与音频
description: Asset 完整版、Stage 演出、Audio 混音、历史回看与文本排版的交付范围、出口条件与当前测试状态。
---

# Phase 2 演出与音频

Phase 2 把「能读」推进到「能演」：资源管线从最小取用扩展到纹理解码、流式音频、字体子集与失效管理；舞台承担背景、立绘、图层合成、转场与镜头；音频提供分通道混音；剧本播放补齐历史回看、已读、自动播放与快进。

**状态：测试中（出口复跑未全部完成）。**

功能实现与大部分测试已经就位，Windows WebView2 与 Android 也已有共用契约复跑记录；两项功能性出口条件与真实内容的原生宿主复跑仍未逐项闭合，因此不标记为「已完成」。

## 目标与非目标

**目标**

- 完成 Asset 的交付形态：`texture`、`stream`、`font`，并支持变体、预算、缓存失效与字体子集化。
- 让背景、立绘、图层合成、特效、转场与镜头成为可替换的实现位。
- 提供 BGM、音效、语音、环境音四通道混音，以及语音与文本的协同。
- 补齐历史回看、已读、自动播放与快进等阅读控制。
- 完成排版、断行与运行时 i18n 的最小闭环。
- 验证 Mod 能通过机制插槽改写演出，并在审计后回滚。

**非目标**

- 不实现战斗、地图、养成、图鉴与第三方玩法模块。
- 不实现云存档、跨端同步与孤儿 GC 完整版。
- 不实现账号、热更新、支付等在线能力。
- 不追求与任何特定输入源一致的演出参数；参数由内容与实现位共同决定。

## 覆盖的大插件

| 大插件 | 本阶段职责 |
| :--- | :--- |
| Asset | 完整资源管线：纹理解码、流式 PCM、字体、变体、预算、失效、子集化 |
| Stage | 背景、立绘、图层合成、特效、转场、镜头 |
| Audio | 四通道混音、语音音量、播放控制 |
| ScriptPlay | 历史回看、已读、自动播放、快进、演出指令派发 |
| Text | 排版、断行、字素簇、i18n 与字体选择 |

## 交付内容清单

| 交付 | 大插件 | 关键接口或产物 | 状态 |
| :--- | :--- | :--- | :---: |
| Asset 完整版 | Asset | `asset:variant-producer@1`、`asset:on-invalidate`、预算与缓存 | 测试中 |
| 立绘渲染与表情差分 | Stage | `stage:cast-renderer@1`；image 已实现，l2d 为仓库外私有插件 | 测试中（仅 image） |
| 背景、CG 与图层合成 | Stage | `stage:compositor@1`、`stage:compose` | 测试中 |
| 特效、转场与镜头 | Stage | `stage:resolve-effect`、`stage:camera` | 测试中 |
| 音频混音 | Audio | `audio:mixer`、`audio:channel`、`audio:output@1` | 测试中 |
| 历史回看、已读、自动与快进 | ScriptPlay | `history:view@1`、`autoplay:policy@1` | 测试中 |
| 排版、断行与 i18n | Text | `text:shaper@1`、`i18n:runtime`、字体子集 | 测试中 |
| 演出指令派发 | ScriptPlay | `script:resolve-presentation` | 测试中 |

## 出口条件

- [x] 能播放一个含语音、立绘演出、转场与多语言的完整章节。
- [ ] image 与 l2d 两种立绘实现可切换，且两者都判定为插件。
- [ ] 全部演出资产可被资源包整体替换。
- [x] 一个 Mod 能通过 `script:resolve-presentation` 改写演出机制。
- [x] 上述改写经过审计留痕，并能在回滚后恢复原行为。
- [x] Phase 2 实现后的 Windows WebView2 与 Android 共用契约已有复跑记录（范围见下文）。
- [ ] Windows WebView2 与 Android 上的真实内容出口复跑完成，并与功能性出口逐项对应。

未勾选条目不是「没有代码」，而是**出口验证尚未完成**。在这些条目闭合之前，阶段状态保持「测试中」。

## 当前状态与证据

下表引用仓库既有测试记录，不表示本轮在相同代码基线上重跑。Windows WebView2 的共用契约为 393 项通过、2 项按条件跳过；Android WebView 109 为 387 项通过、2 项按条件跳过，WebView 128 的 x86_64 原生环境为 393 项通过、2 项按条件跳过。它们证明相应历史基线的契约路径，不替代真实内容的出口验收。

| 证据类型 | 位置或内容 | 结论 |
| :--- | :--- | :--- |
| Asset 媒体形态 | `test/contract/asset-media.test.ts`、`asset.test.ts` | 通过 |
| Stage | `test/contract/stage.test.ts`、`renderer-plugin.test.ts` | 通过 |
| Audio | `test/contract/audio.test.ts` | 通过 |
| 文本与字体 | `test/contract/text.test.ts`、`text-fonts.test.ts` | 通过 |
| 阅读控制 | `test/contract/autoplay.test.ts`、`playback-renderers.test.ts` | 通过 |
| 演出派发与审计 | `test/contract/presentation.test.ts` | 通过 |
| 宿主冒烟 | `test/host/playback-smoke.js`、`web-smoke.js` | 已执行 |
| 测试记录 | 见[当前状态与测试](/phases/status) | Windows WebView2 与 Android 已有共用契约结果；真实内容出口与全部平台仍未覆盖 |

既有开发环境出口记录表明功能链路可用；「两实现切换」「资源包整体替换」以及 Windows WebView2、Android 的真实内容出口仍待逐项留证。

## 尚未完成与风险

| 项目 | 说明 |
| :--- | :--- |
| 立绘实现切换 | image 已在仓库内实现；l2d 为仓库外私有插件，本仓只提供 `stage:cast-renderer@1`，未纳入本仓实现与测试。二者「切换后行为一致、且都按插件分类」的核验尚未形成记录。 |
| 资源包整体替换 | 需要确认所有演出资产都走 VPath 取用，没有被实现内部硬编码绕开。 |
| 多平台复跑 | Android WebView 与 Windows WebView2 已有共用契约复跑，但真实内容的出口复跑尚未完成；Linux Tauri 原生与 macOS／iOS 尚未覆盖。 |
| 性能基线 | 合成、特效与字体子集化的性能分级属于 Phase 4；本阶段只保证功能正确。 |
| 自动播放与快进 | 策略接口已就位；不同内容长度下的边界行为仍需在出口复跑中覆盖。 |

## 相关页面

- [阶段总览](/phases/)
- [Phase 1：翻译层与剧本播放](/phases/phase-1)
- [Phase 3：玩法与内容](/phases/phase-3)
- [资源管线](/architecture/asset)
- [Stage 大插件](/plugins/stage)
- [Audio 大插件](/plugins/audio)
- [Text 大插件](/plugins/text)
- [ScriptPlay 大插件](/plugins/scriptplay)
- [Asset 大插件](/plugins/asset)
- [当前状态与测试](/phases/status)
