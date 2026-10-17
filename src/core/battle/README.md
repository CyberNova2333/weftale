# Battle 接口

依据设计文稿 §18 Battle、§27 与附录 D Q71／Q72（doc-v1.61.0）。当前契约为 `battle@1`，声明见 [contract.ts](contract.ts)，实现见 [index.ts](index.ts)。本页描述当前骨架，不代表 Phase 3 的具体战斗规则已经交付。

## 当前范围

- `battle:host` 提供 `start`、`dispatch`、`settle`、`stop` 四步生命周期。
- `battle:state` 返回当前状态的冻结副本；`BattleSpec`、`BattleAction`、`BattleResult` 与 `BattleSnapshot` 暂为可结构化克隆的不透明对象。
- 默认 `battle:disc-policy@1` 创建 `validate`、`resolve`、`settle` 三个阶段的通用规则管线，当前不注册具体规则。
- `battle:resolve-formula`、`battle:resolve-turn-order` 与 `battle:resolve-targeting` 已提供机制句柄，但精确输入输出尚待接口登记，当前不宣称已执行具体战斗机制。
- `battle:ai@1` 与 `battle:damage-pipeline@1` 为 `public`、`single`、`vacant`，当前没有默认条目。

Battle 不直接依赖 Stage、Audio、Save 或 Shell。具体字段、确定性随机状态、机制输入输出、玩法规则与存档归属，须按 Phase 3 接口登记后再实现。

## 验证

[Battle 合约用例](../../../test/contract/battle.test.ts)覆盖两端生命周期、快照冻结、默认阶段、实现位空缺及非法生命周期调用。
