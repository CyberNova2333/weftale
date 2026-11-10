# Growth（养成）

依据设计文稿 §18 Growth、§27 Phase 3、附录 D Q113、Q116、Q117 与 Q118。契约版本 `growth@1`。本插件实现等级、强化、觉醒、装备、技能强化与只读数值出口；经验值、任务奖励与数值兑换不在范围内。与 Battle 的显式关联由对方登记，见下文章节。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `growth:profiles` | registry | `public` | 养成目标 `{ table, level, formula? }`：属性表 ID、当前等级的旗标名、可选的公式实现名 |
| `growth:tables` | registry | `public` | 属性表 `{ levels: { [等级]: { stats, cost? } } }` |
| `growth:items` | registry + 服务 | `public`／`trusted` | 素材 `{ name, description?, count }`，`count` 为数量旗标名；同名服务提供 `list()`、`balance(item)`、`grant(item, count = 1)` |
| `growth:stats` | 服务 | `trusted` | `read(target)`、`enhance(target)` 与 `awaken(target)`，返回 `{ target, tier, level, cap, stats, next?, awaken? }` |
| `growth:save` | 服务 | `closed` | `snapshot(flags)` 与 `restore({ growth?, flags, units })`，只保存和恢复觉醒与技能依赖诊断，不改进度 |
| `growth:resolve-cap` | 机制插槽 | `trusted` | 输入 `{ target, level, table }`，输出 `{ cap }`；缺省取表中最大等级 |
| `growth:resolve-cost` | 机制插槽 | `trusted` | 输入 `{ target, level, nextLevel, table }`，输出 `{ cost }`；缺省取下一级的 `cost` |
| `growth:on-enhance` | 通知 | — | 强化成功后广播 `{ target, previous, level, stats, cost }` |
| `growth:on-awaken` | 通知 | — | 觉醒成功后一次广播 `{ target, previousTier, tier, table, cost }` |
| `growth:formula@1` | 实现位（single） | `public` | 条目 `{ calculate({ target, level, table }) → 属性表 }`；内置 `table`，卸载回落 |
| `core:growth` | 界面（`ui:screen@1`） | — | 独立养成页，参数 `{ target }` |

## 数据

数据包按 `data/growth/<profiles|tables|items>/<ns>/<名>.json` 写入，条目 ID 即 `<ns>:<名>`。

- **属性表**：等级键是不带前导零的正整数，从 1 起连续，最大键是默认上限。属性名为小写本地 ID，值为有限数；框架不预设属性集。第 1 级不写 `cost`；第 2 级起每级必须有非空 `cost`，缺了即拒绝装载，不当作免费强化。每项消耗 `{ item, count }` 的 `count` 为正整数，同一级的素材不重复。
- **旗标**：养成目标的 `level` 与素材的 `count` 都是普通旗标名，须落在装载单元以 `flagNamespaces` 声明的命名空间里，不得用 `core`、`sui`。读取时等级缺省 1、数量缺省 0；已有值不是正整数（等级）或非负整数（数量）即报错。
- 跨条目引用（属性表、素材）在读取与强化时解析，找不到即报错。

## 读取与强化

`read` 依次求当前等级、上限、属性，未到上限时附上下一级与实际消耗。`enhance` 每次都重新求值：核对每项素材余额，并要求等级旗标与各素材的数量旗标互不相同，旗标命名空间都有已装载的所有者；新等级的上限、属性与再下一级的消耗也先算好。全部通过后才逐项经 `state:flags` 写入（先扣素材、后写等级），然后发一次 `growth:on-enhance`。任一检查、公式或机制出错都不写旗标、不发通知。

`state:flags` 没有事务接口，Growth 不另建存储；写入前的校验覆盖了已知的拒绝条件（名称、保留命名空间、所有者），因此逐项写入不会在中途被旗标服务拒绝。

公式由 `growth:formula@1` 的生效实现计算；内置 `table` 只返回当前等级那一行的独立副本，不插值、不用随机数。养成目标写了 `formula` 而生效实现不同，即报错，不静默换用。

等级与素材是长期旗标：撤下数据包只移除条目，不清旗标；Save 在保存剧情进度时按既有归属保存它们。Growth 不主动改写 Battle 的单位或属性；需要交界时由 Battle 的 `battle:growth-links` 显式关联目标，并在开局经 Cordis 只读调用 `growth:stats.read`。具体映射、顺序与失败边界见 [Battle 接口](../battle/README.md#growth-数值交界)。

## 养成页 `core:growth`

经 `ui:navigator.open('core:growth', { target })` 打开；参数只收 `target`，缺失或多带字段即报错。页面只用普通 DOM，显示目标 ID、等级／上限、当前属性、下一级与每项消耗（附持有数）以及持有的素材。「强化」是真实按钮，每次点击只调一次 `enhance`，结果写在 `aria-live` 的状态区，失败以 `role="alert"` 显示原因；到达上限或读取失败时按钮禁用。页面订阅 `state:flags`，同一轮里的多次变化合并成一次重画；撤下时退订并移除页面，迟到的文本解析不写入已撤下的页面。「返回」只退栈。本期不新增剧本指令或主页入口，也不登记控件皮肤名。

## 验证

- `test/unit/growth-data.test.ts`：数据校验，以及用内存旗标与假机制核对读表、一次提交、单次通知和各类失败不写。
- `test/contract/growth.test.ts`：真实装载器与旗标服务下的装载与撤层、强化、整包拒绝、公式替换与回落、Mod 改写机制的审计与异常。
- `test/ui/growth-screen.test.ts`：系统 Edge 下的真实 DOM、键盘强化、余额与上限展示、旗标订阅重画、撤下清理、参数校验与导航返回，以及经真实根插件登记的页面。
- `test/contract/growth.test.ts` 的存档用例：等级与素材经真实 Save（IndexedDB）写入与读回，读档恢复存档时的值；Node 下没有 IndexedDB 时跳过。
- `test/unit/battle-growth.test.ts` 与 `test/contract/battle-growth.test.ts`：显式关联、当前属性与等级交接、共享目标、快照隔离、公式替换、序列及存档后再次开局。

2026-11-07 交界验收：完整回归 1296 项通过、84 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 455 项通过、2 项跳过，含全部 7 项交界契约与真实存档往返；类型检查与两端原生构建通过。本期显式数值交界已完成，Growth 整体仍为实现中。

2026-11-06 验收：完整回归 1252 项通过、81 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 438 项通过、2 项跳过，含 Growth 与真实存档往返；类型检查与两端原生构建通过。等级与强化本期范围已完成。

2026-11-10 觉醒批次：加入每阶独立等级与属性表、满级前置、一次扣款及通知、失败不写、运行中撤层诊断和页面键盘操作。类型检查通过；Node／系统 Edge 完整回归 1306 项通过、85 项跳过。本轮后续的真实宿主结果见文末。

## 装备

`growth:equipments` 同时提供装备条目 registry 和库存／穿戴服务。条目为 `{ name, description?, stats, count }`；目标的 `equipments` 将装备 ID 映射到布尔旗标。`list()` 返回持有数大于零的 `{ item, count }`，`balance(item)` 读数量，`grant(item, count = 1)` 授予并返回总数；`equipped(target)` 返回已穿戴 ID 数组，`equip`／`unequip` 返回操作后的数组。穿戴不扣库存；同一装备的所有目标占用总和不能超过持有数。外部写低库存不自动卸下已有装备。

公式结果逐属性加上穿戴装备的 `stats`；非有限结果在写旗标前拒绝。页面增加装备区，订阅旗标更新。2026-11-10：类型检查通过，完整回归 1314 项通过、86 项跳过，覆盖跨目标份额、卸下释放、加算溢出、真实 Save 与键盘穿戴；本轮后续的真实宿主结果见文末。

## 技能强化

`growth:skill-ups` 同时承载条目与服务。条目 `{ target, skill, level, cap, costs }` 的 `costs` 按当前等级 1..cap−1 登记非空素材消耗；cap 至少为 2，skill 只校验稳定 ID 形状。`read(target, skill)` 返回 `{ target, skill, level, cap, next? }`，next 为 `{ level, cost }`；`list(target)` 返回该目标的全部技能读取结果。`enhance(target, skill)` 在写入前核对余额、所有者及旗标冲突，返回强化后的结果。没有新增通知或机制插槽；页面用旗标订阅刷新。

技能服务同时核验觉醒与技能依赖。技能条目被撤下或等级旗标绑定改变时，相关 `read`／`enhance` 报错，目标的 `list` 也报错；无关技能仍可读取。Battle 通过主动技能内的显式绑定读取等级并选取冷却与效果，见 [主动技能等级交界](../battle/README.md#主动技能等级交界)。

2026-11-10 技能批次：类型检查通过，完整回归 1322 项通过、87 项跳过；包含坏 cap、缺级消耗、上限、余额不足、旗标冲突、真实 Save 往返与键盘操作。真实宿主结果另记。

2026-11-10 三批原生复验：Windows WebView2 158 与 MuMu Android 15／WebView 110 共用契约各 468 项通过、2 项跳过，包含本次新增 13 项；前端调试构建、Windows 原生编译和 Android 调试 APK 构建通过。页面键盘证据来自系统 Edge。该轮未含后续的跨重启保护，补验结果见文末。


## 缺定义与跨重启保护

存档可带 `growth: { schema: 2, awakenings: [{ id, profile, tier, flag }], skillUps: [{ id, target, skill, flag }], unresolvedUnits?, unresolvedSkillUnits? }`。它保存已觉醒旗标与技能等级旗标的解释关系，等级、素材和觉醒事实仍只读既有旗标。Growth 在条目装载时记录关系，缺包另存仍保留依赖；读入另一槽位替换诊断上下文。

例如目标已觉醒，重启时只装入基础包而没有觉醒定义包：读档仍恢复旗标并提示缺包，但目标属性读取、强化、觉醒和关联 Battle 开局明确拒绝，不回落阶 0；其他目标可正常使用。装回相容定义后恢复求值，不扣款、不重复通知。

没有依赖字段的旧档须核对原单元身份与版本。缺包或版本不一致时暂时阻止全部 Growth 数值计算，并把整份待核原始单元清单带入后续存档；核对期间不采信错误版本的临时定义，全部原身份与版本齐全后重建关系。损坏元数据在恢复 VM 和旗标之前拒绝，编解码器丢字段时拒绝保存。

新写入使用 schema 2，读取兼容无字段及 schema 1；旧程序会拒绝 schema 2。技能依赖只记录条目 ID、目标、技能和等级旗标名，实际等级仍在旗标中。保存采用字段机制后的最终值，显式的 1 级也保留关系，未写的默认 1 级不生成进度。相容定义装回后恢复原等级，不扣款、不补发通知。

没有技能依赖的旧档（包括 schema 1）须核对整份原单元身份与版本。未核完时保留 `unresolvedSkillUnits`，不采信临时定义，阻止技能读取、列表、强化和绑定战斗开局；全部原包齐全后建立关系。此清单与觉醒的 `unresolvedUnits` 独立，技能迁移不会单独阻断已经确认的基础属性。技能服务同时遵守目标已有的觉醒缺定义限制。

验证入口为 `test/contract/growth-save.test.ts`、`test/contract/save.test.ts` 、`test/contract/growth-skill-save.test.ts`、`test/contract/growth-restart.test.ts` 和 `test/contract/growth-skill-restart.test.ts`。后两个用例只有显式设置 `VITE_GROWTH_RESTART_PHASE=prepare|missing|recover` 和唯一的 `VITE_GROWTH_RESTART_ID` 才执行，三阶段之间须关闭并重启宿主进程；普通回归跳过，不把内核重建当作实际进程重启。

2026-11-10 保护补验：完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。本期觉醒、装备、技能强化及跨重启保护已完成，Phase 3 整体仍为实现中。

2026-11-10 技能等级交界与依赖验收：完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。原生全套中的两个重启用例按条件跳过，已另行按三个阶段执行；另两项按宿主条件跳过。Android 验证使用模拟器。Phase 3 整体保持实现中。
