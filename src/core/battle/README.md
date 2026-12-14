# Battle 接口

当前契约为 `battle@1`，声明见 [contract.ts](contract.ts)，根插件见 [index.ts](index.ts)，运行载荷与状态机见 [runtime.ts](runtime.ts)，行动顺序、目标与伤害机制的输入输出及校验见 [mechanisms.ts](mechanisms.ts)，奖励领取见 [rewards.ts](rewards.ts)，遭遇与剧本指令见 [command.ts](command.ts)，内置战斗包见 [pack/](pack)。

战斗采用通用扩展层与内置规则包分离的结构（Q96、§11）：框架提供战斗生命周期和扩展口，内置战斗包作为默认条目，机制使用中性名称，示例数值为原创。其他规则与界面可通过 Plugin 接入。

## 框架通用层

- `battle:host` 提供 `start`、`dispatch`、`settle`、`stop` 四步生命周期；`battle:state` 返回只读快照。
- **运行载荷**：`BattleSpec = { seed, data, reward? }`，`BattleAction` 为 `{ kind: 'immediate', action }` 或 `{ kind: 'turn', actions }`，`BattleFrame = { data, random: { algorithm: 'mulberry32', state }, result? }`，`BattleSnapshot` 为 `idle` 或 `active`／`ended`／`settled` 加 `frame`；`BattleResult` 可增加可选 `reward?: RewardGrant`。
- **校验**：`seed` 与随机 `state` 是 0～4294967295 的整数，缺失、越界或小数即拒绝，不静默截断；整回合必须是非空有序数组且逐项为对象；`result` 只能由规则产出。
- **原子提交**：一次 `dispatch` 把状态副本与整组行动交给规则管线，规则用显式 `frame.random.state` 算出新状态与随机状态；返回值任一项不合格（含随机状态越界）时，战斗状态、随机状态、结果与通知都保持调用前状态。
- **终局与结算**：规则给出 `result` 后状态为 `ended` 并拒绝新行动；未终局时 `settle()` 拒绝；首次结算改为 `settled`、缓存结果并只发一次 `battle:on-settle`，再调用返回独立的同值副本；`stop()` 清除本场状态并回到 `idle`。
- **通知**：成功提交后 `battle:on-action` 广播本次提交的行动封装、`battle:on-turn` 广播新的状态快照。
- **整套规则**：`battle:disc-policy@1`（`public`、single）的条目 `{ create(), setup?(data, seed, context?), sequence?(data) }`：`create()` 返回规则管线；`setup` 按遭遇、种子与可选的同指令续接上下文开局；`sequence` 把序列数据解析为逐步计划，不支持时明确报错（Q111）。
- **AI**：`battle:ai@1`（`public`、single、`onUnload: 'fallback'`）的条目 `{ decide(input) }`，从 `options` 里选一个；用了随机数就交回状态。输入按 `side` 区分敌方单次行动与我方 AUTO 整组行动，两者均提供只读期望推演（Q111）。伤害实现位的默认条目与组合边界见下文。
- **机制插槽**（Q94）：`battle:resolve-turn-order` 输入 `{ frame, units }`、输出 `{ order, random? }`，`order` 必须是 `units` 的排列；`battle:resolve-targeting` 输入 `{ frame, action, actor, candidates }`、输出 `{ targets, random? }`，`targets` 是候选的子集、可以为空（是否拒绝由规则项决定）；`battle:resolve-formula` 输入 `{ frame, action, actor, targets }`、输出 `{ events, random? }`，事件 `{ type, target?, amount?, tags? }` 的顺序即语义。三者都是 `trusted`（Q95）：想改写它们的 Mod 须由官方清单内的发布者签名，或经用户在装载裁决界面同意；规则项正常调用不受影响。三者只由盘策略的规则项调用、框架不直接调；插槽只报顺序、目标与事件，不改写 `BattleFrame`；用了随机数就从 `frame.random.state` 起算并交回新状态。规则项用 `readTurnOrder`、`readTargets`、`readEvents` 整份校验输出，任一项不合格即抛错，整次行动按原子提交回滚。
- **遭遇与序列**：`battle:encounters` 与 `battle:sequences` 都是公共 registry，条目 `{ policy?, data }`；`data` 由所选规则校验。序列不是新的根服务，续接只在规则实现与同一指令之间传递。
- **剧本指令**：`battle:encounter { encounter, result }` 与 `battle:sequence { sequence, result }` 共用 `battle` 指令集和导航生命周期（不 import ScriptPlay）。结果 `win`／`lose`／`complete` 写入指定旗标；中途停下、未结算离开或后续开局失败都收掉当前战斗且不写结果。战斗中不能存档，序列也不能跨进程恢复。

### 伤害实现与公式记录

`battle:damage-pipeline@1`（public、single、fallback）默认 `builtin`，条目为同步 `resolve(DamageInput): FormulaOutput`。输入沿用公式输入并增加 `expected`；实现只拿只读副本。每次 host 提交固定生效实现，下一次重新读取；切走再切回也拒绝，无关登记不打断。选择仍仅经框架控制面，获选的外部 Plugin 条目卸载后下一次计算回落。

公式机制按 before → 当前实现或 replace → after 执行；replace 不运行被替代实现。实现返回值先校验，再交给 after 一个可修改的隔离副本，兼容原地后处理；最终输出再按原始目标校验；期望推演中两处都禁止 random。缺方法、异步、不可克隆或坏输出明确失败，不回落掩盖错误。`builtin` 的数学公式保持原规则；同组攻击中失效目标的每击重定向见下文。

`PackState.log` 的 `formula` 记录包含实际来源、调用前输入摘要、最终事件及公式阶段随机前后状态，只在真实成功提交中保留；推演不追加、失败回滚、界面不显示。trusted 写边审计仍在 `guard:report`，不混用两类记录。条目与校验见 [damage.ts](damage.ts)，默认公式见 [defaults.ts](pack/defaults.ts)，消费与记录见 [strike.ts](pack/strike.ts)。

### 每击目标与命中格

内置盘策略在每击调用目标机制前重新取得存活的敌对候选。原目标已被前击击倒时，选核心格最小的存活候选，更新 `current.target` 并清除旧 `targetCell`；目标机制的 before 因此看到已归一的快照，本击从新目标核心格计算覆盖。原目标仍有效时保留显式格，坏格仍拒绝；没有候选时沿既有空目标或结束规则处理。

机制返回的目标仍是候选子集，不能用返回列表的第一项替换几何原点。有效目标的多格覆盖与原逐格结算不变。这项修复同时适用于 `builtin` 与选中的伤害实现，避免目标已切换但仍沿旧格空算或报错。

### binary32-basic 的支持域与数值链

`binary32-basic` 是 `battle:damage-pipeline@1` 的非默认内置条目。根初始化只登记，不代用户选择；框架控制面通过 `select('binary32-basic')` 启用，`select('builtin')` 或 `select(undefined)` 恢复 `builtin`。条目随 Battle 根插件存在，不能单独卸载。没有新增 Shell 选择界面、数据包自动选择、选择持久化或存档协议；不保证跨实现、跨版本的同 seed 轨迹相同。

实现检查 `before` 处理后的输入，域外直接失败，不调用 `builtin` 兜底。`replace` 接管时不执行本实现；实现输出、`after`、最终校验与整次提交回滚仍由既有公式机制管理。

#### 无开战暴击或防守被动的编成

| 输入部分 | 接纳条件 |
| --- | --- |
| 战斗与单位 | 内置 `PackState.format = 1`；我方 1–5 名、敌方 1–9 名（共 2–14 名），ID 非空且全局唯一。每名 cell 为 0–8、cells 恰为 `[cell]`，同侧核心格不冲突、异侧同格合法。每名各五张无方向 `gather` 卡或 `direction` 为 `'row' \| 'column'` 的 `pierce` 卡，`ruleset.deal.hand >= 3`；不要求行动中的剩余手牌仍有三张 |
| 已形成属性 | 攻击、防御、HP、最大 HP 均为非负 int32，HP 不超过最大 HP。`0 <= mp10 <= mpCap10 <= 100000`，gauge 为 `0..ruleset.relayGauge` 的整数；正常 MP、gauge 累积不因此被拒绝 |
| 排除效果 | 所有单位 `element = 'none'`；秘技及化身定义缺省，技能、被动、状态、接力效果为空，卡加成及逐格防御表为空，蓄势与接力加伤为零。全员皆无被动与状态时方允许 `pierce` 卡组或贯通攻击 |
| 当前攻击 | actor 按 ID 唯一解析到单位列表，`current.actor` 与其一致；可为无方向 `gather` 或 `direction` 为 `'row' \| 'column'` 的 `pierce`（`slash`／`backslash` 与其他卡型域外）。`position` 为 `0..2`、`combo` 为 `0..3` 的整数，`chain = -1`、`relayDamage = 0`，额外 `coefficient`、`range` 缺省 |
| 非空目标 | `gather` 恰有一个敌对单位且 `current.target` 与其一致、`hitCells` 与 `rolls.targets` 仅含该核心格。`pierce` 按 `current.target`（在场且 `hp > 0`）所在行或列筛选全部在场敌对单位（0–3 名；同线已倒下单位除外），并须按 `cell` 严格升序传入 `targets`，`hitCells` 逐名仅含 `[u.cell]`，`rolls.targets` 逐名含四项为零的判定且不含 `varianceWord`；`linear` 为空、`cells` 缺省或为空 |
| 空目标与模式 | 空目标仍完整校验编成、actor、当前普通攻击与数值规则，但不要求非空目标专用的 `current.target`、`hitCells` 或 `rolls` 数据；不伪造对手属性，不执行浮动、伤害或整数化计算。`input.expected` 是模式依据；随机描述仍须为合法的 `mulberry32` 与 uint32 状态 |

单位数量、身份、占位与支持域检查包含已倒下和本击不参与的所有成员，数组顺序不影响 actor／target 绑定。HP 为零的保留成员合法，实际行动仍由宿主过滤；贯通命中时按同线在场（`hp > 0`）敌人筛选并按 `cell` 升序排列。正常 MP、gauge 累积，以及零附加伤害、空效果的既有角色转交继续允许；同时多格单位、`slash`／`backslash` 贯通及额外效果仍在本条目支持域外。

规则首先通过既有 `validateRuleset`，并满足以下限制：

- `damage.defDivisor` 有限且在 `0.01..1000`；`baseMin >= 1`，`max >= baseMin`，二者均为可被 binary32 精确表示的非负 int32；`theoreticalMin === baseMin / 2`。
- `variance = [lo, hi]` 有限，`0 <= lo <= 1 <= hi <= 2`，并同时满足 `lo + hi === 2` 与 `lo === 2 - hi`。输入不要求精确可表示为 binary32；`r = f32((hi - lo) / 2)` 中的减法、除法先按 binary64 执行，再舍入一次。
- `cardBase.gather` 四个下标都须有有限的 `0..100` 系数，不能含缺位；无效果编成含 `pierce` 卡或使用 `pierce` 时，`cardBase.pierce` 四项亦须有限且在 `0..100`，`piercePosition` 三项均须有限且在 `1..100`。`element.none` 与 `modifiers.damage.card` 只能缺省或为 1。`status.cap` 包含 0，`cardWeak`、`elementWeak`、`general` 区间包含 1。

`f32` 表示 `Math.fround`。纯数值层依次将攻防转换为 binary32，将 `1 / defDivisor` 的 binary64 结果舍入为防御乘数，分别舍入防御乘积和攻防差，再应用 `baseMin` 下限。随机 uint32 先转换为 binary32，再乘 `2^-32` 并舍入；最高端的字允许变成 1，不回绕为零。浮动因子按 `f32(f32(1 + r) - f32(unit * f32(2 * r)))` 计算，先算 `varied = f32(base * factor)` 与 `cardOrdinary = f32(varied * f32(cardBase[kind][combo]))`；对 `pierce`，若 `f32(piercePosition[position]) > 1`，再经一次单精度舍入得到 `ordinary = f32(cardOrdinary * f32(piercePosition[position]))`，不预先合并 `cardBase` 与位置倍率。

结果超过 `max` 时先截断；否则，仅在严格低于 `baseMin / 2` 时另取一次样本，以 `f32((baseMin / 2) * factor2)` 替换。低值分支不循环，不再乘卡系数或位置倍率，也不追加上限截断。整数化子链只接收有限、非负且已是精确 binary32 的值，转为最近整数，半值远离零；整数结果须落在非负 int32 内，所有结果中的零统一为正零。事件按 `targets` 顺序逐个记录请求伤害，实际扣血及伤害统计由战斗引擎按实际移除 HP 计算。

无开战暴击或防守时，真实非空调用共用一条 `mulberry32` 随机流按目标核心格升序逐一取样：每个目标消耗一个（常规／封顶）或两个（低值重抽）样本，上一目标的补抽会推进后续目标的取样起点；`r` 为零也按所走分支消耗。计数只包括公式阶段，不包括发牌或其他既有阶段。`expected: true` 逐目标使用固定字 `0x80000000` 走同一舍入链，必要时第二个样本仍用该字；这是中点估计，不是严格数学期望。推演与合法空目标完全省略 `random`，不推进真实随机状态；合法空目标还返回空事件列表。

实现入口为 [binary32-basic.ts](pack/binary32-basic.ts)，逐步标量与轨迹为 [binary32-scalar.ts](pack/binary32-scalar.ts)，整数化及 HP 子链为 [damage-stages.ts](pack/damage-stages.ts)。验证入口包括原有 `battle-binary32-basic`、`battle-binary32-vectors` 与 `battle-damage-stages` 的 unit／contract 用例；`test/contract/battle-binary32-roster.test.ts` 与 `test/contract/battle-binary32-pierce.test.ts` 检查完整编成与横纵贯通多目标契约，`battle-binary32-roster-host.test.ts` 与 `battle-binary32-pierce-host.test.ts` 检查真实宿主中的多单位混编手动／AUTO、回合内击倒重选、重播与回滚，`battle-targeting-current.test.ts` 检查每击目标、显式格和机制子集。各入口覆盖的范围不能替代实际运行结果或扩展为完整战斗兼容结论。

#### 单目标暴击与一次性防守的编成范围

双方合计二至十四名单位（我方 1–5 名、敌方 1–9 名）时可按任意合法比例分队。倒下的成员也计入人数。换边出手时，从上一击用完的位置接着取随机数。守方只有一名时，多次命中该单位会依次使用它当时的防守余量。每击只命中一名敌对单位的核心格。旁观单位换位、调整名单顺序或用完防守次数时，该击的伤害和下一击取数位置都相同。改打其中一名时才会查询它的防守。每击结束时，已倒下单位按通用规则清空状态。每名单位可以在开战被动里给自己添加一条暴击强化 `crit` 和一条暴击防守 `crit-guard`。防守的初始次数为 1。概率可以省略（满概率），或填写能精确回写为整数千分位的正数。沿用上面的单格、中性属性与普通聚能输入条件。本击聚能系数可以取 0 到 1，暴击倍率为 2。

1. 规则包先为本击取一个浮动原始字，放入当前攻击的 `rolls.varianceWord`。有暴击条目才取攻击样本，暴击成立且目标仍有可用防守时才取防守样本。千分样本严格小于门槛才通过，满概率候选也执行取样。
2. 防守成功会取消这次暴击并扣一次，失败则保留这名目标的次数。轮流攻击甲、乙、甲时，第三击沿用甲自己的余量。公式先用已取的浮动字和本击聚能系数算出普通伤害，未被挡住的暴击再翻倍。单精度结果严格高于 `max` 时，取 `max` 作为本击的请求伤害，不再取随机字。等于上限时直接结算。结果严格低于 `baseMin / 2` 时，取下一字，把整击伤害替换为阈值乘新的浮动因子。结果恰好等于阈值时直接取整。公式日志的随机游标从暴击和防守已判定的位置开始，补抽会将游标推进一位。
3. 敌方 AI 和 AUTO 在各自候选副本中使用浮动中点。若攻击暴击概率为 `a`，防守概率为 `g`，防守尚存概率为 `w`，本击成功防守概率为 `w × a × g`。只从当前目标的 `w` 扣去这部分，换回该目标时接续使用。推演对普通与暴击分别执行上限、低伤判断和必要的中点补抽。两种结果各自整数化后，按有效暴击概率加权。
4. 可选公式直接结算时，`before` 可以调整域内攻防。改写随机游标、已取字、最终判定、目标或模式会取消整次行动。安装 `replace` 后，规则包执行常规暴击与防守预判，钩子可以向替换公式传入自己的数据副本。两种路径都校验最终事件的目标。提前确定取样路径的这一击中，替换项发生变更会取消整次行动。

逐击边界与宿主验收分别见[取样契约](../../../test/contract/battle-binary32-critical.test.ts)和[宿主契约](../../../test/contract/battle-binary32-critical-host.test.ts)。

### 奖励与结算进度

- **数据表**：公共 registry `battle:rewards` 的条目为 `{ when?: { outcomes }, claimed, items? }`。`outcomes` 是非空不重复的 `win`／`lose`／`complete` 列表，缺省仅 `win`；`claimed` 为缺省 false 的领取布尔旗标，基础 `items` 是可选的 `[{ flag, count }]`。
- **解析机制**：`battle:resolve-reward`（trusted）输入 `{ reward, result, items }`，输出 `{ items }`，默认原样返回基础列表。机制可按结果与统计生成实际奖励；非法输出、异常、缺所有者或数量越界均不写旗标。
- **幂等领取**：同名 `battle:rewards` trusted 服务的 `claim(reward, result)` 返回 `{ reward, granted, claimed, items }`。首次领取预检全部数量、旗标与所有者，再逐项提交进度，最后写领取旗标；已领取返回 `granted: false`，不重复写入。没有通用旗标事务，预检不代替运行中写失败时的原子性。
- **规格与结算**：`BattleSpec` 与内置遭遇的 `data` 均可写可选 `reward`，后者由 `encounterSpec` 交给通用层；结果可增加 `reward?: RewardGrant`，旧战斗保持原形状。奖励异常不抹掉胜负，首次结算通知照常发送。
- **序列与页面**：每一步独立结算与领取；后续中止不回滚已提交奖励。原 `core:battle` 结算区显示实际奖励或已领取状态，错误不遮挡胜负与继续按钮。进度经显式旗标沿用 Save 归属，不新增独立奖励页或跨进程战斗事务。

### Growth 数值交界

公共 registry `battle:growth-links` 用 `{ unit, target, stats, level? }` 显式关联我方单位与养成目标。`stats` 至少映射一个 `hp`／`atk`／`def`，值为 Growth 的小写属性名；`level: true` 才交接当前等级，省略时保留单位原等级。每个实际使用的单位最多一个关联，不同单位可显式共享目标；未使用的关联不阻塞其他战斗。

Battle 只经 Cordis 调用 `growth:stats.read`，不 import Growth 模块。开局前解析关联，缺服务、目标或属性、读取异常与数值不合格均拒绝；完整单位副本经既有 `validateUnit` 校验，不自动取整或添加倍率。HP 同时决定当前值与上限，攻防在阵形前替换；等级不改变秘技等级、技能、卡牌或被动能力。当前场保留数值快照，强化与读档只在下次开局生效，不写旗标或静态单位条目。序列每步先读取当时养成结果，再按原规则继承当前 HP／MP；不新增 Save 字段或页面。

Battle 不直接依赖 Stage、Audio、Save 或 Shell 的模块；战斗界面、奖励进度与养成读取均经 Cordis 服务取用。

### 主动技能等级交界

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

## 内置战斗包（pack/）

内置战斗包提供以下机制：行动卡（聚能 `gather`／贯穿 `pierce`／蓄势 `build`）、秘技（`finisher`）、化身技（`avatar`）、独奏（`solo`）、三连、接力（`relay`）。数值全部在数据包的规则表里，代码只认表里的数。

| 文件 | 内容 |
| --- | --- |
| [data.ts](pack/data.ts) | registry `battle:units`、`battle:rulesets`、`battle:formations` 的条目与遭遇 `data` 的形状与逐项校验 |
| [growth.ts](pack/growth.ts) | registry `battle:growth-links` 的关联校验；经 Cordis 服务读取养成结果，生成经完整单位校验的开局副本 |
| [effects.ts](pack/effects.ts) | 附带效果的词表与校验：增益 19 种、减益 16 种、异常 14 种、强化状态 41 种（附加异常与某异常无效按异常种类展开）与叠加规则、辅助效果 7 种，效果对象、`when` 先后，以及 AI 估值分组 |
| [redraw.ts](pack/redraw.ts) | 我方主动技能重抽：全部随机、指定卡型或仅施法者；忽略普通发牌优先级，排除倒下及被控制单位，候选不足时复制补足 |
| [status.ts](pack/status.ts) | 状态读数（纯函数）：同种叠加与上下限、濒死、属性弱体、不利属性伤害上升、虚弱加伤、雾系 miss 概率、毒系掉血、按施加方计数的剩余回合；强化状态此刻能否触发（被控制时只认接力与被动来源）、线性叠加合计与三种判定概率 |
| [kit.ts](pack/kit.ts) | 结算用的小工具：随机数与判定（推演里返回概率）、独立判定、一次性状态的消耗次序、快照、MP 的加法与倍率、掉血 |
| [defaults.ts](pack/defaults.ts) | 三个机制插槽的默认实现：行动顺序、目标、伤害（含暴击、无视防御、全属性有利、无视伤害削减、伤害上升与削减；这几项由引擎事先判定好放在 `current.rolls`） |
| [apply.ts](pack/apply.ts) | 附带效果的施加：增益、减益（减益反射、减益无效）、异常（异常耐性、某异常无效、状态异常无效）、强化状态（屏障只接受更高的）、辅助效果（回复、复活、解除、延长、对自己伤害）、攻击时附加异常 |
| [strike.ts](pack/strike.ts) | 一击的结算（行动阶段 14 步）：挑衅、目标、回避无效与 miss、回避、保护、伤害与屏障、附加异常、生存与忍耐、各类 MP、反击、追击；推演里改变「打谁」的随机项分头推演再按概率合成 |
| [skills.ts](pack/skills.ts) | 主动技能与被动能力：选卡前的即时技能（冷却、技能封印、被控制时不能用、目标展开）、七类事件点触发被动、回合结算递减冷却及逐条独立判定的冷却加速 |
| [state.ts](pack/state.ts) | 战斗状态（`BattleFrame.data`）：开局时复制单位与规则表，此后数据包装卸不影响这场战斗 |
| [engine.ts](pack/engine.ts) | 回合流程：发卡（优先级，被控制的不发）、整组校验与出卡（三连与独奏、接力槽、秘技与化身技的连位加成、蓄势三连加层）、控制与空过、敌方回合（合法行动含冷却为 0 的主动技能）、回合结算（计数 → 到期 → 回合被动与冷却 → 冷却加速 → 自动回复 → 毒系，默认一起结算、可切双方分开结算）与胜负 |
| [policy.ts](pack/policy.ts) | 规则管线：`pack:check`（validate）→ `pack:player`、`pack:enemy`、`pack:round-end`（resolve）→ `pack:victory`（settle）；开局 `setupBattle` |
| [ai.ts](pack/ai.ts) | `battle:ai@1` 的默认条目：搜索式「敌方最优解」，对每个合法行动按期望值推演一次（带概率的异常按成功率折算）、按规则表里的权重打分取最高（含施加状态的价值），同分取首个、不用随机数 |
| [screen.ts](pack/screen.ts) | 战斗界面 `core:battle`：战场用舞台的独立场景（`stage:scenes`，Q97）摆背景与双方 3×3 站位的立绘，名牌、血条、伤害数字、手牌与按钮是叠在上面的 DOM（`battle.*` 皮肤名，样式在外壳的 battle.css）；名牌上的状态图标与剩余回合角标、状态明细；屏障叠在血条上；单位栏主动技能（显示名）与单体目标选择、被动触发的提示（Q101–Q105）；结算后「继续」退栈；Esc／返回键开关战斗菜单 |

纵切片 S1 已完成：规则、搜索式 AI、战斗界面与独立舞台场景、剧本入口，内置示例（`framework.sample` 第 3 章与内置资源包 `framework.battle` 的原创图形）可从剧情打到结算并按结果分支，Mod 换公式验收通过。

纵切片 S2 已完成（Q99）：秘技、化身技与接力的附带效果，增减益进伤害与 MP 公式，异常状态的判定、控制、封印、雾系 miss 与毒系结算，按施加方计数到期，双方分开结算的开关，AI 的期望折算；状态图标由 [gen-battle-status-icons.mjs](../../../tools/gen-battle-status-icons.mjs) 用代码画成不带字的 PNG，放在内置资源包 `framework.battle` 的 `battle/status/`，资源包可同名替换。

纵切片 S3 已完成（Q100）：强化状态（伤害上升与削减、暴击、无视防御、回避、反击、追击、保护、挑衅、忍耐、屏障、全属性有利、蓄势类、MP 类、自动回复、附加异常与各种无效、减益无效与反射）与辅助效果（回复、复活、解除、延长、对自己伤害），行动阶段 14 步与伤害结算 13 步依次执行；强化状态黄底、生存绿底的不带字图标同样由上述工具生成。

纵切片 S4 当前已裁定范围已完成：单位内联主动技能与被动能力（可选显示名）、开场 MP（遭遇可覆写）、阵形只作用于我方、开战与行动事件被动（事件对象取对端）、选卡前即时技能（被控制或技能封印时不能用）、单体目标选择、范围目标按阵营展开、按持有方回合结算递减冷却、我方主动技能重抽，以及技能冷却加速。主动技能不消耗行动卡组，也不提前触发回合结算。内置示例采用原创数值，澜提供「聚能重抽」，晨的「整备」在开战时赋予自身短期冷却加速。

### 重抽效果

在主动技能的 `effects` 中声明，例如：

```json
{ "effect": "support", "kind": "redraw", "mode": "kind", "card": "gather", "to": "self" }
```

- `mode: "random"` 从所有可行动我方单位的卡组抽取；`mode: "self"` 只取施法者的卡；这两种写法不接受 `card`。
- `mode: "kind"` 必须提供 `card`（`gather`／`pierce`／`build`），只抽该卡型。三种筛选都不受普通发牌的单位数、上回合优先级或队长加权影响。
- 手牌张数取规则表 `deal.hand`；候选不足时复制完整候选池补足，再无放回抽取。重复候选形成独立手牌槽，可以分别选取。
- 效果依列表顺序执行；某次重抽没有候选时，整个技能提交失败，之前的效果、手牌、随机状态和冷却一并回滚。成功后清空已选卡；失败保留原选择并显示原因。
- 当前敌方没有手牌，含重抽的技能不会进入敌方 AI 的候选，直接调用也拒绝。秘技、化身技、接力和被动能力不接受重抽效果。

纵切片 S5 首批（Q109）已接入多格单位与两种结算场景的修正；Windows WebView2 157 与 MuMu Android 15／WebView 110 的真实宿主共用契约各 411 项通过、2 项按条件跳过，均包含 S5。

S5 完整范围（Q111）已分批完成：C2 修正与冷却例外、场景属性与评价统计、AUTO、C4／C6 会话内序列。最终完整回归 1204 项通过、80 项按环境跳过；两种真实宿主各 424 项通过、2 项按条件跳过，场景、AUTO 与序列契约均在其中。S5 完成不代表 Phase 3 整体完成，奖励、持久续玩、Explore、Growth 与 Collection 不在该完成范围内。

### 多格单位与场景修正

- 敌方遭遇条目以 `cell` 表示核心格，可增加 `cells` 列出全部占位；必须包含核心格、不得重复或与其他同侧单位重叠。双方使用各自镜像棋盘。省略时仍是单格，本期我方不声明多格。
- `cellDef` 为占位格提供绝对防御，未写格子使用单位基础防御。HP、MP、状态与死亡仍属整个单位。
- 普通卡、秘技与化身技可增加 `targetCell`；界面重复点选多格敌方单位逐格切换。目标插槽仍返回去重单位 ID，`CurrentAttack.hitCells` 另记每个单位本次覆盖的格号。
- 范围与占位求交，命中格按升序处理；逐格防御与随机判定产生有序 `damage` 事件，并用 `cell:<格号>` 标签标识。miss、回避、附加异常、保护、反击及被动通知不因格数重复。
- 普通受击、弱点受击与另得受击 MP 按格计入；贯穿额外 MP 按受伤格数计。普通逐格受击 MP 的来源行为尚未实测，本框架按 Q109 的 A1a 选择采用，不能把该来源限制写成已实测。
- 规则表可选 `modifiers.damage`（`card`／`finisher`／`built`／`extra`）与 `modifiers.mp`（`attack`／`hit`），缺省均为 1。`built` 在既有蓄势倍率上限之后另乘；`extra` 只用于反击／追击（Q111）；MP 修正在既有单位类型与获得量之前乘入，取整顺序不变。
- 首批覆盖 `together` 与 `split` 两种结算场景，由遭遇选择的规则表提供修正，不新增场景插件。公开示例与测试使用合成数值。

### 场景属性、统计与限回合结果（Q111）

- 单位可声明 `elementalBoost`；规则表 `element` 可增加 `neutral`、`none` 与 `boostedAdvantage`。分别表示非克制、攻击方无属性和属性强化克制的完整系数；省略时保持旧公式。全属性有利仍按克制处理。
- 遭遇可写 `onTurnLimit: 'lose' | 'complete'`，缺省 `lose`；配合既有 `turnLimit` 使用。`complete` 是正常完成的评价结果，界面不把它显示为败北，剧本旗标也可接收该值。
- 结果携带 `stats: { damage, relays, skills, finishers, avatars, teamSize }`。`damage` 只累计直接攻击实际减少的敌方 HP，不含屏障吸收、过量、毒、自伤或推演；其余是真实行动次数与开场人数。统计本身不是奖励，Battle 不计算评级；发放由前述显式奖励表与领取机制处理。

### C5 AUTO（Q111）

遭遇声明 `allyControl: 'auto'` 后，界面只提交 `{ auto: true }` 标记，由规则管线经 `battle:ai@1` 从合法整组候选中选择。AUTO 不自动使用选卡前即时技能，不允许调用方借自动模式直接填入一组卡；AI 的随机状态经校验后并入当前战斗。手工选卡禁用，明细与设置仍可打开，失败不自动重试，撤下后不再提交旧战斗。回合上限沿用 `turnLimit` 与 `onTurnLimit`。

### C4／C6 会话内连续遭遇（Q111）

- `battle:sequences` 条目引用既有遭遇；每步可用 `allies` 明确替换我方编成，用 `stage` 标出阶段。计划须声明 `carry: 'none' | 'unit' | 'pool'` 与 `participation: 'none' | 'downed' | 'used'`。
- `used` 在同一阶段禁止重复出场，进入新阶段重置；`downed` 禁止上一步结束仍倒下的单位继续出场。序列内同一场的重复我方单位引用一律拒绝，不按数组位置配对。
- `unit` 按稳定引用继承 HP／MP，新单位按普通开局；其他状态不随之继承。`pool` 汇总我方 MP 后向下取整均分并受各自上限约束，余数与无法分配部分舍弃；蓄势按引用继承，HP 不继承。
- 续接数据由上一场结果产生并复制，不能由第一场调用方伪造。每场均完整执行开局、原子提交、结算与停止；中止不写序列最终结果旗标，不保存续接，也不撤回此前已提交的奖励。

### C2 开场冷却例外（Q111）

主动技能可增加 `opening: 'ready' | 'ruleset'`，缺省 `ready`，保持首回合可用。规则表可增加 `cooldown: { initial: 'ready' | 'half' }`；只有显式选择 `ruleset` 的技能服从它。`half` 把开场冷却设为 `floor(cooldown / 2)`。双方分开结算时，敌方此类技能先为 `pending`，在第一次敌方回合结算时初始化且不当次递减或被冷却加速；使用后及后续递减仍按原规则。普通规则与旧技能不写新增字段，行为不变。

### 冷却加速

```json
{ "effect": "enhance", "kind": "cooldown-haste", "chance": 0.5, "turns": 3, "to": "self" }
```

每次持有者所属一方结算时，在正常冷却递减之后，对每条仍有效的加速状态独立判定。每成功一条，使该单位所有已初始化的主动技能剩余冷却额外减 1，最低为 0；不接受另设 `value`。上例表示 50% 概率，省略 `chance` 表示必定。

主动技能、秘技／化身技、接力与被动能力均可施加，目标和到期遵守现有强化状态规则。被控制时只触发被动及接力来源；技能封印不停止冷却结算。除上述 C2 显式例外外，首回合仍初始化为可用。状态图标为黄色底、无文字；界面显示中文说明和加速提示。推演不消费随机数，先计算独立成功次数的分布，再对零下限求期望。

## 验证

[奖励共用契约](../../../test/contract/battle-rewards.test.ts)通过真实根插件覆盖奖励条件与解析改写、首次和重复领取、单次结算通知、预检失败不写、撤层保留进度、序列后续中止与真实 Save 往返。[结算页用例](../../../test/ui/battle-reward.test.ts)核对实际奖励、错误展示、继续与撤下。完整回归 1277 项通过、83 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 的共用契约各 448 项通过、2 项按条件跳过，含全部 5 项奖励契约。类型检查与两端原生构建已通过。本期奖励范围已完成，Battle 整体与 Phase 3 仍为实现中。

[数值交界单元用例](../../../test/unit/battle-growth.test.ts)与[真实根插件契约](../../../test/contract/battle-growth.test.ts)覆盖显式关联、共享目标、可选等级、公式、缺服务与缺引用、阵形顺序、撤层、序列及 Save 后再次开局。2026-11-07 完整回归 1296 项通过、84 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 455 项共用契约通过、2 项跳过，含全部 7 项交界契约。类型检查与两端原生构建通过；本期交界范围已完成，Battle 整体仍为实现中。

[运行载荷与状态机用例](../../../test/unit/battle-runtime.test.ts)用合成盘策略覆盖：显式种子与随机状态校验、即时／整回合分派、非法整组与越界返回的原子回滚、终局限制、重复结算单次通知、快照隔离与同序列可重放。

[机制插槽用例](../../../test/unit/battle-mechanisms.test.ts)覆盖三个插槽的输出校验（排列、候选子集、事件字段与外来目标、随机状态形状），并用合成盘策略的规则项依次调用三个插槽：事件按顺序叠加、交回随机状态即推进一次而不交回不变、顺序含外来标识与空目标被规则拒绝时整次回滚。

[内置战斗包用例](../../../test/unit/battle-pack.test.ts)用原创数值的规则表与合成单位覆盖：数据校验、开局与发卡优先级、MP 逐步取整、三连与独奏、伤害分级公式、贯穿方向、蓄势层数、接力、秘技与化身技、整组校验、搜索式 AI 的取舍与确定性，以及经框架整次提交、打到分出胜负、非法整组回滚与同序列重放。

[增减益与异常用例](../../../test/unit/battle-status.test.ts)覆盖：效果与规则表的校验、各项增减益进伤害与 MP 公式（含上下限与濒死）、`when` 先后与接力效果、异常成功率与耐性、控制与秘技封印、全员被控时空过、雾系 miss 后照样结算受击 MP、到期与毒系上限、双方分开结算、推演折算与 AI 打分；[图标用例](../../../test/unit/battle-status-icons.test.ts)核对每种状态各有一张图标、名字与词表一致。

[强化状态与辅助效果用例](../../../test/unit/battle-enhance.test.ts)覆盖：写法校验、伤害公式里的上升与削减、暴击、无视防御、全属性有利、无视伤害削减与反击系数；屏障、生存与忍耐、暴击无效；回避、挑衅、保护、反击、追击；附加异常与各种无效、减益无效与反射；辅助效果与自动回复、MP 类与蓄势类；被控制时只认接力来源；推演里挑衅、保护、反击的分头合成。

[技能用例](../../../test/unit/battle-s4.test.ts)覆盖：技能、被动与开场 MP 的校验与开局（遭遇覆写、受上限约束）、主动技能首回合可用且不推进回合、冷却递减与冷却中拒绝、被动的事件对象、被控制或技能封印时不能用（含敌方合法行动）、显示名与被动触发记录。

[重抽契约用例](../../../test/contract/battle-redraw.test.ts)在 Node 与网页端通过真实 Battle 根插件覆盖：三种筛选、规则表手牌张数、忽略普通发牌限制、倒下及被控制单位排除、单候选复制、重复卡出击、同种子重放，以及后续效果失败时整个提交和通知均不改变。[重抽边界用例](../../../test/unit/battle-redraw.test.ts)覆盖非法数据、效果来源与敌方禁用；界面用例覆盖成功清空旧选择、失败保留选择及提示。

[冷却加速用例](../../../test/unit/battle-cooldown.test.ts)覆盖独立判定、受控来源限制、到期、两种回合结算、零下限的期望值与 AI 状态估值；[两端契约](../../../test/contract/battle-cooldown.test.ts)通过真实 Battle 服务验证施加、结算、冷却归零后再次使用与概率重放。界面回归同时检查图标、中文说明、触发提示和技能按钮。

[S5 单元用例](../../../test/unit/battle-s5.test.ts)覆盖占位校验、范围求交、逐格防御与事件、核心格状态、共享 HP、屏障、保护、死亡通知、逐格 MP、修正乘入位置与两种结算场景。[S5 两端契约](../../../test/contract/battle-s5.test.ts)经真实 Battle 根插件提交多格目标，并在 Node 与网页端分别验证一起／分开结算及同序列重放。

[场景属性与统计](../../../test/unit/battle-scene.test.ts)、[AUTO](../../../test/unit/battle-auto.test.ts)与[连续遭遇](../../../test/unit/battle-sequence.test.ts)分别覆盖 Q111 的公式／结果、候选／随机交接和续接／阶段限制；对应的[场景契约](../../../test/contract/battle-scene.test.ts)、[AUTO 契约](../../../test/contract/battle-auto.test.ts)与[序列契约](../../../test/contract/battle-sequence.test.ts)均通过真实根插件执行。

[剧本指令用例](../../../test/unit/battle-command.test.ts)覆盖开局、打开战斗界面、结算退栈后写旗标、剧本中途停下、未结算就离开与遭遇规则不符。

[战斗界面用例](../../../test/ui/battle-screen.test.ts)用真实状态机驱动：独立场景上台、出卡与撤回、改目标、多格目标格切换与提交、打到分出胜负后结算一次且回合数与画面一致、「继续」退栈、Esc 菜单与设置导航、接力按钮、主动技能按钮与单体目标选择、撤下即关场景、名牌上的状态图标与角标、状态明细、全员被控时「跳过」、撤下时收回图标，以及 `battle.*` 皮肤名覆盖。

[Mod 验收用例](../../../test/contract/battle-mod.test.ts)：合成 Mod 以 replace 换掉 `battle:resolve-formula`，裁决请求逐条列出 trusted 目标，`guard:report` 记生效与摘除（Q98），装上与卸下各自可重放，交回不合格事件整次回滚。

[根插件用例](../../../test/contract/battle.test.ts)覆盖插槽与 registry 登记、默认条目、空快照、显式种子与数据形状，以及非法整组与即时操作的原子回滚。

2026-11-10 技能等级交界与依赖验收：完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。原生全套中的两个重启用例按条件跳过，已另行按三个阶段执行；另两项按宿主条件跳过。Android 验证使用模拟器。Phase 3 整体保持实现中。

2026-11-10 伤害管线与公式记录验收：完整回归 1392 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 499 项共用契约通过、4 项按条件跳过，包含全部 9 项伤害实现契约。类型检查、前端及两端原生构建通过；界面表现验证来自系统 Edge，Android 为模拟器。本批未改存档格式，两个实际重启用例继续按条件跳过；此前技能依赖的实际重启证据单独保留。Phase 3 整体仍为实现中。
