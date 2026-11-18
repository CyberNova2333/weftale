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
- 云存档宿主契约（`save:cloud`／`save:cloud@1`）、IndexedDB `DB_VERSION = 4` 离线同步队列、基于 `baseDigest` 的三路冲突检测与裁决、跨端 `SaveBundle` 互导，以及云同步下孤儿删除传播规则；
- 已读键集合的查询与合批写入；
- 在 Stage 在场时保存、恢复舞台快照。

不负责：

- 剧本 VM 的状态定义与续播，见 [ScriptPlay](/plugins/scriptplay)；
- 舞台、音频的实际表现，见 [Stage](/plugins/stage) 与 [Audio](/plugins/audio)；
- 内置中心化远端云服务账号后台、自动存档与周目继承；这些属于后续阶段或外部实现位提供方；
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

- **持久离线同步队列（`DB_VERSION = 4`）**：IndexedDB 在 `'saves'`、`'provenance'`、`'progress'`、`'gcConfig'`、`'publicBlocks'` 之外新增 `'syncMeta'`、`'syncQueue'`、`'syncConflicts'` 与 `'remoteTombstones'` 四个对象仓库。每次本机保存、删槽或显式剥离 `closed` 孤儿块都会在同一原子批次中更新基准摘要（`baseDigest`）与待推送队列，即使当前未挂载 `save:cloud@1` 提供方也不会丢失离线变更。
- **基于 `baseDigest` 的三路冲突检测与四选一确定性裁决**：同步或导入时按本机摘要、远端摘要与 `baseDigest` 进行三路比对；若双端自上次共同基准后均发生不相等修改，则记入 `'syncConflicts'`（含冲突槽位的本地／远端快照及命名空间差异）并拒绝静默覆盖。用户可在应用内冲突裁决模态层（`src/shell/cloud-modal.ts`）或经 `resolveConflict(slot, resolution)` 选择 `keep-local`、`keep-remote`、`keep-newer`（时间戳相同时按 `conflictOrderKey` 字节序决胜）或 `keep-both`（将落败方完整另存至首个空闲 `slot-21+` 副本槽）。
- **跨端可移植存档包（`SaveBundle`）**：`exportBundle` 与 `importBundle` 使用 `format: 'weftale-save-bundle@1'`，对槽位、归属记录与 `closed` 孤儿墓碑计算 JCS + SHA-256 整体摘要；任何字段篡改、槽位不一致或摘要失配都会在导入预检阶段以 fail-closed 中止，保障网页端与 Tauri 原生端之间无损互导。
- **云端孤儿删除传播边界**：`public` 块从不产生云墓碑；`closed` 墓碑遵守「已认领优先」（`claimed-wins`）与未装载待确认（`pending-confirm`）规则，拉取远端槽位时自动保护本机未装载孤儿命名空间与远端未装载命名空间，详见[孤儿标记与清理](/architecture/orphans#云同步下孤儿删除的传播规则)。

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

- 已完成：手动槽位保存、读取、删除与摘要；JSON 编解码；IndexedDB `DB_VERSION = 4` 后端与 `'gcConfig'`／`'publicBlocks'`／`'syncMeta'`／`'syncQueue'`／`'syncConflicts'`／`'remoteTombstones'` 仓库；旗标归属（`schema: 2` 含前迁）、孤儿标记与写入限制；完整孤儿 GC（`boot:settled` 异步触发、默认阈值闲置 `30` 天／占用 `64 MiB`／冷却 `7` 天、应用内两步确认模态层与 `core:settings`「存储与清理」选项卡、默认清理 `public` 块及需用户显式勾选并二次确认剥离的未装载单元 `closed` 旗标块、`save:on-gc-completed` 通知）；云存档宿主契约（`save:cloud`／`save:cloud@1`）、持久离线同步队列、基于 `baseDigest` 的三路冲突检测与四选一确定性裁决（含 `keep-both` 另存 `slot-21+` 副本槽）、带 JCS + SHA-256 校验的跨端 `SaveBundle` 互导，以及云同步下孤儿删除传播规则（`public` 不产墓碑、`closed` 已认领优先与未装载待确认）；已读集合；舞台快照的保存与恢复；内置外壳的 20 个常驻手动槽及按需副本槽、覆盖二次确认与缺失单元提示。
- 未实现：自动存档与快速槽在界面上置灰，未提供；内置中心化远端云账号后台与周目继承未实现。
- 按设计，卸载单元只标记孤儿，不删除进度；GC 清理与云端 `closed` 墓碑传播仅在满足条件且经本机应用内清单确认（`closed` 槽位块需显式勾选并二次确认）时触发，绝不静默删档。
- 面向内置外壳的 GC 控制句柄 `SaveGcControl`（经 `config.onGcControl`）与云同步控制句柄 `SaveCloudControl`（`status`、`conflicts`、`queue`、`pendingTombstones`、`syncNow`、`resolveConflict`、`exportBundle`、`importBundle`、`dismissTombstone`，经 `config.onCloudControl`）均通过私有回调注入，不进入普通 `ctx` 服务集合，也不暴露机制插槽；`save:orphans` 仍保持只读 `list()`。

## 相关链接

- [插槽与实现位](/concepts/slots)：`save:backend@1` 等 single 实现位的回落规则。
- [policy 与写边](/concepts/policy-and-writes)：`save:orphans` 为何是 `closed`。
- [装载管线与 guard](/architecture/loader-guard)：单元卸载通知与归属状态变化的关系。
- [孤儿标记与清理](/architecture/orphans)：完整生命周期、`boot:settled` 触发、阈值策略与两步安全确认设计。
- [ScriptPlay](/plugins/scriptplay)：VM 状态、旗标与续播入口。

2026-11-18 实测说明：Phase 4 已落地完整孤儿 GC 与云存档宿主契约／IndexedDB `DB_VERSION = 4` 离线同步队列／三路冲突裁决／跨端 `SaveBundle` 互导／云端孤儿删除传播规则（Node + Web 合计 `1444 passed | 105 skipped`；Windows 11 与 Android 14 各 `519 passed | 4 skipped`；Linux WebKitGTK `511 passed | 12 skipped`；最新完整测试矩阵见[当前状态与测试](/phases/status)）。
