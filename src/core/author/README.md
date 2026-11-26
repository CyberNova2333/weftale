# Author（创作与后台）

依据设计文稿 §18 Author 与附录 D Q38／Q49／Q54。契约见 [contract.ts](contract.ts)，契约版本 `author@1`。
本插件只进 editor 构建目标的 RPM（`pnpm run build:editor` → `dist-editor/`）；游戏运行时产物 `dist/` 不含它。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `editor:doc` | 服务 | `closed` | 扩展可调用标记为 `public` 的查询方法。内置编辑器通过 `AuthorControl` 编辑草稿和正式输出。 |
| `ops:console`／`telemetry:sink` | 服务 | `trusted` | 本期只声明、不提供 |
| `editor:resolve-node` | 机制插槽 | `trusted` | 本期只声明、不提供 |
| `editor:on-doc-change` | 通知 | — | `{ graphId }`：每次修改成功后发出 |
| `editor:view@1`／`telemetry:sink-impl@1` | 实现位（single） | `public` | 本期空缺 |

## editor:doc

- `load(草稿)` 接受未完成的 JSON 对象。缺少 `ir` 可以继续编辑，显式声明版本时先检查兼容性。格式不受支持或主版本过高会抛出 `GUARD_IR_UNSUPPORTED`，保留当前草稿，也不发出变更通知。
- 扩展可以用 `snapshot()` 取副本，用 `checkIrCompatibility(ir)` 检查剧本版本（如 `1.1`）或包清单版本范围（如 `^1`），并调用 `validate()` 与 `saveDraft()`。`inspectBlockPalette()` 返回内置积木与当前已登记扩展指令的独立模板副本。
- 编辑操作 `setEntry`、`putNode`、`removeNode`、`addEdge`、`removeEdge` 都不校验，草稿可以暂时不完整（删除仍被引用的节点也允许）；只拒绝非 JSON 数据等形状错误。
- `validate()`：由调用方显式发起，按 IR v1 返回 `{ ok }` 或 `{ ok: false, code, detail }`；编辑操作本身不触发。
- `saveDraft()` 原样输出草稿文本；`exportFormal()` 先校验，不通过即报错，通过才输出规范化文本。二者是不同的行为。

## 现状

- `editor:doc` 已实现，契约用例在 Node 与系统 Edge 中通过；editor 目标经开发服务器在系统 Edge 中启动到就绪。
- 启动编辑器后可在「积木」「并排」「代码」之间切换。三种视图共用当前会话的草稿。代码使用剧本 IR JSON，编辑时保留光标与原有文本格式；积木写入后代码会重新缩进。
- 在节点中可插入对话、选项、流程、状态与舞台音频指令，拖动或用按钮调整顺序，编辑嵌套条件，创建节点及出边。「我的积木」读取 `script:command-set@1` 已登记的指令，也可输入正在编写的扩展指令名。
- 输入完整且版本受支持的 JSON 后，积木即时更新。代码未写完或版本不受支持时，积木暂停修改；可继续输入，或点「读回当前草稿」恢复最近一次成功同步的内容。
- 节点预览与完整试玩仍待实现。
