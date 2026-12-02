---
title: Growth 大插件
description: 等级与强化的数据表、显式进度旗标、可换公式、消耗与独立养成页。
---

# Growth（养成）

Growth 提供等级读取、强化、素材数量和独立养成页，并可经 Battle 的显式关联在开局交接基础数值。觉醒、装备与技能强化已接入，宿主验收记录见本页末尾；数值交界的接口和限制见 [Battle 文档](/plugins/battle#growth-数值交界)。

契约版本为 `growth@1`，源码位于 `src/core/growth/`。

## 接口

| 名称 | 类型 | policy | 用途 |
| --- | --- | --- | --- |
| `growth:stats` | 服务 | `trusted` | 读取目标当前等级、上限与属性，执行一次强化 |
| `growth:save` | 服务 | `closed` | 保存与恢复觉醒及技能依赖诊断，供框架内部存档交界使用 |
| `growth:items` | 服务 | `trusted` | 查询素材余额、列出持有素材、授予素材 |
| `growth:equipments` | 服务＋registry | `trusted`／`public` | 装备库存、跨目标份额、穿戴与卸下 |
| `growth:skill-ups` | 服务＋registry | `trusted`／`public` | 技能等级读取、逐级消耗与强化 |
| `growth:resolve-cost` | 机制插槽 | `trusted` | 求得到达下一级的实际消耗 |
| `growth:resolve-cap` | 机制插槽 | `trusted` | 求目标当前等级上限 |
| `growth:on-enhance` | 通知 | — | 强化成功后广播实际变化 |
| `growth:on-awaken` | 通知 | — | 觉醒成功后广播阶数、属性表与实际消耗 |
| `growth:formula@1` | 实现位（single） | `public` | 计算指定等级的属性；内置 `table`，卸载回落 |

公共 registry 为 `growth:profiles`、`growth:tables`、`growth:items`、`growth:awakenings`、`growth:equipments`、`growth:skill-ups`。素材 registry 与库存服务同名，只提供一个入口；装载器的分层授权与库存操作分别按既有规则执行。

## 数据与旗标

养成目标、属性表与素材分别写入 `data/growth/profiles/`、`data/growth/tables/`、`data/growth/items/` 下的命名空间目录。条目 ID 由路径决定，不在正文重复写 ID。

```ts
interface GrowthProfile {
  table: string    // growth:tables 的条目 ID
  level: string    // 当前等级旗标
  formula?: string // 可选的公式实现名
  equipments?: Record<string, string> // 装备 ID → 已穿戴布尔旗标
}

interface GrowthTable {
  levels: Record<string, {
    stats: Record<string, number>
    cost?: { item: string; count: number }[]
  }>
}

interface GrowthItem {
  name: IrText
  description?: IrText
  count: string    // 素材数量旗标
}
```

等级键是不带前导零的正整数，从 1 起连续。属性名使用小写本地 ID，值为有限数；框架不预设属性集。一级不写消耗，二级起必须显式给出非空消耗。漏填消耗不会被当成免费强化。

进度字段没有隐含的资源路径或内存副本。等级旗标未写时读作 1，素材数量旗标未写时读作 0；已有值必须分别是正整数和非负安全整数。旗标仍服从 `state:flags` 的名称、保留命名空间与已装载所有者约束，并由既有 Save 流程按归属保存。

## 读取与强化

`growth:stats.read(target)` 返回：

```ts
{
  target: string
  tier: number
  awaken?: { tier: number; table: string; cost: { item: string; count: number }[] }
  level: number
  cap: number
  stats: Record<string, number>
  next?: { level: number; cost: { item: string; count: number }[] }
}
```

`growth:stats.enhance(target)` 在每次调用时重新求上限、公式与下一级消耗，不沿用旧页面缓存。它先检查全部素材余额、相关旗标的数值与所有权，再算出新等级的属性和后续消耗；全部通过后才逐项扣除素材并写入新等级。等级旗标和本次使用的素材数量旗标不得复用同一个字段。

失败不写旗标，也不发通知。成功后广播 `{ target, previous, level, stats, cost }`，其中 `previous` 是原等级，`stats` 是强化后的属性，`cost` 是实际扣除的消耗。

### 可换公式

`growth:formula@1` 条目提供：

```ts
calculate({ target, level, table }): Record<string, number>
```

内置 `table` 只返回 `table.levels[String(level)].stats` 的独立副本，不插值、不使用随机数，也不额外修改数值。养成目标声明 `formula` 时，该实现名必须与当前生效实现一致，否则明确报错。插件登记其他公式后按既有选择规则使用；卸载所选实现会回落到 `table`。

### 上限与消耗机制

- `growth:resolve-cap` 接收 `{ target, level, table }`，返回 `{ cap }`。默认取表中最大等级；上限小于当前等级或当前等级缺表时拒绝。
- `growth:resolve-cost` 接收 `{ target, level, nextLevel, table }`，返回 `{ cost }`。默认读取目标等级的消耗，缺失或空数组即报错。
- 两个机制均为 `trusted`，输出整份校验。异常或非法输出不改变等级、库存或通知记录。

## 素材服务

`growth:items` 提供：

| 方法 | 行为 |
| --- | --- |
| `balance(item)` | 返回指定素材的当前数量；未知条目报错 |
| `grant(item, count = 1)` | 授予正整数数量的素材，返回授予后总数 |
| `list()` | 返回数量大于零的 `{ item, count }` 独立数组 |

没有 `reset`。页面关闭、插件撤销或剧本中止不会清除长期旗标；卸载数据包只撤销条目，不清除已保存的数值。

## 觉醒、装备与技能强化

例如角色在第 0 阶达到等级上限，持有两份觉醒素材。调用 `growth:stats.awaken(target)` 后扣除两份素材、将第 1 阶的已觉醒旗标写为 true；第 0 阶的等级旗标保持不变，第 1 阶从自己的等级旗标读取，未写时为 1。下次开战经已有显式交界取得新属性，已经开始的战斗保持原快照。

觉醒条目位于 `data/growth/awakenings/`，形状为 `{ profile, tier, table, level, flag, cost }`。tier 从 1 起，同一目标不得重复；每阶指定自己的属性表、等级旗标和已觉醒布尔旗标，消耗非空。当前阶取连续已觉醒的最高阶。觉醒要求当前阶满级；缺少下一阶、余额不足或新阶求值失败时拒绝写入。成功通知为 `{ target, previousTier, tier, table, cost }`。

装备条目位于 `data/growth/equipments/`，形状为 `{ name, description?, stats, count }`。`growth:equipments` 服务与 registry 共用入口，提供 `list()`、`balance(item)`、`grant(item, count = 1)`、`equipped(target)`、`equip(target, item)`、`unequip(target, item)`。前者列出正余额的 `{ item, count }`；穿戴查询与修改返回装备 ID 数组。目标通过 `equipments` 映射声明穿戴旗标。

持有一件装备时，角色甲穿戴后角色乙不能同时穿戴；甲卸下后乙才可穿戴。穿戴不扣库存，只写布尔旗标。外部把持有数量写低不会撤销已成立的穿戴，只阻止新增穿戴。属性为公式结果加上各已穿戴装备的逐属性加算；合成溢出在写入前报错。

技能强化条目位于 `data/growth/skill-ups/`，形状为 `{ target, skill, level, cap, costs }`。cap 是至少为 2 的安全整数；costs 按当前等级 1..cap−1 逐级给出非空消耗。skill 只校验 ID 形状，不解释战斗语义。`growth:skill-ups.read(target, skill)` 返回 `{ target, skill, level, cap, next? }`，next 为 `{ level, cost }`；`list(target)` 返回该目标全部技能读数；`enhance(target, skill)` 扣素材并升一级，返回新读数。没有新增技能通知或机制插槽。

上述状态都只存在于显式旗标中。余额、所有者、旗标冲突和返回数值先校验，再按既有旗标接口逐项写入；不新增事务存储。装备和技能区通过旗标订阅刷新，按钮支持键盘，结果区使用 `aria-live`。

运行中撤层或重启时缺少已觉醒条目，都会明确报错并保留旗标。保护关系随存档保存，缺包另存也不会丢失；新档只限制受影响目标，旧档缺少足够信息时采用保守限制。

例如角色甲的技能升到 2 级，战斗主动技能通过 `growth: { target, skill, levels }` 显式绑定它，开局采用 2 级冷却与效果。当前场保持开局快照，下场再读新等级；没有基础属性关联也能单独绑定技能。Growth 保持通用等级服务，Battle 负责效果语义，详见 [主动技能等级交界](/plugins/battle#主动技能等级交界)。

技能读取、列表与强化遵守依赖诊断：缺强化条目或等级旗标绑定不相容时明确报错；同目标的其他已确认技能仍可读取，列表不能把缺定义显示成“没有技能”。

## 缺定义与跨重启保护

存档的可选 `growth` 字段为 `{ schema: 2, awakenings: [{ id, profile, tier, flag }], skillUps: [{ id, target, skill, flag }], unresolvedUnits?, unresolvedSkillUnits? }`。它记录旗标所对应的觉醒条目、角色与阶数，实际进度仍只读旗标。框架通过封闭服务 `growth:save.snapshot(flags)` 和 `restore({ growth?, flags, units })` 交接记录；生成快照采用字段机制处理后的保存值，损坏数据在恢复状态之前拒绝。

例如角色甲已觉醒，重启时定义包缺失：甲的属性读取、等级强化、继续觉醒、依赖属性的穿戴校验和关联战斗开局都会拒绝，角色乙仍可使用。装回相容定义后重新求值恢复，不改库存、不补发觉醒通知。缺包期间另存仍保留关系，不会在第二次重启时回落为未觉醒。

旧存档没有依赖字段时，必须核对原单元身份及版本。缺包或版本不匹配时无法确定影响角色，暂时阻止全部 Growth 数值计算，保留旗标及其他不依赖该数值的功能；整份待核原始单元清单写入 `unresolvedUnits`，核对期间不采信临时定义；全部原身份与版本齐全后解除。新读档替换诊断上下文，避免槽位之间互相影响。编解码器丢弃该字段时拒绝保存。

新写入使用 schema 2，读取兼容无字段及 schema 1；旧程序会拒绝 schema 2。技能依赖只记录条目 ID、目标、技能和等级旗标名，实际等级仍在旗标中。保存采用字段机制后的最终值，显式的 1 级也保留关系，未写的默认 1 级不生成进度。相容定义装回后恢复原等级，不扣款、不补发通知。

没有技能依赖的旧档（包括 schema 1）须核对整份原单元身份与版本。未核完时保留 `unresolvedSkillUnits`，不采信临时定义，阻止技能读取、列表、强化和绑定战斗开局；全部原包齐全后建立关系。此清单与觉醒的 `unresolvedUnits` 独立，技能迁移不会单独阻断已经确认的基础属性。技能服务同时遵守目标已有的觉醒缺定义限制。

## 独立养成页

`core:growth` 经 `ui:screen@1` 登记，只接收 `{ target }`。可经现有导航打开：

```ts
uiNavigator.open('core:growth', { target: 'demo:hero' })
```

页面使用普通 DOM，不创建 Stage 场景。它显示目标 ID、当前等级／上限、属性、下一级消耗与素材余额。「强化」按钮支持焦点与键盘，每次点击只调用一次 `enhance`；失败显示原因，到达上限或读取失败时禁用。

页面订阅 `state:flags`，同一轮里的多次变化合并为一次重画；撤下时退订并移除页面，迟到的文本解析不写回旧界面。「返回」只退栈，不清除进度。本期没有剧本指令、主页快捷入口、独立美术资源协议或控件皮肤名。

## 边界与验证

当前不包括经验值、任务奖励、数值兑换或活动日程。Growth 不自动改写 Battle 的单位或属性；需要交界时由 Battle 的公共 registry `battle:growth-links` 显式关联单位与养成目标，在开局只读调用 `growth:stats.read`，映射 HP／攻击／防御，并可选交接当前等级。缺服务、目标或属性时明确拒绝，不回落原值；当前战斗不随后续强化变化，序列仍按原规则继承当前值。具体写法见 [Battle 数值交界](/plugins/battle#growth-数值交界)。

验证入口：

- `test/unit/growth-data.test.ts`：数据校验、内存旗标下的读取与强化、失败不写和通知边界。
- `test/contract/growth.test.ts`：真实装载与撤层、公式回落、机制改写审计、显式旗标授予，以及真实 Save 写入和读回。
- `test/ui/growth-screen.test.ts`：真实 DOM、键盘强化、旗标订阅、上限与错误、撤下清理和导航返回。
- `test/unit/battle-growth.test.ts`、`test/contract/battle-growth.test.ts`：显式关联、快照、公式、共享目标、缺服务与缺属性、序列及 Save 后再次开局。

完整回归 1252 项通过、81 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 的共用契约各 438 项通过、2 项按条件跳过，Growth 与存档往返均通过。类型检查与两端原生构建通过。

数值交界验收：完整回归 1296 项通过、84 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 455 项通过、2 项跳过，含全部 7 项交界契约与存档后再次开局；类型检查与两端原生构建通过。

当前状态：等级、强化、觉醒、装备、技能强化、本期显式数值交界与跨重启保护范围已完成；Growth 插件整体仍为实现中。本页范围不等于 Growth 的全部长期目标，平台边界见[当前状态与测试](/phases/status)。

## 相关页面

- [大插件总表](/plugins/)
- [Explore 大插件](/plugins/explore)
- [Battle 大插件](/plugins/battle)
- [Save 大插件](/plugins/save)
- [Phase 3 玩法与内容](/phases/phase-3)
- [插槽与实现位](/concepts/slots)

2026-11-10 验收：Node／系统 Edge 完整回归 1322 项通过、87 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 468 项通过、2 项跳过，包含觉醒、装备、技能强化新增的 13 项。类型检查、前端调试构建与两端原生构建通过。键盘和页面交互在系统 Edge 验证，原生契约不代替原生页面逐项验收；该轮在保护补充前执行，后续验证如下。

2026-11-10 跨重启保护补验：完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。原生全套中的 3 项跳过包含需显式指定阶段的重启用例，该用例已另行三阶段执行；Growth 整体与 Phase 3 仍为实现中。

2026-11-10 技能等级交界与依赖验收：完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。原生全套中的两个重启用例按条件跳过，已另行按三个阶段执行；另两项按宿主条件跳过。Android 验证使用模拟器。

2026-11-17 Phase 3 总体验收与 Guard 代理重构复跑：完整回归 1411 项通过、101 项按环境跳过；Windows 11 WebView2 157 共用契约 504 项通过、4 项按条件跳过；Growth 本期全部交付（等级／强化／觉醒／装备／技能强化／跨重启缺定义保护）与通用出口全部闭合，Phase 3 状态收敛为「已完成」。Growth 插件整体仍维持「实现中」，本期完成不代表全部长期目标已交付；任务完成与静态奖励由 [Collection](/plugins/collection) 承担。
