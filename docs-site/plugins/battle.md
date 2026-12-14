---
title: Battle 战斗
description: Battle 的运行载荷、显式随机状态、终局与奖励结算、规则管线，以及机制插槽的输入输出校验。
---

# Battle（战斗）

Battle 提供战斗生命周期、状态快照、规则管线与机制校验。内置盘策略已经可以执行完整战斗；伤害实现、公式 Mod 和 AI 推演通过明确的边界组合，成功行动一次提交，失败保留原状态。

机制载荷最初按代码基线 `9caf58c` 登记；本页已补充后续提交中的输入校验与合成规则验证。契约声明以 `src/core/battle/contract.ts` 为准，运行载荷见 `runtime.ts`，机制类型与校验见 `mechanisms.ts`。

## 顶部信息表

| 项 | 内容 |
| :--- | :--- |
| 契约版本 | `battle@1` |
| 当前状态 | 实现中 |
| 源码目录 | `src/core/battle` |
| 页面定位 | 说明框架已支持的运行边界、规则与机制交接，以及尚未交付的具体玩法 |

## 对外接口

| 名称 | 类别 | policy | 说明 |
| --- | --- | --- | --- |
| `battle:host` | 服务 | `trusted` | `start`、`dispatch`、`settle`、`stop` |
| `battle:state` | 服务 | `trusted` | `snapshot()` 返回当前状态的独立副本 |
| `battle:rewards` | 公共 registry 与 trusted 服务 | 条目 `public`；操作 `trusted` | 装载奖励表、查询订阅与 `claim(reward, result)`；显式外观保留装载授权 |
| `battle:resolve-reward` | 机制插槽 | `trusted` | 输入 `{ reward, result, items }`，输出实际奖励 `{ items }` |
| `battle:growth-links` | registry | `public` | 显式关联我方单位与 Growth 目标；开局读取声明属性，可选交接当前等级 |
| `battle:resolve-formula` | 机制插槽 | `trusted` | 输入当前状态、行动、行动者与目标，输出事件列表 |
| `battle:resolve-turn-order` | 机制插槽 | `trusted` | 输入当前状态与可行动单位，输出单位顺序 |
| `battle:resolve-targeting` | 机制插槽 | `trusted` | 输入当前状态、行动、行动者与候选目标，输出目标子集 |
| `battle:on-turn` | 通知 | — | 载荷为成功提交后的 `BattleSnapshot` |
| `battle:on-action` | 通知 | — | 载荷为本次提交的 `BattleAction` 封装 |
| `battle:on-settle` | 通知 | — | 载荷为首次结算的 `BattleResult` |
| `battle:disc-policy@1` | 实现位（single） | `public` | 默认 `builtin`，卸载后回落 |
| `battle:ai@1` | 实现位（single） | `public` | 内置搜索式条目，支持敌方单次与 AUTO 整组行动；卸载后回落 |
| `battle:damage-pipeline@1` | 实现位（single） | `public` | 默认 `builtin`，卸载回落；同步 `resolve(input)`，支持真实结算与期望推演 |

## 可选择的伤害计算

`battle:damage-pipeline@1` 是 public、single 实现位，默认 `builtin`，获选的外部 Plugin 条目卸载后回落。外部 Plugin 登记条目后，由用户通过实现位控制面选择；插件不能代用户选择或同名顶替内置条目。

```ts
interface DamageInput extends FormulaInput {
  readonly expected: boolean
}
interface DamagePipeline {
  resolve(input: DamageInput): FormulaOutput
}
```

`resolve` 同步接收隔离的只读副本，返回既有 `events` 与可选 `random`。`builtin` 沿用原伤害规则和数值；自定义盘策略决定是否使用此接口，数据形状由策略与实现共同约定。

一次行动提交内，我方攻击、敌方攻击、反击、追击及 AI／AUTO 推演使用同一获选实现。提交结束后释放引用，下一次重新读取选择。中途切换后又切回来也会拒绝本次提交；未获选条目的无关登记不影响计算。

公式机制仍在外层：`before → 当前伤害实现 → after`。存在 replace 时变为 `before → replace → after`，不执行被替代的实现。例如，选中实现 A 后装上公式 replace Mod，攻击使用 Mod；卸下 Mod 恢复 A，再卸下 A 的插件则回到 `builtin`。

- `expected: true` 表示期望推演。实现输出及最终机制输出都不得包含 `random`，即使状态值未变化也拒绝；规则项保存模式，不能通过改写输入中的提示字段把推演变成真实结算。
- 缺方法、异步返回、异常、稀疏事件数组、不可克隆数据、坏目标或随机状态都拒绝计算。实现返回值先校验再经过 after，坏实现不能靠 after 修补。after 收到独立的可修改副本，兼容原地调整事件的已有写法；修改后再做最终校验。
- 最终事件仍按原始目标范围校验。任一失败回滚整次行动，包括状态、随机、统计和本次日志，不产生成功通知。
- `builtin` 的攻击公式覆盖普通卡、秘技、化身技、反击、追击；毒系、自伤、屏障及其他攻击阶段保持各自现有职责。

最近一次成功提交的 `PackState.log` 增加 `t: 'formula'` 记录：`slot`、实际 `source`、原始输入摘要 `input`、最终 `events` 和公式阶段 `random: { before, after }`。source 为 `{ kind: 'implementation', name }` 或 `{ kind: 'replace' }`；replace 路径不会虚构实现或 Mod 名称。推演不追加记录，界面不显示这些诊断字段。它不构成独立的重放存档。

`guard:report` 继续记录 trusted 写边的生效与摘除，公式结果留在战斗快照；两者分别反映准入和计算事实。相关实现见 `src/core/battle/damage.ts`，共用契约见 `test/contract/battle-damage.test.ts`。

### 同组攻击中的目标重定向

内置盘策略在每击调用目标机制前重新检查存活的敌对候选。原目标已被前击击倒时，改选核心格最小的存活候选，并清除属于旧目标的显式格；机制 before 收到已更新的 `current.target`，本击从新目标核心格计算命中。原目标仍有效时保留显式格并严格校验，没有候选时沿现有空目标或结束规则处理。

该规则同时用于默认公式与可选实现。Mod 返回的目标仍可为合法子集或空集，返回顺序不会改变几何原点；已有有效目标的多格覆盖规则保持。

### binary32-basic：受限的单精度实现

`binary32-basic` 是额外登记的内置条目，登记不会改变默认选择。框架控制面调用 `select('binary32-basic')` 后启用；`select('builtin')` 或 `select(undefined)` 恢复原实现。它随 Battle 根插件存在，不能像外部 Plugin 条目一样单独卸载。

#### 无开战暴击或防守被动的编成

| 支持范围 | 条件 |
| --- | --- |
| 战斗与单位 | 内置 `format: 1`，我方 1–5 名、敌方 1–9 名（共 2–14 名）；全局 ID 唯一，每名只占 0–8 中一个核心格，同侧格不冲突、异侧同格合法。每名各有五张无方向的 `gather` 卡或 `direction` 为 `'row' \| 'column'` 的 `pierce` 卡，发牌规则 `deal.hand >= 3` |
| 属性与效果 | 攻防、HP 与最大 HP 为非负 int32，所有单位为 `none` 属性；无秘技或化身定义、技能、被动、状态、卡加成、接力加伤或效果、蓄势及逐格防御；正常 MP、gauge 累积允许。一旦全队任一成员带有被动或状态，则整个编成退回纯聚能单目标校验并拒绝 `pierce` |
| 当前攻击 | 无方向 `gather` 或 `direction` 为 `'row' \| 'column'` 的 `pierce`（`slash`／`backslash` 等其他卡型域外），有效出卡位置与 combo、`chain = -1`、零接力加伤。`gather` 仅打一个敌对目标核心格；`pierce` 按在场（`hp > 0`）同线敌对核心格升序命中 0–3 名目标，各目标仅占核心格、四项判定均为零、无线性或逐格状态判定且不带 `varianceWord` |

编成人数、身份、占位及支持域校验覆盖整个单位列表，包括已倒下和本击不参与者；列表重排不改变实际攻防绑定，而贯通命中会只纳入同行或同列仍在场的敌对单位并严格按核心格升序结算。正常 MP、gauge 增长和无附加伤害／效果的角色转交继续允许。`slash`／`backslash` 贯通、多格单位与额外效果仍不在此条目的支持范围。

规则还须满足受限数值条件：`baseMin >= 1`、`max >= baseMin`，二者是可被 binary32 精确表示的非负 int32；`theoreticalMin = baseMin / 2`。浮动区间在 `[0, 2]` 内以 1 为中心对称，gather 四项系数均为有限的 `0–100`；无效果编成含 `pierce` 卡或执行 `pierce` 攻击时，`cardBase.pierce` 四项亦为 `0–100` 有限数，`piercePosition` 三项须为 `1–100` 有限数。无属性及普通攻击场景加成为缺省或 1，相关状态区间包含中性值。完整边界与逐步运算说明见 `src/core/battle/README.md` 及 `pack/binary32-basic.ts`、`pack/binary32-scalar.ts`。

计算在指定步骤舍入到 binary32，先应用浮动并乘卡系数得到单精度结果；`pierce` 在位置倍率大于 1 时再按顺序乘已舍入的 `piercePosition[position]` 并舍入一次（不先合并两个系数），随后处理上限与一次低值替换，最后转为最近整数，半值远离零。伤害事件保留请求整数；实际扣血和伤害统计按被移除的 HP 计，不把致死超额计入统计。

真实、非空的公式调用共用一条 `mulberry32` 随机流按目标核心格升序结算：每个目标先消耗一个样本，触发低值替换时再消耗第二个（会使同击后续目标与末态游标顺移一位）。浮动半宽为零也按所走分支消耗样本。该计数只指公式阶段，不包含发牌等既有阶段。`expected: true` 对每个目标使用固定中点样本并完整执行舍入链，是中点估计，不是严格数学期望；它不推进真实随机状态，输出完全省略 `random`。合法空目标在完成完整编成、当前攻击及数值参数（含 `cardBase.pierce` 与 `piercePosition`）校验后返回零事件、零随机样本；不伪造对手属性，也不执行浮动、伤害或整数化计算。

`before` 处理后的输入也必须满足支持范围。域外输入明确失败，由现有事务回滚，不会暗中切到 `builtin`；有 `replace` 接管时不会运行本实现。当前没有新增 Shell 选择界面或选择持久化，也不提供跨实现、跨版本的同 seed 轨迹保证。

验证入口包括原有 `battle-binary32-basic.test.ts`、`battle-binary32-vectors.test.ts` 与 `battle-damage-stages.test.ts`；共享契约覆盖 `battle-binary32-roster.test.ts` 的完整编成域、`battle-binary32-roster-host.test.ts` 与 `battle-binary32-pierce-host.test.ts` 的真实宿主多回合／混编／AUTO／重播与回滚、`battle-binary32-pierce.test.ts` 的横纵贯通多目标顺移取样与位置倍率契约，以及 `battle-targeting-current.test.ts` 的目标和格一致性。

#### 单格普通攻击中的暴击与一次性防守

双方合计二至十四名单位（我方 1–5 名、敌方 1–9 名）时可按任意合法比例分队，倒下的成员也计入人数。双方交替出手时共用同一列随机数，每名守方分别保留自己的防守次数。攻击守方首位、末位再回到首位时，每一击都按实际受击者当时剩下的防守次数结算。五对一时，守方首次挡住暴击便用掉这次防守，后续命中跳过已耗尽的防守判定。对已选定的目标，其他单位的站位和防守余量不会改变本击取样。若各单位均为无属性、每名只占一个核心格，开战被动可以为自己添加一条暴击（`crit`）和一条一次性暴击防守（`crit-guard`）。概率可省略，或写为能精确表示成整数千分位的正数。普通聚能卡本击的系数可以取 0 到 1，暴击倍率为 2。每击按防守判定后的实际倍率比较伤害。严格超过上限时按上限扣血，相等时直接结算，两种情况都不额外取随机数。

每击先取伤害浮动值，再按攻击方的暴击概率取样。暴击成立且目标还有防守次数时，才取防守样本。挡住便按普通伤害结算并用掉一次，失败则把机会留给下一击。例如依次攻击甲、乙、甲，第一击用掉甲的防守，乙仍有自己的机会，第三击回到甲时继续按零次结算。计入最终暴击倍率的伤害严格低于基础下限的一半时，再取一个随机数，用阈值乘新的浮动因子替换本击伤害。恰好等于阈值时直接结算，下一击从上次实际消耗的位置接续。敌方 AI 和 AUTO 分别判断普通与暴击结果是否需要补抽，使用浮动中点，并按每名守方的剩余防守概率加权。

直接使用该公式时，`before` 可以调整域内攻防，改写随机游标、已取的浮动值、目标或暴击判定会令整次行动回滚。安装 `replace` 后改用常规暴击预判，只调用替换公式。逐击与宿主契约分别见 `battle-binary32-critical.test.ts` 和 `battle-binary32-critical-host.test.ts`。

## 运行载荷

```ts
type BattleData = Readonly<Record<string, unknown>>
type BattleResult = BattleData & { readonly reward?: RewardGrant }

interface BattleSpec {
  readonly seed: number
  readonly data: BattleData
  readonly reward?: string
}

type BattleAction =
  | { readonly kind: 'immediate'; readonly action: BattleData }
  | { readonly kind: 'turn'; readonly actions: readonly BattleData[] }

interface BattleFrame {
  readonly data: BattleData
  readonly random: { readonly algorithm: 'mulberry32'; readonly state: number }
  readonly result?: BattleResult
}

type BattleSnapshot =
  | { readonly status: 'idle' }
  | { readonly status: 'active' | 'ended' | 'settled'; readonly frame: BattleFrame }
```

外层封装已固定；`data`、单条行动与结果中的具体玩法字段仍由规则定义。框架不会根据字段名猜测生命值、技能、胜负或奖励。

| 字段 | 约束 |
| :--- | :--- |
| `seed`、`random.state` | `0`～`4294967295` 的整数；缺失、越界或小数均拒绝，不静默截断 |
| `random.algorithm` | 只接受 `mulberry32` |
| `data`、`action`、每个 `actions` 元素、`result` | 可结构化克隆的非 `null`、非数组对象；允许 `{}` |
| `kind: 'turn'` 的 `actions` | 非空有序数组；一次提交整组行动 |
| `frame.result` | 由规则返回；`start` 或 `dispatch` 的顶层字段不能直接设置终局 |

即时操作使用 `immediate`。需要联合判定的一组选择使用 `turn`，整组合法后才提交。行动封装不预设盘数或规则数值。

开始战斗时必须显式给出种子；随机状态从该种子起步并进入快照。使用随机数的规则从当前状态计算，再把新状态随 `BattleFrame` 交回。框架不从时间或 `Math.random` 隐式取种子，也不为每次行动自动推进随机状态。

## 生命周期与通知

<DiagramFrame
  src="/diagrams/battle-lifecycle.html"
  title="Weftale 战斗驱动生命周期（交互式动态图表）"
  aspect="1130 / 368"
  new-tab-label="在新窗口全屏打开 ↗"
/>

> `stop()`：清除本场状态，随时可回到 `idle`。

| 调用 | 行为 |
| :--- | :--- |
| `start(spec): Promise<void>` | 校验种子与数据，创建本场规则管线；已开始或没有可用盘策略时拒绝 |
| `dispatch(action): Promise<void>` | 仅 `active` 可调用；将整个行动封装交给管线，校验返回的完整状态后提交 |
| `settle(): Promise<BattleResult>` | 仅已进入终局后可结算；首次转为 `settled`，重复调用返回独立的同值结果副本 |
| `stop(): Promise<void>` | 清除运行状态与本场管线；之后可重新开始 |
| `snapshot(): BattleSnapshot` | 未开始或停止后返回 `{ status: 'idle' }`；其余状态带 `frame` |

规则返回 `result` 后状态变为 `ended`，立即拒绝新行动。`settle()` 固化规则已经给出的结果；规格声明了 `reward` 时，再经奖励服务领取并附加 `RewardGrant`，奖励本身沿用 `state:flags` 的 Save 归属。奖励处理失败会照常返回战斗结果并发出首次结算通知，不伪造领取结果。

## 奖励领取与进度

数据包在 `data/battle/rewards/<ns>/<name>.json` 提供 `battle:rewards` 条目，稳定的奖励 ID 为 `<ns>:<name>`。条目写法如下：

```ts
interface RewardEntry {
  readonly when?: { readonly outcomes: readonly ('win' | 'lose' | 'complete')[] }
  readonly claimed: string
  readonly items?: readonly { readonly flag: string; readonly count: number }[]
}

interface RewardGrant {
  readonly reward: string
  readonly granted: boolean
  readonly claimed: boolean
  readonly items: readonly { readonly flag: string; readonly count: number }[]
}
```

`when.outcomes` 必须是非空且不重复的结果列表，缺省为 `['win']`。不满足条件时返回空 `items`，不写领取旗标。基础 `items` 可省略或为空；实际奖励经 `battle:resolve-reward` 输入 `{ reward, result, items }` 求得 `{ items }`，默认原样返回基础列表。机制可依据结果、回合与统计生成奖励，但输出须是非空、旗标不重复且数量为正安全整数的数组；异常或坏输出不写旗标。

`battle:rewards.claim(reward, result)` 返回 `RewardGrant`。首次领取先求条件和实际奖励，核对数量、全部写入旗标互不相同及所有者，再逐项增加进度并最后写 `claimed: true`。重复领取返回 `granted: false, claimed: true`，`items` 仍是当次解析结果而不是历史台账。`granted` 区分本次是否实际写入，`claimed` 表示当前领取事实。

`state:flags` 没有通用事务接口；服务预检所有可预见拒绝后逐项提交，不新增存储或事务旁路。旗标由显式条目指定，不由框架构造玩家、活动或货币名称。

遭遇的可选 `data.reward` 引用奖励 ID，经 `BattleSpec.reward` 交给结算层，不进入单位状态或规则表。连续遭遇每一步可独立领取；后续开局失败、撤退或中止不回滚已提交奖励。同一步骤重复结算不会重复发放。停止战斗、离开结算页与卸载条目均不清除长期旗标。

结算页继续复用 `core:battle`：显示实际奖励与数量；重复结算显示已经领取；处理失败显示错误，不遮挡胜负与继续按钮。没有奖励规格的旧战斗保持原结果形状，也不显示奖励区。日期刷新、活动日程、兑换、奖励池与跨进程战斗事务不在此范围内。

## Growth 数值交界

公共 registry `battle:growth-links` 的条目位于 `data/battle/growth-links/<ns>/<name>.json`，用于把内置战斗包的我方单位显式关联到 Growth 目标：

```ts
interface GrowthLink {
  readonly unit: string
  readonly target: string
  readonly stats: Readonly<Partial<Record<'hp' | 'atk' | 'def', string>>>
  readonly level?: true
}
```

`stats` 至少映射一项，值是 Growth 的小写属性名；未映射字段保留单位原值。只有写 `level: true` 才把当前养成等级交给 `UnitState.level`，不改变秘技等级、技能、卡牌或被动能力。每个实际使用的单位最多一个关联；不同单位可以共享目标，每次开局对每个目标读取一次。

Battle 经 Cordis 读取 `growth:stats`，不 import Growth 模块，也不改写静态单位表。未使用关联不阻塞其他战斗；当前遭遇实际使用关联时，缺 Growth 服务、单位、目标或属性均明确拒绝开局。数值在完整单位副本上经 `validateUnit` 校验，不自动取整，不添加倍率或加算。

HP 同时决定开局当前值与上限；攻防先交接，再应用既有阵形公式。开局后强化、旗标变化、读档或撤层不追溯改变本场快照，下一场重新读取。连续遭遇先求本步初始数值，再按原规则继承当前 HP／MP。交接不写旗标、不发养成通知、不增加 Save 字段或页面。

成功 `dispatch` 后依次广播 `battle:on-action`、`battle:on-turn`。前者保留本次提交的行动封装，后者反映提交后的状态。首次 `settle()` 广播一次 `battle:on-settle`；重复结算不重复通知。

读取快照、接收开始数据和行动、接收规则返回数据时都会进行结构化克隆，并冻结普通对象层。快照是独立副本；其中的二进制视图不能依靠 `Object.freeze` 变为不可写，应按只读数据使用。

## 主动技能等级交界

例如技能的养成等级从 1 升到 2，冷却从 4 回合变为 2 回合，攻击增益从 0.2 变为 0.4。数据包必须逐级声明这些数值，框架不插值。战斗单位内 `skills[]` 可显式绑定 Growth 的目标和技能稳定 ID，单位内技能 ID 可以与之不同：

```json
{
  "id": "burst", "cooldown": 8, "target": "self", "effects": [],
  "growth": {
    "target": "demo:hero", "skill": "demo:focus",
    "levels": {
      "1": { "cooldown": 4, "effects": [{ "effect": "buff", "stat": "atk", "value": 0.2, "turns": 3, "to": "self" }] },
      "2": { "cooldown": 2, "effects": [{ "effect": "buff", "stat": "atk", "value": 0.4, "turns": 3, "to": "self" }] }
    }
  }
}
```

等级表须从 1 连续覆盖服务返回的 cap，每行完整给出冷却和效果；全部效果沿用主动技能词表，冷却为 0–99 整数。Battle 经 Cordis 读取 `growth:skill-ups.read(target, skill)`，同一目标／技能在一次开局只读一次。全部绑定核验后才建立本场状态；缺服务、缺条目、依赖未确认、非法读数或缺级都明确拒绝，不回落静态技能。

只对当前我方生效，不需要 `battle:growth-links` 基础属性映射；敌方同 ID 单位和未绑定技能沿用静态字段。运行态保存所选冷却与效果，移除绑定及整份等级表。开场半冷却使用所选值；强化、读档或卸载定义只影响下场。序列每步重新解析，不继承旧技能冷却。AUTO 使用同一战斗快照，仍不自动施放选卡前即时技能。

技能等级和依赖通过 Save 保存，缺包另存与实际进程重启仍保留保护。当前范围仅包含主动技能，不改变秘技等级、化身技解锁、接力或被动能力。

## 规则管线与提交边界

盘策略提供以下接口：

```ts
interface DiscPolicy {
  create(): RulePipeline<BattleFrame, BattleAction, BattleData>
}
```

默认 `builtin` 创建 `validate`、`resolve`、`settle` 三个阶段。规则按阶段顺序、整数优先级从小到大、登记先后执行；同名规则拒绝登记，撤销后不再执行。规则可以返回新的 `state`、后续规则使用的 `action`，以及追加到管线的 `events`。

阶段名 `settle` 表示管线中的规则阶段，可以产出终局结果；服务方法 `battle:host.settle()` 在终局之后固化并返回结果。二者发生在不同时间。

一次 `dispatch` 只在管线完成、返回的 `BattleFrame` 整份校验通过后替换内部状态。规则抛错或返回非法随机状态等数据时，不提交新状态，也不发行动与回合通知。规则应返回新状态，不能依靠修改输入对象推进状态；这套提交机制不负责撤回同一 JavaScript 运行环境中扩展代码自行产生的外部副作用。

默认 `builtin` 已接入内置规则：完整回合、状态、技能、伤害、胜负与评价结果均由实际规则推进。调用方也可通过盘策略实现位替换整套规则；通用框架不从字段名猜测玩法。

## 三个机制插槽

内置盘策略的规则项已在决策时调用以下三个机制插槽，并校验和消费输出。替换为自定义盘策略后，由该策略决定调用时机；根运行时的 `start`、`dispatch` 和 `settle` 不会在策略之外重复调用三个机制。

三个机制插槽的改写受 `trusted` policy 约束：修改它们的 Mod 须由官方清单内发布者签名，或经用户在装载裁决中同意。规则项正常调用插槽不因此改变；替换整个盘策略仍通过 `public` 的 `battle:disc-policy@1`。

### 输入与输出

| 插槽 | 输入 | 输出 |
| :--- | :--- | :--- |
| `battle:resolve-turn-order` | `{ frame, units }` | `{ order, random? }` |
| `battle:resolve-targeting` | `{ frame, action, actor, candidates }` | `{ targets, random? }` |
| `battle:resolve-formula` | `{ frame, action, actor, targets }` | `{ events, random? }` |

共同字段中，`frame` 为只读的 `BattleFrame`，`action` 为 `BattleAction`，`actor` 为字符串标识；单位、候选目标、目标和顺序均使用字符串数组。调用方负责准备有效输入，其中 `units` 应为非空、无重复的可行动单位集合。

三个输出都可交回 `random: { algorithm: 'mulberry32', state: number }`。如果机制消耗随机数，应从输入中的当前状态计算并返回新状态，再由规则项写入后续状态；省略表示这次不消耗随机数。输出校验只验证算法与数值范围，不替调用方推进或消费随机数。

### 输出校验

`mechanisms.ts` 提供三个显式校验函数，调用方应在接收机制结果后调用。它们不会因插槽名或泛型声明而自动执行，也不会直接改写 `BattleFrame`。

| 校验函数 | 拒绝条件与保留语义 |
| :--- | :--- |
| `readTurnOrder(input, output)` | 先拒绝空、重复或非法单位输入，再要求 `order` 为输入单位的完整排列；缺项、重复、外来标识与空顺序均拒绝 |
| `readTargets(input, output)` | `targets` 必须是候选集合的无重复子集；候选外目标拒绝，不静默过滤；允许空目标 |
| `readEvents(input, output)` | 逐项校验事件字段与目标归属，保留事件先后顺序 |

空目标表示这次行动没有合法目标。规则项决定将其记为落空还是拒绝本次提交；单目标、多目标上限等限制同样属于规则。

公式事件的字段如下：

```ts
interface BattleEvent {
  readonly type: string
  readonly target?: string
  readonly amount?: number
  readonly tags?: readonly string[]
}
```

- `type` 必须是非空字符串，没有内置枚举。
- 提供 `target` 时，必须属于本次输入的 `targets`。
- 提供 `amount` 时，必须是有限数；不在通用校验层预设正负或数值上限。
- 提供 `tags` 时，各项必须为非空字符串且互不重复。
- `events` 可以为空；多条事件保持原有顺序，由规则项消费后形成新状态。

校验失败会抛错。规则项将错误传回 `dispatch` 时，本次提交被拒绝；框架不会替规则过滤错误事件后继续。内置默认规则已调用三个插槽并消费事件；Mod 对 trusted 插槽的改写与摘除均有审计记录。

## 兼容变化与验证范围

旧版接受任意对象的 `start`、`dispatch` 和快照消费代码需要改用本页封装；盘策略需要返回新的管线类型。三个机制插槽也已从不透明数据改为具体输入输出类型。当前契约标识仍为 `battle@1`，不能仅凭版本字符串判断旧调用是否兼容。

已提交用例分别覆盖：

- `test/unit/battle-runtime.test.ts`：种子与行动校验、规则错误和越界返回拒绝、终局限制、重复结算、快照隔离，以及合成规则下的同序列重放。
- `test/unit/battle-mechanisms.test.ts`：非空且无重复的单位输入、顺序排列、目标子集、事件字段与随机状态校验；合成盘策略依次调用三个插槽，核对事件按序消费、随机状态交回与保持，以及外来标识或规则拒绝空目标时整次回滚。
- `test/contract/battle.test.ts`：根插件登记、空快照、生命周期拒绝、默认条目与非法操作回滚；完整规则、AUTO 与序列另有对应契约文件。
- `test/contract/battle-rewards.test.ts`：真实根插件下的奖励条件、解析改写、预检失败、幂等领取、序列中止与真实 Save 往返；`test/ui/battle-reward.test.ts` 核对结算区实际奖励与错误显示、继续及撤下。完整回归 1277 项通过、83 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各有 448 项契约通过、2 项跳过，奖励 5 项均通过。
- `test/unit/battle-growth.test.ts`：关联校验、显式等级选择、共享目标、未使用关联、阵形顺序、异常与序列快照；`test/contract/battle-growth.test.ts` 以真实 Battle／Growth 根插件覆盖公式、撤层、缺服务、缺目标、序列与真实 Save 往返。完整回归 1296 项通过、84 项跳过；两种真实宿主各 455 项共用契约通过、2 项跳过，交界契约 7 项均通过。

这些用例覆盖通用边界与当前内置玩法。公开示例使用合成数值；它们不证明私有数据校对、所有内容或所有平台均已验证。

## 当前未实现范围

- 战斗状态的 Save 归属与跨进程续玩；奖励的领取事实与进度旗标已由 Save 保存。
- 持久活动、匹配、排行、挑战次数与运营规则不属于当前战斗范围。
- 后续战斗玩法扩展。Explore 与 Collection 的会话内地图、道具和购买范围另见独立接口页；Phase 5 的活动日程属于已完成的 [Online](/plugins/online) 范围，不计作 Battle 的已交付玩法。

Battle 不直接依赖 Stage、Audio、Save 或 Shell；演出、界面与奖励进度经各自公开接口实现。

## 相关链接

- [插槽与实现位](/concepts/slots)：机制 hook、single 实现位、vacant 与 fallback。
- [policy 与写边](/concepts/policy-and-writes)：`public` 实现位与 `trusted` 机制插槽的约束。
- [装载管线与 guard](/architecture/loader-guard)：盘策略登记与机制改写的准入流程。
- [Phase 3 玩法与内容](/phases/phase-3)：战斗及后续玩法的阶段边界。
- [Explore 大插件](/plugins/explore)：地图、会话内道具与剧情导航。
- [Growth 大插件](/plugins/growth)：等级、强化、显式旗标与独立养成页。
- [Collection 大插件](/plugins/collection)：图鉴、任务、商店与购买事务。
- [规划中的大插件](/plugins/planned)：Online 的登记状态。

2026-11-10 技能等级交界与依赖验收：完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。原生全套中的两个重启用例按条件跳过，已另行按三个阶段执行；另两项按宿主条件跳过。Android 验证使用模拟器。Phase 3 整体保持实现中。

2026-11-10 伤害管线与公式记录验收：完整回归 1392 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 499 项共用契约通过、4 项按条件跳过，包含全部 9 项伤害实现契约。类型检查、前端及两端原生构建通过；界面表现验证来自系统 Edge，Android 为模拟器。本批未改存档格式，两个实际重启用例继续按条件跳过；此前技能依赖的实际重启证据单独保留。

2026-11-17 Phase 3 总体验收与 Guard 代理重构复跑：完整回归 1411 项通过、101 项按环境跳过；Windows 11 WebView2 157 共用契约 504 项通过、4 项按条件跳过；Battle 本期所有已登记交付与通用出口全部闭合，Phase 3 状态已收敛为「已完成」。Battle 整体仍维持「实现中」以标明跨进程战斗续玩等后续战斗范围尚未交付；活动日程参见已完成 Phase 5 范围的 [Online](/plugins/online)。
