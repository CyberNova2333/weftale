---
title: Save 进度与存档
description: Save 大插件 save@1 的槽位存档、编解码、旗标归属、孤儿标记与已读统计。
---

# Save（进度与存档）

Save 保存与恢复剧本播放进度，并登记每个扩展单元对旗标命名空间的归属。它把「谁写了哪些旗标」和「进度本身」分开记录，卸载单元不会删除用户进度。

## 顶部信息表

| 项 | 内容 |
| :--- | :--- |
| 契约版本 | `save@1` |
| 当前状态 | 已完成 |
| 源码目录 | `src/core/save` |
| 页面定位 | 面向小插件作者与外壳集成者，说明槽位、后端、旗标归属与孤儿数据的边界 |

## 职责

负责：

- 手动槽位的保存、读取、删除与摘要列表；
- 存档对象的编码与解码校验；
- 旗标命名空间的归属登记与孤儿状态；
- 云存档宿主契约（`save:cloud`／`save:cloud@1`）、IndexedDB `DB_VERSION = 5` 离线同步队列（在 `'syncMeta'`、`'syncQueue'`、`'syncConflicts'` 与 `'remoteTombstones'` 之外新增 `'autoSaveConfig'` 开关仓库）、基于修订号与摘要的冲突检测与裁决、跨端 `SaveBundle` 互导，以及云同步下孤儿删除传播规则；
- 轮转自动存档槽（`auto-01`–`auto-10`，进入场景与 `core:choice` 自动抓拍并做状态指纹去重）与快速存档槽（`quick-01`–`quick-06`，工具栏「快存」「快读」与 `F5`/`F9`）；
- 已读键集合的查询与合批写入；
- 在 Stage 在场时保存、恢复舞台快照。

不负责：

- 剧本 VM 的状态定义与续播，见 [ScriptPlay](/plugins/scriptplay)；
- 舞台、音频的实际表现，见 [Stage](/plugins/stage) 与 [Audio](/plugins/audio)；
- 内置中心化远端云服务账号后台（由外部 `save:cloud@1` 实现位提供方或后续服务接入）；
- 外壳的存档界面本身；内置外壳只消费本插件的服务。

## 对外接口

名称与 policy 以 `src/core/save/contract.ts` 为准。

| 名称 | 类别 | policy | 说明 |
| --- | --- | --- | --- |
| `save:slots` | 服务 | 写边 `trusted`，方法细分（见下） | 槽位列表（`list` `public`）、保存/读档（`save` / `load` `ask-on-use` 异步提权）、删除（`remove` `trusted` 需预声明） |
| `save:codec` | 服务 | `trusted` | 存档对象与 JSON 文本互转 |
| `save:orphans` | 服务 | `closed` | 只读归属记录，不开放登记或清理 |
| `save:cloud` | 服务 | 方法细分（见下） | 状态／冲突／队列／待确认墓碑查询（`status` / `conflicts` / `queue` / `pendingTombstones` `public`）、立即同步与跨端存档包互导（`syncNow` / `exportBundle` / `importBundle` `ask-on-use`）、冲突裁决（`resolveConflict` `trusted`） |
| `progress:stats` | 服务 | `trusted` | 已读键查询与记录 |
| `save:resolve-field` | 机制插槽 | `trusted` | 保存时解析单个旗标值 |
| `save:on-save` | 通知 | — | 保存成功后广播槽位摘要 |
| `save:on-load` | 通知 | — | 读档后广播结果 |
| `save:on-orphan-detected` | 通知 | — | 单元卸载后广播受影响的归属记录 |
| `save:on-gc-completed` | 通知 | — | 每次执行 `purgeOrphans` 完成清理后广播移除摘要 |
| `save:on-sync` | 通知 | — | 完成云同步或存档包导入后广播推送／拉取／冲突与队列摘要 |
| `save:on-conflict` | 通知 | — | 检测到双端并发修改冲突时广播冲突记录列表 |
| `save:backend@1` | 实现位（single） | `trusted` | 默认 `indexeddb`，卸载后回落 |
| `save:codec-impl@1` | 实现位（single） | `trusted` | 默认 `json`，校验字段与格式版本 |
| `save:orphan-store@1` | 实现位（single） | `closed` | 默认 `indexeddb`，只读 `list()` |
| `save:cloud@1` | 实现位（single） | `trusted` | `onUnload: 'vacant'`（无内置远端账号服务，卸载后悬空；离线同步队列、冲突裁决与存档包互导始终可用） |

### 槽位方法

- `list()`：返回槽位摘要数组。
- `save(slot)`：保存当前 VM。
- `load(slot)`：恢复 VM，返回 `{ slot, missingUnits }`。
- `remove(slot)`：显式删除指定槽位。

槽位编号是非空字符串。摘要含 `slot`、`savedAt`、`position`、`units`；`savedAt` 为 UTC 毫秒。

### 编解码方法

- `encode(data)`：返回 JSON 文本。
- `decode(text)`：校验并返回存档对象。

存档对象含 `format: 1`、槽位编号、保存时间、播放位置、旗标、随机数状态、已走过的分支、单元稳定 ID 与版本。

`visited` 必须是不稀疏的字符串数组，最多 1,000,000 条，每项 UTF-8 字节数不超过 1 KiB。超出数量、单项过长、元素不是字符串或数组存在空洞的存档直接拒绝。

### 养成依赖

Save 经封闭服务 `growth:save` 保存可选的 `growth` 依赖记录，依据实际保存的旗标生成快照，恢复状态前校验元数据；编解码丢字段时拒绝保存。缺定义只限制相关养成计算，不删除旗标；旧档缺包或版本不匹配时采用保守限制，详见 [Growth 跨重启保护](/plugins/growth#缺定义与跨重启保护)。

新写入的 Growth 元数据为 schema 2，分别包含觉醒与技能依赖，以及两类旧档待核单元清单。读取兼容 schema 1 和无字段旧档；旧程序拒绝 schema 2。技能缺定义或等级旗标改绑会阻止相关技能读取及战斗开局，缺包期间再次保存仍保留保护。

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
- `save:slots.previewInheritance(source)` 返回各方案的预览；`inherit(source, target, id, token)` 使用刚预览的方案创建空槽。原档、规则发生变化或目标槽被占用时应重新预览。确认成功后可通过普通读档入口进入。自动槽与快速槽均可作为继承来源，但不能作为新周目的目标槽。

### 第三方存档插件

在 `save:backend@1` 的实现上提供稳定的 `inheritanceId`，用来区分账号或存储目录，并实现 `createInherited({ id, source, target })`。插件须在一次事务中核对原档与 `source` 一致、目标槽仍为空，再写入 `target` 并记下该操作编号的结果。结果取 `created`、`occupied` 或 `source-changed`。同一编号的重试直接返回已记下的结果，即使玩家后来删除了目标槽也不能再创建。

框架会先保存已确认的请求。写入中断后，原插件和存储空间再次可用时，框架用同一编号重试，并将新槽归属和一条云同步记录一起写好。未适配的插件仍可正常存取，玩家可导出存档包并在内置存档中导入后继承。

## 关键语义

### 保存与读档

- 保存要求编解码往返不改变状态；往返结果不一致即拒绝保存。
- 读档先等待旧 VM 停止，再恢复状态；外壳随后经 `script:flow.resume()` 续播。
- 缺少单元时仍恢复全部旗标与状态，并返回缺失单元提示；继续播放仍须有相应剧本与指令实现。
- 播放位置可带 `chapter`。旧存档缺省时只继续当前图；未知的已记录章节应明确提示，不猜测章节归属。
- 默认后端把槽位与归属写入同一事务；事务失败不广播保存成功。
- 外部后端不能与本地归属库共享事务，因此先登记不可清理的记录，再调用外部写入；写入失败时保留保守记录并报告失败，不把失败当成已成功保存。

### 旗标归属

- 包通过可选的 `flagNamespaces` 声明持有的旗标命名空间；同一命名空间只允许一个已装载单元声明，`core` 与 `sui` 保留。
- 新旗标写入须有已装载的所有者；归属按 `closed` 登记。
- 归属记录含 `schema: 2`、稳定 ID、清单显示名（`unitName`）、数据块编号、UTF-8 字节数、中性摘要（`summary`）、首次写入时间、最后认领时间与可清理性（读取兼容前迁 `schema: 1`）。
- 数据块按后端、槽位、命名空间区分；同一稳定身份更新版本不另建数据块，首次写入时间保留。
- 所有者的可清理性声明不一致时告警。
- 缺失单元的旧存档旗标保持原值，可再次保存；没有所有者时不能写入新的值。
- 卸载只把归属标为孤儿，不删除任何进度；装载不刷新认领时间，实际读档或写入才刷新。
- 归属无法读取或损坏时拒绝相关操作，保留数据。

### 机制插槽与通知

- `save:resolve-field` 在保存时接收 `{ name, value }` 并返回旗标值。
- 它不能更改框架确定的归属或用户进度的 `closed` 属性；不合法的返回值拒绝保存。
- `save:on-save` 广播槽位摘要；`save:on-load` 广播读档结果；`save:on-orphan-detected` 广播受影响的归属记录。
- `save:on-gc-completed` 在每次 `purgeOrphans` 完成清理后广播移除摘要（移除数、释放字节数与保留项）。
- `save:on-sync` 在完成云同步或存档包导入后广播同步摘要（`pushedSlots`、`pulledSlots`、`conflicts`、`pendingQueueCount`、`pendingTombstoneCount`）；`save:on-conflict` 在检测到双端并发修改冲突时广播冲突列表。

### 云存档契约、冲突裁决与跨端互导

- **持久离线队列。** IndexedDB 第 4 版增加 `syncMeta`、`syncQueue`、`syncConflicts` 和 `remoteTombstones`。本地保存或删槽时会持久记录待推送操作，即使尚未选择云传输实现也能离线存档。
- **冲突裁决。** 同步时比较远端修订号与 `baseRevision`，并检查本地槽位是否有待推送改动。内容相同可自动合流，双方都有不同改动时记录两份快照。调用 `resolveConflict(slot, resolution)` 可以选择 `keep-local`、`use-remote` 或 `keep-both`。保留两份时，本地存档留在原槽，远端存档写入首个空闲副本槽，例如 `01-sync-1`。
- **跨端可移植存档包（`SaveBundle`）**：`exportBundle` 与 `importBundle` 使用 `format: 1`、`bundle: 'weftale-save-bundle'`，对槽位、归属记录与 `closed` 孤儿墓碑计算 JCS + SHA-256 整体摘要；任何字段篡改、槽位不一致或摘要失配都会在导入预检阶段以 fail-closed 中止，保障网页端与 Tauri 原生端之间无损互导。
- **云端孤儿删除传播边界**：`public` 块从不产生云墓碑；`closed` 墓碑遵守「已认领优先」（`claimed-wins`）与未装载待确认（`pending-confirm`）规则，拉取远端槽位时保留墓碑所指、仍在本机使用或等待确认的旗标，详见[孤儿标记与清理](/architecture/orphans#云同步下孤儿删除的传播规则)。

### 读档与舞台快照

- Stage 在场时，存档可带可选字段 `stage`，内容为 `stage:compose.snapshot()` 的结果；形状不对即视为存档损坏。
- 读档在恢复 VM 之后依快照恢复舞台：先撤下在场的立绘，再依次调用 `stage:bg.set`、`stage:cast.apply`、`stage:camera.apply`，`ms` 一律为 0。
- 没有 Stage 或旧存档不带 `stage` 时不恢复舞台。
- 舞台恢复失败只在控制台告警，不影响读档本身；整屏黑幕不在快照里，读档不改变它。

### 已读统计

- `progress:stats` 提供 `isRead(key)` 与 `markRead(key)`，键为 `<剧本图 ID>#<节点 ID>#<指令位置>`。
- 集合存在同一个 IndexedDB 库的 `progress` 表，清除存档不清它。
- 启动时整份载入内存供同步查询；记下的键合批写盘；载入或写盘失败只告警。
- 没有 IndexedDB 的环境只记在内存里。

## 当前实现范围

- 已完成：手动槽位保存、读取、删除与摘要；轮转自动存档槽（`auto-01`–`auto-10`，只读自动页签、不可手动覆盖、不可作为周目继承目标、不参与云同步、默认不导出，但可显式指定导出）与快速存档槽（`quick-01`–`quick-06`，不可作为周目继承目标、参与云同步与默认导出，工具栏「快存」「快读」／`F5`/`F9`、独立设置「存储与清理」自动存档总开关）；JSON 编解码；IndexedDB `DB_VERSION = 5` 后端与 `'gcConfig'`／`'publicBlocks'`／`'syncMeta'`／`'syncQueue'`／`'syncConflicts'`／`'remoteTombstones'`／`'autoSaveConfig'` 仓库；旗标归属（`schema: 2` 含前迁）、孤儿标记与写入限制；完整孤儿 GC（`boot:settled` 异步触发、默认阈值闲置 `30` 天／占用 `64 MiB`／冷却 `7` 天、应用内两步确认模态层与 `core:settings`「存储与清理」选项卡、默认清理 `public` 块及需用户显式勾选并二次确认剥离的未装载单元 `closed` 旗标块、`save:on-gc-completed` 通知）；云存档宿主契约（`save:cloud`／`save:cloud@1`）、持久离线同步队列、以基线修订号和内容摘要识别冲突，支持三种裁决（保留本地、采用远端、保留两份），并提供带 JCS + SHA-256 校验的跨端 `SaveBundle` 互导，以及云同步下孤儿删除传播规则（`public` 不产墓碑、`closed` 已认领优先与未装载待确认）；已读集合；舞台快照的保存与恢复；内置外壳的 20 个常驻手动槽及按需副本槽、覆盖二次确认与缺失单元提示。
- 未实现：内置中心化远端云账号后台未实现（`save:cloud@1` 作为宿主／第三方实现位保留）。
- 按设计，卸载单元只标记孤儿，不删除进度；GC 清理与云端 `closed` 墓碑传播仅在满足条件且经本机应用内清单确认（`closed` 槽位块需显式勾选并二次确认）时触发，绝不静默删档。
- 面向内置外壳的 GC 控制句柄 `SaveGcControl`（经 `config.onGcControl`）、云同步控制句柄 `SaveCloudControl`（`status`、`conflicts`、`queue`、`pendingTombstones`、`syncNow`、`resolveConflict`、`exportBundle`、`importBundle`、`dismissTombstone`，经 `config.onCloudControl`）与自动／快速存档控制句柄 `SaveAutoQuickControl`（经 `config.onAutoQuickControl`）均通过私有回调注入，不进入普通 `ctx` 服务集合，也不暴露机制插槽；`save:slots` 保持 6 个公共方法，`save:orphans` 仍保持只读 `list()`。

## 相关链接

- [插槽与实现位](/concepts/slots)：`save:backend@1` 等 single 实现位的回落规则。
- [policy 与写边](/concepts/policy-and-writes)：`save:orphans` 为何是 `closed`。
- [装载管线与 guard](/architecture/loader-guard)：单元卸载通知与归属状态变化的关系。
- [孤儿标记与清理](/architecture/orphans)：完整生命周期、`boot:settled` 触发、阈值策略与两步安全确认设计。
- [ScriptPlay](/plugins/scriptplay)：VM 状态、旗标与续播入口。

2026-12-02 实测说明：在 2026-11-18 孤儿 GC 与云存档宿主契约基础上，自动与快速存档槽（IndexedDB `DB_VERSION = 5`、`auto-01`–`auto-10`、`quick-01`–`quick-06` 与设置开关）已完成落地：Node + Web 合计 `1805 passed | 191 skipped`（270 文件通过／11 跳过）；Linux WebKitGTK `709 passed / 17 skipped`；Windows 11 虚拟机、Android 14 模拟器与 macOS 15.8.3 虚拟机上的原生包均通过自动／快存／快读闭环及 41 项共享原生契约（`save-auto-quick` 9、`save-inheritance` 6、`save-indexeddb` 6、`save-cloud` 10、`playback-renderers` 10）；最新完整测试矩阵见[当前状态与测试](/phases/status)。
