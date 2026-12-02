# Explore（探索与地图）

依据设计文稿 §18 Explore、§27 Phase 3 与附录 D Q112。契约见 [contract.ts](contract.ts)，契约版本 `explore@1`。三个公共 registry 是 `explore:maps`、`explore:presentations`、`explore:items`，其中 `explore:items` 与库存服务共用同一 `ItemService` 入口，保留装载器的分层写入与调用方授权检查。

## 服务、插槽与契约

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `map:logic` | 服务 | `trusted` | `open(map, at?)`、`close()`、`snapshot()`、`activate(hotspot)`、`path(to)` |
| `explore:items` | 服务／registry | `trusted`／`public` | 共用 `ItemService`：对外只读＋写层控制，以及库存 `list()`、`grant(item, count?)`、`use(item)`、`reset()` |
| `explore:resolve-hotspot` | 机制插槽 | `trusted` | 按 `{ when, action }` 判定热区可用性与动作（默认 `defaultHotspot`） |
| `explore:resolve-trigger` | 机制插槽 | `trusted` | 使用道具触发前解析 `{ item, remaining, action } → { action }` |
| `explore:on-hotspot-enter` | 通知 | — | 触发热区时广播 `{ map, node, hotspot, action }` |
| `explore:on-item-use` | 通知 | — | 使用道具时广播 `{ item, remaining, action }` |
| `explore:pathfinder@1` | 实现位（single） | `public` | `onUnload: 'fallback'`、默认 `builtin`（`findPath` 寻路）；提供 `{ find(map, from, to) → string[] }` |
| `explore:maps` | registry | `public` | 地图 `{ start, nodes }` 定义 |
| `explore:presentations` | registry | `public` | 表现 `{ background?, icon?, hotspots? }` 定义 |

## 数据、会话状态与界面边界

- **逻辑与表现分离**：[data.ts](data.ts) 中的 `validateMap`、`validatePresentation`、`validateItem` 校验地图节点、热区与动作，资源 VPath 仅保存在 `PresentationData`／`ItemData.icon` 中，逻辑条目只引用稳定表现 ID。
- **会话级状态**：[logic.ts](logic.ts) 维护的当前地图、节点快照与背包库存仅存于当次运行会话，不接入 `Save` 存档；插件作用域撤销时调用 `close()` 与 `reset()` 清空；长期影响通过显式 `ExploreAction`（`move`、`flags`、`script`、`inspect`）经内核受控服务完成。
- **内置界面与皮肤**：[screen.ts](screen.ts) 向 `ui:screen@1` 登记 `core:explore`，创建独立 `stage:scenes` 场景绘制节点背景，并用真实 DOM 按钮承载热区与道具面板（接入 `explore.*` 控件级皮肤）；页面撤下后立即中止异步取图与文本解析，迟到资源不得写入已拆卸 DOM。
- **剧本指令**：[command.ts](command.ts) 向 `script:command-set@1` 登记 `explore:map`（参数 `map` 与可选 `at`），打开 `core:explore` 界面并等待退栈；收到 `vm.signal` 中止时关闭地图并恢复或清理会话，不写额外结果旗标。

## 验证

- [explore-data.test.ts](../../../test/unit/explore-data.test.ts)：地图、表现、道具条目与动作的纯函数校验。
- [explore.test.ts](../../../test/contract/explore.test.ts)：真实根插件装载与撤层、`map:logic`／`explore:items` 服务、`pathfinder@1` 回落与机制改写审计。
- [explore-command.test.ts](../../../test/contract/explore-command.test.ts)：`explore:map` 指令打开、退栈与中止信号取消等待。
- [explore-screen.test.ts](../../../test/ui/explore-screen.test.ts)：真实 DOM 渲染、热区与道具交互、迟到资源丢弃、`explore.*` 皮肤覆盖（`skinCoverage()`）与退场清理。
