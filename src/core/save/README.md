# Save（进度与存档）

依据设计文稿 §18 Save、§20、Q37／Q47 与 TBD 22。契约为 `save@1`，见 [contract.ts](contract.ts)。

## 接口

| 服务 | policy | 方法 |
| --- | --- | --- |
| `save:slots` | `trusted` | `list()` 返回槽位摘要；`save(slot)` 保存当前 VM；`load(slot)` 恢复 VM 并返回 `{ slot, missingUnits }`；`remove(slot)` 显式删除指定槽位 |
| `save:codec` | `trusted` | `encode(data)` 返回 JSON 文本；`decode(text)` 校验并返回存档对象 |
| `save:orphans` | `closed` | `list()` 异步返回归属记录副本，附当前 `orphan` 状态；不开放登记或清理方法 |
| `progress:stats` | `trusted` | `isRead(key)` 同步查询已读集合；`markRead(key)` 记录已读键并异步合批写入 |

槽位编号是非空字符串。槽位摘要含 `slot`、`savedAt`、`position`、`units`；`savedAt` 为 UTC 毫秒。
存档对象含 `format: 1`、槽位编号、保存时间、播放位置、旗标、随机数状态、已走过的分支、单元稳定 ID 与版本。
缺少单元时仍恢复全部旗标与状态，返回缺失单元提示；继续播放时仍须有相应剧本与指令实现。

觉醒与技能依赖通过可选 `growth` 字段保存。新写 schema 2，读取兼容无字段和 schema 1；旧程序明确拒绝新格式。Save 在字段机制处理后经 `growth:save.snapshot(flags)` 获取记录；读取时先验证整份数据，再恢复依赖上下文和 VM。含依赖记录但服务不可用时拒绝存取，编解码丢弃记录也拒绝保存。缺定义时按目标阻止 Growth 数值计算；没有依赖记录且缺包或版本不一致的旧档暂时阻止全部 Growth 数值计算。schema 2 分别保存技能与觉醒依赖及待核原包清单；缺技能定义拒绝相关技能操作和绑定开局，不删除进度。详见 [Growth 缺定义保护](../growth/README.md#缺定义与跨重启保护)。

`save:resolve-field` 为 `trusted` 机制插槽，在保存时接收 `{ name, value }` 并返回旗标值。
它不能更改框架确定的归属或用户进度的 `closed` 属性；不合法的返回值拒绝保存。
`save:on-save` 在保存成功后广播槽位摘要，`save:on-load` 广播读档结果，`save:on-orphan-detected` 在卸载后广播受影响的归属记录。
`save:on-gc-completed` 仅声明，GC 随后续阶段实现。

## 实现位

| 实现位 | policy | 默认条目 |
| --- | --- | --- |
| `save:backend@1` | `trusted` | `indexeddb`，两端都使用外壳源 IndexedDB；`list/read/write/remove` 均异步 |
| `save:codec-impl@1` | `trusted` | `json`，校验字段与格式版本；保存时要求编解码往返不改变状态 |
| `save:orphan-store@1` | `closed` | `indexeddb`，只读 `list()`；归属登记由框架内部执行 |

三个实现位均为 `single`，选中实现卸载后回落默认。默认后端将槽位和归属写入同一事务，
事务失败不广播保存成功。直接调用内置后端 `write` 也执行归属登记。
外部后端不能与本地归属库共享事务，因此先登记不可清理的记录再调用写入；写入失败时保留保守记录并报告失败，
不把外部后端的失败视为已成功保存。不同后端的归属数据块互相区分。

## 旗标归属

包通过可选 `flagNamespaces` 声明持有的旗标命名空间；同一命名空间只允许一个已装载单元声明，`core`／`sui` 保留。
声明来自已核验清单，经 Kernel 只读查询和装卸通知提供。新旗标写入须有已装载所有者，进度按 `closed` 登记；
所有者的可清理性声明不一致时告警。缺失单元的旧存档旗标保持原值，可再次保存；无所有者时不能写入新的值。

归属记录包含 `schema: 1`、稳定 ID、版本、数据块编号、UTF-8 字节数、首次写入时间、最后认领时间和可清理性。
数据块按后端、槽位、命名空间区分；同一稳定身份更新版本不另建数据块，首次写入时间保留。
卸载只改变孤儿状态；装载不刷新认领时间，实际读档或写入才刷新。归属无法读取或损坏时拒绝相关操作，保留数据。
没有 GC、云同步或自动删除。内置外壳提供 20 个手动槽、覆盖二次确认与缺失单元提示；自动／快速槽置灰。
读档等待旧 VM 停止后再恢复，外壳随后经 `script:flow.resume()` 续播。
播放位置可带 `chapter`；旧存档缺省时只继续当前图，未知的已记录章节明确提示，不能猜测章节归属。

舞台快照（附录 D Q56／Q61，doc-v1.54.0）：Stage 在场时，存档带可选字段 `stage`（`stage:compose.snapshot()`，形状不对即视为存档损坏）。
读档在恢复 VM 之后依快照还原舞台：先撤下在场的立绘，再依次调用 `stage:bg.set`、`stage:cast.apply`、`stage:camera.apply`，`ms` 一律 0。
没有 Stage 或旧存档不带 `stage` 时不还原舞台；舞台还原失败只在控制台告警，不影响读档本身。整屏黑幕不在快照里，读档不改变它。

已读集合（附录 D Q55 F2、Q56、Q65）：`progress:stats` 提供 `isRead(key)` 与 `markRead(key)`，键为 `<剧本图 ID>#<节点 ID>#<指令位置>`。
集合存在同一个 IndexedDB 库（`adv-save`，库版本 2 起）的 `progress` 表，清除存档不清它；启动时整份载入内存供同步查询，记下的键合批写盘，载入或写盘失败只告警。没有 IndexedDB 的环境只记在内存里。

品牌升级前的数据库保留原处，不自动读取、迁移或删除；当前版本使用独立的存储命名空间（设计文稿 §11）。

## 验证

`test/contract/save.test.ts` 覆盖状态恢复、缺失单元、版本升级、失败写入、坏数据与显式删除。
`test/contract/save-indexeddb.test.ts` 在具有 IndexedDB 的宿主中检查真实事务、重开存储和 Kernel 接线；Node 跳过该文件。
`test/contract/flag-namespaces.test.ts` 检查归属声明、保留区、并发装载与失去所有者后的写入拒绝。

2026-10-17：当前仓库 `pnpm run test` 为 107 个测试文件通过、736 项通过，2 个测试文件跳过、60 项跳过；`pnpm run typecheck` 与前端调试构建通过。Node 不提供 DOM／IndexedDB，相关用例按测试配置跳过；上述结果不代表 Android 或其他平台已验证。

2026-11-10 觉醒依赖交界：完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。损坏记录不恢复状态、编解码丢字段不保存、缺包另存与旧档版本限制均有断言。

2026-11-10 技能等级交界与依赖验收：完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。原生全套中的两个重启用例按条件跳过，已另行按三个阶段执行；另两项按宿主条件跳过。Android 验证使用模拟器。Phase 3 整体保持实现中。
