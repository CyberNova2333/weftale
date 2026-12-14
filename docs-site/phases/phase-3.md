---
title: Phase 3 玩法与内容
description: 战斗、探索、养成、图鉴与玩法模块位的交付范围、当前实现进度与出口条件。
---

# Phase 3 玩法与内容

2026-11-17：Guard 细粒度策略树与运行期 Cordis AOP 代理（含 `ask-on-use` 异步方法混合提权）已落地并在双端与真实宿主通过验收（完整回归 1411 项通过、101 项按环境跳过；Windows 11 WebView2 157 共用契约 504 项通过、4 项按条件跳过，宿主与写出冒烟 25／10 项通过；Linux 原生 `src-tauri` 49 项通过，Android 四架构编译检查与调试 APK 构建通过）。结合已登记的五大玩法、界面层与皮肤出口及四条通用出口，**Phase 3 状态更新为「已完成」**。

显式选择单精度伤害后，无被动且无状态的二至十四人合法编成支持无方向聚能与横向／纵向贯通（`row`／`column`）多目标普通攻击，按在场核心格升序逐名计算连续单精度位置倍率并共用一条随机流；带开战暴击或一次性防守被动的全部合法分队继续限单目标聚能，换目标时各自保留余量并经敌方与 AUTO 独立试算，有效倍率低于基础下限一半时再取一次浮动字，超过上限直接截断。[Battle 接口说明](/plugins/battle)

2026-11-10：伤害实现位已提供内置默认与卸载回落，在现有公式机制内执行；实战与 AI／AUTO 推演使用同一获选实现，成功提交保留公式来源和结果。两端契约已通过。详见 [Battle 接口页](/plugins/battle)。

2026-11-10：主动技能可按显式养成等级在开局选择冷却与效果，并保持本场快照。Growth 存档元数据已升级为 schema 2，兼容旧档并保护技能依赖；缺定义拒绝相关技能操作与开局。两端契约和实际进程重启验收已通过。详见 [Growth 接口页](/plugins/growth)与 [Battle 接口页](/plugins/battle)。


Phase 3 把框架从「视觉小说播放器」推进到「可玩的 ADV」：战斗、地图与探索、养成、图鉴与商店，以及最重要的扩展落点——第三方小插件可挂载的 `gameplay:module@1`。本阶段也是四档扩展模型第一次接受真实玩法模块的检验。

**状态：已完成。**

导航外壳、主页／独立设置／剧情界面、皮肤引擎与内置默认皮肤已接入并通过双端及原生宿主验收。Battle 的 S5、策略替换生命周期、奖励表、解析机制、显式领取旗标、结算进度、伤害实现与 `battle:growth-links` 养成数值交界均已完成；Extra 的 `gameplay:module@1`、受控挂载与卸载清理已落地并通过签名外部插件夹具的双端与真实宿主验收；Explore 已完成地图逻辑与表现分离、四类热区动作、会话内道具、确定性寻路及地图与剧情往返；Growth 已完成等级、强化、觉醒、装备、技能强化、可换公式、机制改写、独立养成页与 schema 2 跨重启缺定义保护；Collection 已完成图鉴、任务、商店与购买事务，长期状态使用显式旗标并经真实 Save 写入读回。全部已登记交付与四条通用出口均已核验闭合；活动日程属于 Phase 5，任务奖励、兑换与持久续玩不在本阶段范围。

## 目标与非目标

**目标**

- 建立战斗的宿主契约与生命周期，让战斗状态、回合推进与结算有统一入口。
- 把伤害、命中与判定等规则放进可替换的管线，允许 Mod 改写并通过审计。
- 提供地图逻辑、热区、场景点击与道具的最小闭环。
- 提供养成、图鉴、成就、任务与商店的内容登记面。
- 建立 `gameplay:module@1`，让第三方小插件能够独立加载、卸载，且不影响内核。
- 让外壳具备导航栈与皮肤能力，为后续玩法界面提供统一容器。

**非目标**

- 不实现联机战斗与排行榜；账号、活动日程等已登记在线契约属于 Phase 5。
- 不实现云存档、跨端同步与性能分级；这些属于 Phase 4。
- 不实现完整剧情编辑器与运营后台；这些属于 Phase 6。
- 不把具体玩法的数值、关卡与素材放进仓库；它们应作为数据包或资源包提供。

## 覆盖的大插件

| 大插件 | 本阶段职责 | 当前状态 |
| :--- | :--- | :---: |
| Battle | 战斗宿主、运行载荷、状态机、规则管线与机制插槽 | 已完成（S5、AUTO、会话内序列、奖励与伤害实现交界） |
| Explore | 地图逻辑、热区、场景点击、道具 | 已完成（本期地图、会话内道具与剧情导航范围；无地图存档协议） |
| Growth | 养成与强化、属性成长 | 已完成（本期等级、觉醒、装备、技能强化与跨重启缺定义保护） |
| Collection | 图鉴、成就、任务、商店 | 已完成（Phase 3 闭合图鉴、任务状态与购买事务，后续补充可选静态奖励发放；活动日程属于 Phase 5） |
| Extra | `gameplay:module@1` 与第三方玩法模块范例 | 已完成（受控生命周期范围） |
| Platform | 界面实现、导航栈、皮肤与数据包默认声明 | 已完成（Phase 3 导航、独立设置与皮肤范围；Phase 4 软件能力已落地，硬件验收仍在收口） |

## 交付内容清单

| 交付 | 大插件 | 关键接口或产物 | 状态 |
| :--- | :--- | :--- | :---: |
| 战斗运行载荷与状态机 | Battle | `BattleSpec`、即时／整回合 `BattleAction`、带显式随机状态的 `BattleFrame`；`idle`／`active`／`ended`／`settled` | 已完成（已有双端契约记录） |
| 战斗规则管线 | Battle | `battle:disc-policy@1`（默认 `builtin`）；一次行动提交整组校验，失败保留调用前状态 | 已完成（内置管线与 Mod 改写已核验） |
| 机制插槽载荷与校验 | Battle | 顺序必须为单位排列、目标必须为候选子集、事件保留返回顺序；插槽不直接改写 `BattleFrame` | 已完成（载荷与合成规则均有契约记录） |
| 终局与结算边界 | Battle | 规则产出 `result` 后拒绝新行动；首次结算只通知一次，重复结算返回独立同值副本 | 已完成（合成规则验证） |
| 战斗 AI 与伤害管线 | Battle | `battle:ai@1`、`battle:damage-pipeline@1` | 已完成（本期内置 AI、伤害实现选择与卸载回落、机制组合及推演约束；两端契约通过） |
| 具体战斗规则与奖励 | Battle | 默认回合推进、伤害、胜负／评价、`battle:rewards`、奖励解析与进度写入 | 已完成（本期 S5 规则、统计、奖励领取与伤害实现交界） |
| 地图与探索 | Explore | `explore:maps`、`explore:presentations`、`explore:items`、`map:logic`、`core:explore`、`explore:map` | 已完成（地图、会话内道具与剧情导航范围；两种真实宿主契约通过） |
| 等级与强化 | Growth | `growth:profiles`、`growth:tables`、`growth:items`、`growth:stats`、`growth:formula@1`、`core:growth` | 已完成（本期等级、觉醒、装备、技能强化与依赖保护） |
| 养成与战斗数值交界 | Battle／Growth | `battle:growth-links`；只读调用 `growth:stats.read` | 已完成（本期显式属性、可选等级、序列与 Save 交界；本行指基础属性交界；主动技能另按显式技能绑定） |
| 主动技能等级与依赖交界 | Battle／Growth／Save | 技能内 `growth` 绑定、逐级冷却与效果、schema 2 技能依赖 | 已完成（本期主动技能、旧档迁移与实际重启保护） |
| 图鉴、成就、任务与商店 | Collection | `archive:entries`、`quest:definitions`、`vendor:items`、`archive:gallery`、`quest:registry`、`vendor:shop`、`core:gallery`、`core:quests`、`core:shop` | 已完成（Phase 3 闭合图鉴、任务状态与购买事务，后续已补充可选静态奖励发放；活动日程属于 Phase 5） |
| 玩法模块位 | Extra | `gameplay:module@1` | 已完成（受控生命周期范围） |
| 第三方小插件范例 | Extra | 一个可加载、可卸载的玩法模块 | 已完成（原创签名外部插件夹具） |
| 界面导航与默认实现 | Platform／ScriptPlay | `core:home`、`core:settings`、`core:story`；用户选择优先于 `ui:screen-defaults`，再回落内置实现 | 已完成（已接入外壳，双端与原生契约通过） |
| 界面皮肤 | Platform／外壳 | `ui:skins`；设计变量、九宫格、控件属性与浅深主题；皮肤名覆盖检查 | 已完成（已接入外壳，双端与原生契约通过） |
| 内置默认皮肤 | 内置数据包／资源包 | 首启自动套用；明确选择不换皮后不再自动回落，选择指定皮肤可持久化 | 已完成（Edge、Windows WebView2 与 Android 验证通过） |

## 出口条件

- [x] 战斗可以从开始完整打到结算，状态与奖励可验证。
- [x] 一个由第三方提供的小插件落在 `gameplay:module@1`，可加载、可卸载，且不影响内核（原创签名外部插件夹具）。
- [x] 一个 Mod 可以替换伤害公式，改写经过审计并可回滚。
- [x] 战斗规则管线在替换实现后不改变生命周期契约（原创签名插件夹具，含结算、停止与卸载回落）。
- [x] 玩法模块的加载与卸载不残留注册、订阅或资源（真实 DOM 与卸载清理均通过）。
- [x] 地图可经剧本打开，热区、会话内道具、寻路、剧情往返与撤下清理均有真实实现和双端契约。
- [x] 已实现 Phase 3 功能的网页与宿主共用契约通过（完整回归 1411 项通过、101 项按环境跳过；Windows 11 WebView2 157 共用契约 504 项通过、4 项按条件跳过，MuMu Android 15／WebView 110 共用契约 499 项通过、4 项按条件跳过）。

Extra 生命周期、Mod 换公式、S5 完整范围、策略替换生命周期、奖励领取、伤害实现、Explore 地图与剧情导航、Growth 等级／觉醒／装备／技能强化及跨重启缺定义保护、Collection 图鉴／任务／购买事务，以及 Platform 导航与皮肤均已完成双端及真实宿主核验；四条通用出口（契约登记、四档归属、guard 细粒度策略与运行期代理、双端契约）全部满足，Phase 3 状态为「已完成」。活动日程属于 Phase 5，任务奖励、兑换与持久续玩不在本阶段范围。

## 当前状态与证据

Guard 细粒度策略、伤害实现与技能依赖交界已核对至 2026-11-17 的已提交实现。完整回归、Windows 11 WebView2 157 与 MuMu Android 15／WebView 110 的真实宿主共用契约均已实跑；其他条目保留各自的历史验证范围，不代表文档站页面实测。

| 证据类型 | 位置或内容 | 结论 |
| :--- | :--- | :--- |
| 战斗运行载荷 | `test/unit/battle-runtime.test.ts`、`test/contract/battle.test.ts` | 既有记录覆盖种子、封装、原子回滚、终局、单次结算、快照隔离与可重放 |
| 机制插槽载荷 | `test/unit/battle-mechanisms.test.ts` | 最初 8 项校验用例对应全量 966 项通过、76 项跳过；后续新增输入校验及合成规则调用、事件与随机交接、失败回滚用例 |
| 界面实现与导航 | `test/contract/platform.test.ts`、`test/ui/screen-host.test.ts`、`test/unit/story-screen.test.ts` | 覆盖界面选择、默认回落、挂载撤销与剧情结果通知 |
| 皮肤 | `test/contract/skin-pipeline.test.ts`、`test/ui/skin-engine.test.ts`、`skin-coverage.test.ts`、`skin-hit-area.test.ts` | 覆盖真实装载链路、样式应用／撤回、皮肤名与透明可点区域 |
| 外壳操作 | [当前状态与测试](/phases/status)中的系统 Edge 与 Android 历史记录 | 导航、设置、12 个内置界面覆盖检查、返回键与默认皮肤已有对应实跑记录 |
| 原生共用契约 | 见[当前状态与测试](/phases/status) | Windows 11 WebView2 157 共用契约 504 项通过、4 项按条件跳过，MuMu Android 15／WebView 110 共用契约 499 项通过、4 项按条件跳过；S5、Explore、Growth、Collection、Extra、Platform 与 Guard 运行期代理均通过 |
| Battle 伤害实现与公式记录 | `test/contract/battle-damage.test.ts`、`test/unit/battle-damage.test.ts`、`test/ui/battle-screen.test.ts` | 9 项共用契约在两种真实宿主通过，覆盖选择、卸载、机制组合、AI／AUTO、原子拒绝与记录来源；七类攻击兼容及界面诊断隐藏另有验证 |
| Battle 奖励与结算页 | `test/contract/battle-rewards.test.ts`、`test/ui/battle-reward.test.ts` | 覆盖条件、解析、幂等领取、预检失败、序列中止、Save 往返与结算区错误展示 |
| Extra 生命周期 | `test/contract/extra.test.ts` | 原创签名外部插件夹具覆盖登记、真实 DOM、退出通知、异常清理与卸载；Extra 的 7 项在两种真实宿主均通过 |
| Explore 地图与道具 | `test/contract/explore.test.ts`、`explore-command.test.ts`、`test/ui/explore-screen.test.ts` | 覆盖四类动作、机制与通知、库存扣减、寻路回落、真实图片、键盘、剧情往返和中止清理；不提供地图存档 |
| Growth 跨重启缺定义保护 | `test/contract/growth-save.test.ts`、`save.test.ts`、`growth-restart.test.ts` | 两种原生宿主共用契约与三阶段实际重启均通过；缺包另存仍受保护，补齐定义恢复 |
| Growth 觉醒、装备与技能强化 | `test/contract/growth-awaken.test.ts`、`growth-equipment.test.ts`、`growth-skills.test.ts`；页面键盘测试 | 13 项新增契约在两个原生宿主通过，含 Save 往返；跨重启保护见后续验收记录 |
| Growth 等级与强化 | `test/contract/growth.test.ts`、`test/ui/growth-screen.test.ts` | 覆盖数据表、显式旗标、公式与机制改写、存档往返、真实 DOM 与键盘；觉醒、装备与技能强化的专项契约见上行 |
| Growth／Battle 数值交界 | `test/unit/battle-growth.test.ts`、`test/contract/battle-growth.test.ts` | 覆盖显式关联、共享目标、公式替换、阵形顺序、快照、序列与 Save 后再次开局；本期双端与真实宿主验收通过 |
| Collection 图鉴与购买 | `test/contract/collection.test.ts`、`test/ui/collection-screen.test.ts` | 覆盖解锁幂等、任务状态及后续补充的可选静态奖励发放、价格与购买、存档往返、真实 DOM、键盘和尺寸监听清理；活动日程属于 `Online` |

内置战斗包已能经剧本触发、完整结算并回写结果；S5 的场景、统计、AUTO 与序列均有双端及真实宿主契约记录。Explore 的地图与剧情导航、Growth 的等级／强化／觉醒／装备／技能强化与跨重启缺定义保护、Collection 的图鉴与购买、Extra 的受控生命周期以及 Platform 的导航栈与皮肤均已完成验收，Phase 3 已登记交付与通用出口全部闭合。

## 非本阶段范围与边界说明

| 项目 | 说明 |
| :--- | :--- |
| 跨进程战斗续玩 | S5、策略替换生命周期、奖励与伤害实现交界已完成；跨进程战斗状态续玩未纳入 Phase 3，不作为本阶段出口。 |
| 探索会话边界 | Explore 的地图、热区、道具与寻路在会话内闭合；地图与库存不自动写 Save。 |
| 任务奖励与在线活动 | Collection 的图鉴、任务状态与商店购买事务在 Phase 3 已完成（2026-12-02 另已补充可选静态奖励发放）；兑换与活动日程分别归属后续登记与 Phase 5。 |
| 玩法模块异步边界 | Extra 的受控生命周期已完成；异步工作由模块自己的作用域撤销，不设跨模块异步挂起协议。 |
| 多平台与后续适配 | 输入路由、性能分级、无障碍、云存档与全平台原生自动化归属 Phase 4，详见[当前状态与测试](/phases/status)与[Phase 4–6](/phases/phase-4-6)。 |
| 范围蔓延 | 玩法内容容易把「框架能力」与「示例内容」混在一起；示例只保留最小可验证数据。 |

## 相关页面

- [阶段总览](/phases/)
- [Phase 2：演出与音频](/phases/phase-2)
- [Phase 4–6：平台、在线与创作](/phases/phase-4-6)
- [Battle 大插件](/plugins/battle)
- [Explore 大插件](/plugins/explore)
- [Growth 大插件](/plugins/growth)
- [Collection 大插件](/plugins/collection)
- [Extra 大插件](/plugins/extra)
- [Platform 大插件](/plugins/platform)
- [规划中的大插件](/plugins/planned)
- [插槽与实现位](/concepts/slots)
- [policy 与写边](/concepts/policy-and-writes)
- [当前状态与测试](/phases/status)
