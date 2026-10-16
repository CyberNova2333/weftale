# ScriptPlay（剧本播放）

依据设计文稿 §12、§18 ScriptPlay、TBD 9／11 与附录 D Q36／Q46／Q50。契约见 [contract.ts](contract.ts)，契约版本 `scriptplay@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `script:vm` | 服务 | `trusted` | `start(图 ID, 种子?)`、`play()`、`stop()`、`snapshot()`、`restore(快照)`、`notices()`；给了种子即新开一局 |
| `script:flow` | 服务 | `trusted` | `chapters()` 按插入点排序并标出 `requires` 是否成立；`hidden()` 列出锚点缺失而暂不出现的章节；`play(章节 ID)` 一章播完自动接下一章 |
| `state:flags` | 服务 | `trusted` | 旗标读写；新写入须有单元在 `flagNamespaces` 中声明所属命名空间；`core`／`sui` 只由框架写 |
| `script:graphs` | registry | `public` | 剧本图，按 IR v1 校验（`src/shared/ir.ts`）；正文 `id` 须与条目 ID 一致 |
| `script:chapters` | registry | `public` | 章节序列；成环即 `LOADER_REGISTRY_CYCLE` |
| `script:resolve-command` | 机制插槽 | `trusted` | 输入指令，输出处理函数；默认按命名空间查 `script:command-set@1` |
| `script:resolve-condition` | 机制插槽 | `trusted` | 输入条件，输出布尔；默认只读 `state:flags` |
| `script:resolve-presentation` | 机制插槽 | `trusted` | 输入演出类指令，输出执行者；默认无执行者，留降级记录照常推进 |
| `script:resolve-flow` | 机制插槽 | `trusted` | 输入候选出边，输出所选边；默认带权重抽取（未写权重按 1 计）否则取第一条 |
| `script:on-command`／`on-scene-enter`／`on-choice`／`on-advance` | 通知 | — | 指令执行、进入节点、做出选择、台词推进 |
| `script:command-set@1` | 实现位（multi） | `public` | 按命名空间分派；内置条目 `core` |
| `dialog:renderer@1`／`choice:renderer@1` | 实现位（single） | `public` | 默认条目 `builtin` |
| `history:view@1`／`autoplay:policy@1` | 实现位（single） | `public` | Phase 2，本期只声明、为空缺 |

三个服务均为 `trusted`（Q50）：Mod 对它们 intercept 或在 isolate 内 provide，与经上表机制插槽改写一样须提权并审计。

`restore` 在改变当前状态前检查整个快照，损坏的位置、旗标或随机数状态不会部分覆盖现有进度。
恢复旧存档不丢弃缺失单元的旗标；对其新写入仍须等待所有者装载。持久化与归属登记由 Save 执行。

## 现状

- VM、旗标、章节推进、内置指令集与四个机制插槽已实现，契约用例在 Node 与系统 Edge 中通过。
- 内置对话框与选项渲染器的界面按 Phase 1 设计稿实现中；在接入播放区之前，内置条目明确报错，不伪装为可用。
