# Battle 接口

依据设计文稿 §18 Battle、§27 与附录 D Q71／Q72／Q93（doc-v1.83.0）。当前契约为 `battle@1`，声明见 [contract.ts](contract.ts)，根插件见 [index.ts](index.ts)，运行载荷与状态机见 [runtime.ts](runtime.ts)。本页描述框架边界，不代表 Phase 3 的具体战斗规则已经交付。

## 当前范围

- `battle:host` 提供 `start`、`dispatch`、`settle`、`stop` 四步生命周期。
- **运行载荷**：`BattleSpec = { seed, data }`，`BattleAction` 为 `{ kind: 'immediate', action }` 或 `{ kind: 'turn', actions }`，`BattleFrame = { data, random: { algorithm: 'mulberry32', state }, result? }`，`BattleSnapshot` 为 `idle` 或 `active`／`ended`／`settled` 加 `frame`。
- **校验**：`seed` 与随机 `state` 是 0～4294967295 的整数，缺失、越界或小数即拒绝，不静默截断；整回合必须是非空有序数组且逐项为对象；`result` 只能由规则产出。
- **原子提交**：一次 `dispatch` 把状态副本与整组行动交给规则管线，规则用显式 `frame.random.state` 算出新状态与随机状态；返回值任一项不合格（含随机状态越界）时，战斗状态、随机状态、结果与通知都保持调用前状态。
- **终局与结算**：规则给出 `result` 后状态为 `ended` 并拒绝新行动；未终局时 `settle()` 拒绝；首次结算改为 `settled`、缓存结果并只发一次 `battle:on-settle`，再调用返回独立的同值副本；`stop()` 清除本场状态并回到 `idle`。
- **通知**：成功提交后 `battle:on-action` 广播本次提交的行动封装、`battle:on-turn` 广播新的状态快照。
- 默认 `battle:disc-policy@1` 创建 `validate`、`resolve`、`settle` 三个阶段的通用规则管线，**当前不注册具体规则**，因此默认实现下战斗不会推进随机状态、不会进入终局。
- `battle:ai@1` 与 `battle:damage-pipeline@1` 为 `public`、`single`、`vacant`，当前没有默认条目。

Battle 不直接依赖 Stage、Audio、Save 或 Shell。实际盘系统与默认战斗规则、三个机制插槽的精确输入输出与执行接线、Battle 的 Save 归属、奖励与进度写入，均须另行登记。

## 验证

[运行载荷与状态机用例](../../../test/unit/battle-runtime.test.ts)用合成盘策略覆盖：显式种子与随机状态校验、即时／整回合分派、非法整组与越界返回的原子回滚、终局限制、重复结算单次通知、快照隔离与同序列可重放。

[根插件用例](../../../test/contract/battle.test.ts)覆盖插槽登记、空快照、显式种子与数据形状、默认盘策略下合法封装被接受但状态不变，以及未开始／未终局／重复 start 的拒绝。

合成规则只用于验证框架边界，不冒充默认玩法已经交付。
