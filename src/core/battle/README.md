# Battle 接口

依据设计文稿 §18 Battle、§27 与附录 D Q71／Q72（doc-v1.61.0）。当前契约为 `battle@1`，声明见 [contract.ts](contract.ts)，实现见 [index.ts](index.ts)。本页描述当前骨架，不代表 Phase 3 的具体战斗规则已经交付。

## 当前范围

- `battle:host` 提供 `start`、`dispatch`、`settle`、`stop` 四步生命周期。
- `battle:state` 返回当前状态的冻结副本；`BattleSpec`、`BattleAction`、`BattleResult` 与 `BattleSnapshot` 暂为可结构化克隆的不透明对象。
- 默认 `battle:disc-policy@1` 创建 `validate`、`resolve`、`settle` 三个阶段的通用规则管线，当前不注册具体规则。
- `battle:resolve-formula`、`battle:resolve-turn-order` 与 `battle:resolve-targeting` 已提供机制句柄，但精确输入输出尚待接口登记，当前不宣称已执行具体战斗机制。
- `battle:ai@1` 与 `battle:damage-pipeline@1` 为 `public`、`single`、`vacant`，当前没有默认条目。

Battle 不直接依赖 Stage、Audio、Save 或 Shell。具体字段、确定性随机状态、机制输入输出、玩法规则与存档归属，须按 Phase 3 接口登记后再实现。

## 已确认、尚未接入的运行语义

附录 D Q71 于 2026-10-18 修订（doc-v1.81.0）：

- 即时操作逐次提交；盘选择在界面暂存，确认后整组有序提交，非法整组不推进战斗状态和随机状态。
- 调用方显式提供 32 位种子，算法沿用 ScriptPlay 的 mulberry32，快照记录算法标识与当前状态；不从时间或 `Math.random` 隐式生成种子。
- 规则判定终局后才允许结算；重复结算返回同一结果，不重复通知。奖励和 Save 接口登记前不自动发奖或写档，不取消阶段出口的进度写入要求。

共享随机算法已提取到 [random.ts](../../shared/random.ts)，ScriptPlay 使用该实现且保留原有序列与存档格式。Battle 的行动、快照和终局等具体字段尚待登记，不能把上述语义或随机算法准备工作记作完整战斗实现。

## 验证

[Battle 合约用例](../../../test/contract/battle.test.ts)覆盖两端生命周期、快照冻结、默认阶段、实现位空缺及非法生命周期调用。

[随机状态用例](../../../test/contract/random.test.ts)覆盖既有序列、32 位回绕、序列化恢复与独立状态交错。Node 和系统 Edge 已通过；本次新用例未在原生 WebView 中复跑，也不证明 Battle 已接入随机状态。
