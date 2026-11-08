# Author（创作与后台）

依据设计文稿 §18 Author 与附录 D Q38／Q49／Q54。契约见 [contract.ts](contract.ts)，契约版本 `author@1`。
本插件只进 editor 构建目标的 RPM（`pnpm run build:editor` → `dist-editor/`）；游戏运行时产物 `dist/` 不含它。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `editor:doc` | 服务 | `trusted` | 以内部剧本 IR 为文档的草稿模型，见下 |
| `ops:console`／`telemetry:sink` | 服务 | `trusted` | 本期只声明、不提供 |
| `editor:resolve-node` | 机制插槽 | `trusted` | 本期只声明、不提供 |
| `editor:on-doc-change` | 通知 | — | `{ graphId }`：每次修改成功后发出 |
| `editor:view@1`／`telemetry:sink-impl@1` | 实现位（single） | `public` | 本期空缺 |

## editor:doc

- `load(草稿)`：接受任意 JSON 对象，不校验；`snapshot()` 取副本。
- 编辑操作 `setEntry`、`putNode`、`removeNode`、`addEdge`、`removeEdge` 都不校验，草稿可以暂时不完整（删除仍被引用的节点也允许）；只拒绝非 JSON 数据等形状错误。
- `validate()`：由调用方显式发起，按 IR v1 返回 `{ ok }` 或 `{ ok: false, code, detail }`；编辑操作本身不触发。
- `saveDraft()` 原样输出草稿文本；`exportFormal()` 先校验，不通过即报错，通过才输出规范化文本。二者是不同的行为。

## 现状

- `editor:doc` 已实现，契约用例在 Node 与系统 Edge 中通过；editor 目标经开发服务器在系统 Edge 中启动到就绪。
- 编辑器界面、编辑预览与「尝试完整播放」随后续阶段实现。
