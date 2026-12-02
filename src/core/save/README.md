# Save（进度与存档）

依据设计文稿 §18 Save、§20、Q37／Q47 与 TBD 22。契约为 `save@1`，见 [contract.ts](contract.ts)。

## 接口

| 服务 | policy | 方法 |
| --- | --- | --- |
| `save:slots` | `trusted` | `list()` 返回槽位摘要；`save(slot)` 保存当前 VM；`load(slot)` 恢复 VM 并返回 `{ slot, missingUnits }`；`remove(slot)` 显式删除指定槽位；`previewInheritance` 为 `read/trusted`，`inherit` 为 `write/ask-on-use`，均为异步 |
| `save:codec` | `trusted` | `encode(data)` 返回 JSON 文本；`decode(text)` 校验并返回存档对象 |
| `save:orphans` | `closed` | `list()` 异步返回归属记录副本，附当前 `orphan` 状态；不开放登记或清理方法。另通过私有 `SaveGcControl`（经 `SavePluginConfig.onGcControl` 仅注入内置外壳）暴露扫描、清理与配置操作，不进普通 `ctx` 且无机制插槽 |
| `save:cloud` | 方法细分 | `status()`／`conflicts()`／`queue()`／`pendingTombstones()` 为 `read`／`public`／`async`；`exportBundle(options?)`／`importBundle(bundle, options?)`／`syncNow()` 为 `write`／`ask-on-use`／`async`；`resolveConflict(slot, resolution)` 为 `admin`／`trusted`／`async`。另通过私有 `SaveCloudControl`（经 `SavePluginConfig.onCloudControl` 仅注入内置外壳）暴露同步、冲突裁决、跨端存档包互导与远端孤儿墓碑忽略操作 |
| `SaveAutoQuickControl`（私有控制句柄） | 私有控制面 | 仅注入内置外壳（不进 `ctx`） | 经 `SavePluginConfig.onAutoQuickControl` 交给内置外壳管理自动存档配置（`config()`／`setConfig(patch)`／`resetConfig()`）、快速存读（`quickSave()`／`quickLoad()`／`latestQuick()`）与 `triggerAutoSave(reason)`；`save:slots` 仍维持原有 6 个方法且禁止手动 `save('auto-*')` 与自动／快速目标槽 `inherit()` |
| `progress:stats` | `trusted` | `isRead(key)` 同步查询已读集合；`markRead(key)` 记录已读键并异步合批写入 |

槽位编号是非空字符串。槽位摘要含 `slot`、`savedAt`、`position`、`units`；`savedAt` 为 UTC 毫秒。
存档对象含 `format: 1`、槽位编号、保存时间、播放位置、旗标、随机数状态、已走过的分支、单元稳定 ID 与版本。
缺少单元时仍恢复全部旗标与状态，返回缺失单元提示；继续播放时仍须有相应剧本与指令实现。

觉醒与技能依赖通过可选 `growth` 字段保存。新写 schema 2，读取兼容无字段和 schema 1；旧程序明确拒绝新格式。Save 在字段机制处理后经 `growth:save.snapshot(flags)` 获取记录；读取时先验证整份数据，再恢复依赖上下文和 VM。含依赖记录但服务不可用时拒绝存取，编解码丢弃记录也拒绝保存。缺定义时按目标阻止 Growth 数值计算；没有依赖记录且缺包或版本不一致的旧档暂时阻止全部 Growth 数值计算。schema 2 分别保存技能与觉醒依赖及待核原包清单；缺技能定义拒绝相关技能操作和绑定开局，不删除进度。详见 [Growth 缺定义保护](../growth/README.md#缺定义与跨重启保护)。

`save:resolve-field` 为 `trusted` 机制插槽，在保存时接收 `{ name, value }` 并返回旗标值。
它不能更改框架确定的归属或用户进度的 `closed` 属性；不合法的返回值拒绝保存。
`save:on-save` 在保存成功后广播槽位摘要，`save:on-load` 广播读档结果，`save:on-orphan-detected` 在卸载后广播受影响的归属记录。
`save:on-gc-completed` 在每次 `purgeOrphans` 完成清理后广播清理结果摘要（包含成功移除数、释放字节数与保留列表）。
`save:on-sync` 在完成云同步或存档包导入后广播同步结果摘要（`pushedSlots`、`pulledSlots`、`conflicts`、`pendingQueueCount`、`pendingTombstoneCount`）；`save:on-conflict` 在检测到双端修改冲突时广播冲突记录列表。

## 从存档开始新周目

在「存读档」中找到原槽，选择「新周目」。确认页显示可用起点、本次带入的数据、跳过的组和目标槽。确认后从新槽进入剧情，原槽仍可读取。内置短篇允许从任一章节的存档回到「路口」。

作者在数据包的 `data/save/inheritance/<命名空间>/<名称>.json` 中登记规则。例如，以下规则允许持有通关记录的玩家从序章重玩，保留结局和角色等级，金币、道具及任务使用开局值。

```json
{
  "value": {
    "title": "从序章重玩",
    "fromGraphs": ["demo:finale"],
    "startChapter": "demo:opening",
    "endings": [{ "flag": "demo:ending", "value": true }],
    "permanent": ["demo:ending"],
    "groups": [{ "kind": "levels", "label": "角色等级", "entries": ["demo:hero"] }]
  }
}
```

- `fromGraphs` 匹配原槽记录的剧本图。`startChapter` 必须能解析到已装载的章节和图入口。省略 `endings` 即可随时继承，填写后须在原档中命中至少一条凭据。只有作者列入 `permanent` 的旗标会自动带入。本机设置和已读台词继续使用。
- `groups` 支持 `levels`（角色及觉醒阶）、`skills`（技能强化条目）、`equipment`（装备份数及穿戴者）、`items`（道具条目）及 `currency`（货币旗标）。缺少定义的组会在预览中说明并整组跳过。组声明 `required: true` 时，玩家须先补齐依赖才能创建。
- 旧档缺少周目号时，第一次创建的新槽显示「首次继承」。从该槽继续继承会显示「第 2 次继承」。新开游戏已知从第一周目开始，首次继承显示「第 2 周目」。普通读档、另存与存档包互导均保留计数。
- `save:slots.previewInheritance(source)` 返回各方案的预览；`inherit(source, target, id, token)` 使用刚预览的方案创建空槽。原档、规则发生变化或目标槽被占用时应重新预览。确认成功后可通过普通读档入口进入。

### 第三方存档插件

在 `save:backend@1` 的实现上提供稳定的 `inheritanceId`，用来区分账号或存储目录，并实现 `createInherited({ id, source, target })`。插件须在一次事务中核对原档与 `source` 一致、目标槽仍为空，再写入 `target` 并记下该操作编号的结果。结果取 `created`、`occupied` 或 `source-changed`。同一编号的重试直接返回已记下的结果，即使玩家后来删除了目标槽也不能再创建。

框架会先保存已确认的请求。写入中断后，原插件和存储空间再次可用时，框架用同一编号重试，并将新槽归属和一条云同步记录一起写好。未适配的插件仍可正常存取，玩家可导出存档包并在内置存档中导入后继承。

## 实现位

| 实现位 | policy | 默认条目 |
| --- | --- | --- |
| `save:backend@1` | `trusted` | `indexeddb`，两端都使用外壳源 IndexedDB；`list/read/write/remove` 均异步 |
| `save:codec-impl@1` | `trusted` | `json`，校验字段与格式版本；保存时要求编解码往返不改变状态 |
| `save:orphan-store@1` | `closed` | `indexeddb`，只读 `list()`；归属登记由框架内部执行 |
| `save:cloud@1` | `trusted` | `single`，`onUnload: 'vacant'`（无内置远端网络传输，卸载后悬空，离线同步队列、跨端存档包互导与本地冲突裁决始终可用） |

三个实现位均为 `single`，选中实现卸载后回落默认。默认后端将槽位和归属写入同一事务，
事务失败不广播保存成功。直接调用内置后端 `write` 也执行归属登记。
外部后端不能与本地归属库共享事务，因此先登记不可清理的记录再调用写入；写入失败时保留保守记录并报告失败，
不把外部后端的失败视为已成功保存。不同后端的归属数据块互相区分。

## 旗标归属

包通过可选 `flagNamespaces` 声明持有的旗标命名空间；同一命名空间只允许一个已装载单元声明，`core`／`sui` 保留。
声明来自已核验清单，经 Kernel 只读查询和装卸通知提供。新旗标写入须有已装载所有者，进度按 `closed` 登记；
所有者的可清理性声明不一致时告警。缺失单元的旧存档旗标保持原值，可再次保存；无所有者时不能写入新的值。

归属记录已升级为 `schema: 2`（并在读取 `copyProvenance()` 时向前兼容迁移 `schema: 1`），包含来自受审清单的 `unitName`、中性 `summary`、稳定 ID、版本、数据块编号、UTF-8 字节数、首次写入时间、最后认领时间和可清理性；IndexedDB 升至 `DB_VERSION = 5`，在 `DB_VERSION = 4`（`'syncMeta'`、`'syncQueue'`、`'syncConflicts'` 与 `'remoteTombstones'`）基础上新增 `'autoSaveConfig'` 对象仓库保存自动存档触发开关，并在无 IndexedDB 环境保留内存回退。
数据块按后端、槽位、命名空间区分；同一稳定身份更新版本不另建数据块，首次写入时间保留。
卸载只改变孤儿状态；装载不刷新认领时间，实际读档或写入才刷新。归属无法读取或损坏时拒绝相关操作，保留数据。
已实现本机完整孤儿 GC（`src/core/save/gc.ts`）与云存档同步契约／云端孤儿删除传播规则（`src/core/save/cloud.ts`、`src/core/save/cloud-sync.ts`）：默认开启 GC，闲置阈值 `30` 天（按 `lastClaimedAt` 计算）、单单元孤儿合计阈值 `64 MiB`（`67108864` B）、提示冷却 `7` 天（可调为 `0`／`7`／`30` 天）；`src/boot/main.ts` 的 `afterFirstFrame()` 在首帧渲染后异步发出 `boot:settled` 并触发 `shell.settle()`（按 BS2 先异步执行 `cloud.syncNow()` 拉取远端增量与墓碑，再扫描 `gc.scan()`，绝不阻塞首帧、单次启动最多弹窗 1 次并在冷却期内抑制相同摘要批）；应用内确认模态层（`src/shell/gc-modal.ts`、`src/shell/cloud-modal.ts`）与 `core:settings`「存储与清理」面板共用同一控制面；`public` 块默认可勾选清理且纯属设备本地派生缓存（永不生成云端删除墓碑），未装载单元在存档槽中的 `closed` 旗标块永不自动清理或默认勾选，仅当用户在两步二次确认后显式勾选剥离时才移除该未装载单元命名空间旗标、`record.units` 项与关联孤儿 `growth` 元数据（保留槽位容器、`core:`／`sui:` 与其他单元）并生成 `closed` 远端删除墓碑。收到远端 `closed` 墓碑时：若该单元在本机当前已装载则遵守「已认领优先」（`claimed-wins`）自动忽略并保留本机旗标；若本机同样未装载则转入 `pending-confirm` 待确认状态并在 GC 面板展示「云端曾清理」提示与「忽略云端建议」操作（`defaultChecked` 仍为 `false`）。同步时以基线修订号和内容摘要识别冲突，支持保留本地、采用远端或保留两份。云端副本使用首个空闲的 `<原槽>-sync-N`。已选择传输实现时，保存、删槽或恢复联网会异步同步，等待网络期间仍可在本地读写。框架也支持带 JCS + SHA-256 摘要校验的跨端 `SaveBundle`（`format: 1`、`bundle: 'weftale-save-bundle'`）导出与导入。内置外壳提供 20 个常驻手动槽（`01`–`20`）及按需展示的冲突副本槽（`*-sync-N`）、10 个本地轮转自动槽（`auto-01`–`auto-10`）与 6 个轮转快速槽（`quick-01`–`quick-06`），覆盖二次确认与缺失单元提示：
- **自动存档槽（`auto-01`–`auto-10`）**：监听 `script:on-scene-enter`（场景／章节进入）与 `script:on-command`（`op === 'core:choice'`，分支选择前）在触发沿同步抓拍快照并按状态指纹去重，写错仅告警而不打断剧本播放；默认开启总开关与两项触发开关，可在独立设置「存储与清理」中经 `SaveAutoQuickControl` 修改并持久化到 `'autoSaveConfig'`。自动页签仅只读载入，禁止手动 `save('auto-*')`；自动槽（含 `auto-*-sync-*`）仅属本机，不进入云同步队列、`applyCloudPull`、默认 `exportBundle()` 或 `OrphanPurgeTombstone`（仅在 `exportBundle({ slots })` 显式点名时纳入）。
- **快速存档槽（`quick-01`–`quick-06`）**：参与云同步与默认导出；剧情工具栏提供「快存」（`dialog.tool.qsave`，`F5`）与「快读」（`dialog.tool.qload`，`F9`），并在对话框与选项界面均可用；快存静默写入最旧快速槽并弹出轻量状态提示条（`playback.toast`），快读展示轻量确认模态（「确认快速读取」）后按 Q89 停机-读档-恢复续播。
- **周目继承边界**：手动、自动与快速槽均可作为新周目 `inherit()` 原槽；任何 `auto-*` 或 `quick-*` 槽一律禁止作为 `inherit()` 目标槽。当前仅内置远端云服务账号后台尚未实现。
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

2026-11-17 完整孤儿 GC 与跨平台验证：新增 `test/contract/save-gc.test.ts` 与 `test/ui/gc-modal.test.ts` 并扩展 `save-indexeddb.test.ts`、`save.test.ts`、`settings-screen.test.ts`。`pnpm run typecheck` 通过；`test:node`（124 文件 800 通过／98 跳过）与 `test:web` Edge 157 无头（92 文件 627 通过／4 跳过）合计 `1427 passed | 102 skipped`；Windows 11（WebView2 157）与 Android 14（API 34，WebView `113.0.5672.136`）各跑通 `511 passed | 4 skipped` 与 `25/10` 冒烟；Linux WebKitGTK 经 `test:tauri:linux*` 跑通 `503 passed / 12 skipped` 与 `27/10` 冒烟。Phase 3 已完成，Phase 4 处于实现中。

2026-11-18 云存档宿主契约、离线同步队列、三路冲突裁决、跨端存档包互导与云端孤儿删除传播：新增 `src/core/save/cloud.ts`、`src/core/save/cloud-sync.ts`、`src/shell/cloud-modal.ts`、`test/contract/save-cloud.test.ts`、`test/ui/cloud-modal.test.ts` 并扩展 `save-indexeddb.test.ts`（`DB_VERSION = 4`）。`pnpm run typecheck` 通过；`test:node`（125 文件通过／5 跳过，`805 passed | 101 skipped`）与 `test:web`（94 文件通过／2 跳过，`639 passed | 4 skipped`）合计 `1444 passed | 105 skipped`；Windows 11（WebView2 157）与 Android 14（API 34，WebView `113.0.5672.136`）各跑通 `519 passed | 4 skipped`（71 文件通过／2 跳过）与 `25/10` 冒烟；Linux WebKitGTK 经 `test:tauri:linux*` 跑通 `511 passed / 12 skipped` 与 `27/10` 冒烟；Android 四架构与 `x86_64-apple-darwin`（配合 `macOS-Sequoia` 虚拟机）离线 `cargo check` 通过。Phase 4 保持实现中。

2026-12-02 自动存档与快速存档槽（`doc-v1.145.0`／`Q125`）：新增 `src/core/save/slots.ts`，将 IndexedDB 升至 `DB_VERSION = 5`（`'autoSaveConfig'` 对象仓库），落地轮转 10 自动槽（`auto-01`–`auto-10`）与 6 快速槽（`quick-01`–`quick-06`）、`SaveAutoQuickControl`（经 `onAutoQuickControl` 专供内置外壳、`save:slots` 保持 6 方法）、场景进入与 `core:choice` 自动存档（含同步抓拍与指纹去重）、云同步与默认导出隔离、周目继承禁用自动／快速目标槽、剧情工具栏「快存」「快读」／`F5`/`F9` 与设置页自动存档开关，新增 `test/contract/save-auto-quick.test.ts` 与 `test/ui/save-auto-quick.test.ts`。`pnpm run typecheck` 通过；`pnpm test --maxWorkers=4`（Node + Web Chromium）共 270 文件通过／11 跳过（`1805 passed | 191 skipped`，0 失败）；`pnpm run test:tauri:linux` 跑通 `709 passed / 17 skipped`（共 726 项，0 失败，0 未处理异常）；`pnpm run build:debug` 与 `pnpm run build:editor` 通过（`dist/rpm.json` 15 插件不含 `author`，`dist-editor/rpm.json` 16 插件含 `author`，Game 清单摘要 `sha256:7d37b35c86b4df72a888d5039b32bc0db7ca3c41cbb56c7ddee20b08d0981b3f`）；Windows 11（WebView2 `Edg/158.0.4370.45`，`io.weftale.saveaq.win`）、Android 14 `x86_64`（API 34，ABI `x86_64,arm64-v8a`，WebView `Chrome/113.0.5672.136`）与 macOS 15.8.3 `x86_64`（`24H241`，`WebKit 20621`，`io.weftale.saveaq.mac`）三端独立调试包均通过 Q125 设置页开关＋短篇自动存档＋快存 toast＋只读自动页签＋快读确认恢复实机闭环冒烟，并在三端分别跑通 5 份共享原生契约（`save-auto-quick` 9、`save-inheritance` 6、`save-indexeddb` 6、`save-cloud` 10、`playback-renderers` 10）共 41 通过／0 跳过／0 失败／0 未处理异常；Q125 已完成。
