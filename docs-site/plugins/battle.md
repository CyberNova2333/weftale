---
title: Battle 战斗
description: Battle 大插件 battle@1 的最小生命周期外壳、只读快照、通用规则管线与空缺的实现位。
---

# Battle（战斗）

Battle 当前提供的是最小生命周期外壳与通用规则管线，不是完整的战斗系统。页面描述的范围以 `src/core/battle/contract.ts` 与现有实现为准；具体数值、结算规则与机制输入输出尚未登记。

## 顶部信息表

| 项 | 内容 |
| :--- | :--- |
| 契约版本 | `battle@1` |
| 当前状态 | 实现中 |
| 源码目录 | `src/core/battle` |
| 页面定位 | 说明已可调用的生命周期、状态快照、默认盘策略与尚未实现的玩法部分 |

## 职责

负责：

- 提供战斗的四步生命周期：开始、提交行动、结算、停止；
- 返回当前战斗状态的冻结快照；
- 提供盘策略实现位与默认的通用规则管线；
- 声明战斗公式、行动顺序与目标选择三个机制插槽；
- 广播回合、行动与结算通知。

不负责：

- 具体战斗规则、数值、属性克制、状态效果与连携；
- 敌方 AI 与伤害管线；两者当前没有默认条目；
- 确定性随机状态、战斗存档归属与 UI；
- 舞台、音频或外壳的演出；Battle 不直接依赖这些大插件。

## 对外接口

名称与 policy 以 `src/core/battle/contract.ts` 为准。

| 名称 | 类别 | policy | 说明 |
| --- | --- | --- | --- |
| `battle:host` | 服务 | `trusted` | `start`、`dispatch`、`settle`、`stop` |
| `battle:state` | 服务 | `trusted` | `snapshot()` 返回冻结副本 |
| `battle:resolve-formula` | 机制插槽 | `trusted` | 只声明；精确输入输出尚未登记 |
| `battle:resolve-turn-order` | 机制插槽 | `trusted` | 只声明；精确输入输出尚未登记 |
| `battle:resolve-targeting` | 机制插槽 | `trusted` | 只声明；精确输入输出尚未登记 |
| `battle:on-turn` | 通知 | — | 载荷为战斗快照 |
| `battle:on-action` | 通知 | — | 载荷为本次行动 |
| `battle:on-settle` | 通知 | — | 载荷为结算结果 |
| `battle:disc-policy@1` | 实现位（single） | `public` | 默认 `builtin`，卸载后回落 |
| `battle:ai@1` | 实现位（single） | `public` | 当前空缺，无默认条目 |
| `battle:damage-pipeline@1` | 实现位（single） | `public` | 当前空缺，无默认条目 |

`BattleSpec`、`BattleAction`、`BattleResult` 与 `BattleSnapshot` 当前都是可结构化克隆的不透明对象；字段须待接口登记后确定，本页不推测具体形状。

## 关键语义

### 生命周期

```text
start(spec)
  └─ dispatch(action) ──> dispatch(action) ──> ...
       └─ settle() ──> stop()
```

- `start(spec)`：若已开始则报错，要求先 `stop()`；没有可用的盘策略实现时报错；成功后保存规格的冻结副本。
- `dispatch(action)`：未开始或已结算时报错；行动必须是可结构化克隆的对象。
- `settle()`：未开始时报错；标记为已结算，广播 `battle:on-settle` 并返回结果。
- `stop()`：清空当前运行状态；之后可再次 `start`。

### 状态与冻结

- `battle:state.snapshot()` 在战斗未开始时返回空的冻结对象。
- 运行中返回当前状态的深冻结、结构化克隆副本；调用方不能通过返回值修改内部状态。
- 规格、行动与状态都必须能结构化克隆；非对象或不可克隆的值会被拒绝。

### 规则管线

- 默认盘策略 `builtin` 创建含 `validate`、`resolve`、`settle` 三个阶段的通用规则管线。
- 管线当前不注册任何具体规则；`dispatch` 运行管线后更新状态。
- `battle:disc-policy@1` 是 single 实现位；替换实现必须提供 `create()`，返回兼容的规则管线。
- 具体玩法规则应以实现位默认条目的形式提供，不硬编码进生命周期。

### 通知顺序

一次 `dispatch` 成功后依次广播：

1. `battle:on-action`，载荷为本次行动的冻结副本；
2. `battle:on-turn`，载荷为更新后的状态快照。

`settle` 成功后广播 `battle:on-settle`。通知监听者拿到的都是副本，不能借此改写内部状态。

### 机制插槽

- `battle:resolve-formula`、`battle:resolve-turn-order`、`battle:resolve-targeting` 已提供机制句柄。
- 三者的精确输入输出尚待接口登记；当前不宣称已执行具体战斗机制。
- 在接口登记前，不应依据名称推测字段；实现与调用一律以 `contract.ts` 及后续登记为准。

## 当前实现范围

- 实现中：`battle:host` 四步生命周期、错误分支、`battle:state` 冻结快照、默认盘策略的三阶段管线、三个通知的发出、实现位空缺状态与非法生命周期调用的契约用例。
- 未实现：具体战斗规则与数值、属性克制、状态效果、连携、大招、结算公式；这些未注册进默认盘策略。
- 未实现：确定性随机状态、战斗状态的存档归属、与 Save 的进度衔接。
- 未实现：`battle:ai@1` 与 `battle:damage-pipeline@1` 的默认条目；两个实现位均为 vacant。
- 未实现：三个机制插槽的实际执行；目前只有声明与句柄，输入输出未登记。

## 相关链接

- [插槽与实现位](/concepts/slots)：single、vacant 与 fallback 对战斗实现位的影响。
- [policy 与写边](/concepts/policy-and-writes)：`public` 实现位与 `trusted` 机制插槽的写边约束。
- [装载管线与 guard](/architecture/loader-guard)：替换盘策略或登记实现位时的准入流程。
- [Phase 3 玩法与内容](/phases/phase-3)：Battle 及后续玩法插件的阶段边界。
- [规划中的大插件](/plugins/planned)：Explore、Growth、Collection、Extra 的登记状态。
