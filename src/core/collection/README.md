# Collection（图鉴·任务·商店）

依据设计文稿 §18 Collection、§27 Phase 3 与附录 D Q114、Q122（doc-v1.146.0）。契约版本 `collection@1`。三个公共 registry 是 `archive:entries`、`quest:definitions`、`vendor:items`，长期进度只写条目显式给出的旗标，沿用 Save 的既有归属。

## 图鉴与任务

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `archive:gallery` | 服务 | `trusted` | `list()` 返回 `{ id,title,description?,presentation?,unlocked,available }[]`；`unlock(id)` 仅在可解锁时写 true，重复解锁不重复写入 |
| `gallery:layout@1` | 实现位（single） | `public` | `{ layout({ width,count }) → { columns } }`，内置 `builtin` 按宽度与条目数求列数，卸载回落 |
| `quest:registry` | 服务 | `trusted` | `list()`、`read(id)`、`complete(id)`、`claim(id)`、`track(id)` |
| `quest:resolve-completion` | 机制插槽 | `trusted` | `{ quest,state,when } → { eligible }`，默认求完成条件，输出必须为布尔 |
| `quest:on-complete` | 通知 | — | 首次实际完成任务时广播 `{ quest }`，重复完成不重复通知 |
| `quest:tracker@1` | 实现位（single） | `public` | `{ select({ quests,current }) → id | undefined }`，内置保留仍然存在的当前追踪 ID，卸载回落 |

图鉴条目 `{ title,description?,presentation?,unlocked,when? }`。`unlocked` 是布尔旗标，缺省 false；`available = unlocked || evaluate(when)`，已经解锁的事实不会被后续条件撤销。`presentation` 是 Explore 表现条目的稳定 ID，界面读取其 `icon` 并经 Asset 取用，撤下时释放显示地址。

任务条目 `{ title,description?,when,state,tracking?,rewards? }`（奖励项类型 `QuestRewardItem = { flag, count }`）。状态旗标只取 `pending`／`completed`／`claimed`，缺省 pending。pending 且条件满足时才完成；completed 才可领取，claimed 不重复执行；未声明 `rewards` 的任务保持旧行为（不发奖励），声明 `rewards` 时须为非空密集数组（逐项检查 `flag` 合法、`count` 为正安全整数、数组内不重名、不与自身 `state`／`tracking` 或其他任务的 `state`／`tracking` 冲突）。领取声明了 `rewards` 的任务按 Q122 执行 6 步流程：先预检余额、归属与冲突，再经 `quests.read(id)` 生成只读视图并以 `sameJsonValue` 复核定义结构未遭篡改且二次校验余额、归属与冲突，随后按奖励顺序写旗标并将 `state = 'claimed'` 放在最后，写完不再调用 `completion`／`tracker`／`read()`，直接返回 `state: 'claimed'` 的视图快照；`complete`／`claim`／`track` 共享同步非持久重入锁 `questMutating`（`finally` 释放）。`tracking` 存在时，各任务共用同一个当前追踪 ID 旗标；`track` 写入自己的 ID（输入经深拷贝传入 `tracker.select`），缺此字段的任务明确报不支持追踪。

## 商店与购买

商品条目 `{ name,description?,price,grant,stock? }`：

- `price` 是非空 `[{ flag,count }]`，每项消耗为正安全整数，货币旗标不重复；缺价格不当免费商品。
- `grant` 是交付数量旗标，缺省 0，每次购买一件。
- `stock` 是可选余量旗标，缺省不限量且不写余量；写有余量为零即拒绝购买。

`vendor:shop`（trusted）提供 `list()`、`read(id)`、`purchase(id)`。`vendor:resolve-price`（trusted）以 `{ product,price }` 求得 `{ price }`，默认原样返回声明价格，不计算折扣或活动。

购买先核对全部货币余额、可选余量、交付上限、写入旗标互不相同及其所有者，再经预先算好的 `set` 一次提交货币扣减、可选余量减一与交付加一。任何检查、价格机制或数量异常都不写旗标、不发通知。成功广播 `vendor:on-purchase { product,price,remaining?,granted:1 }`；同一调用只交付一次。

## 独立页面

经 `ui:screen@1` 分别登记 `core:gallery`、`core:quests`、`core:shop`，参数均为 `{}`。页面使用普通 DOM，不建 Stage 场景，不新增依赖；按钮支持焦点与键盘，结果区域使用 `aria-live`。图鉴应用布局实现并监听容器尺寸，撤下时停止监听、释放图标与迟到文本；任务按 pending／completed／claimed 切换完成、领取和追踪按钮，声明 `rewards` 时渲染「配置奖励」列表（`<ul data-skin="collection.quests.rewards">`，属 `list` 类型并沿用 Q87 不接受 `position`），且通过分离 `claimNotice` 与 `claimNoticePendingClear` 在刷新失败时保留 `已领取：<id>；刷新视图失败：...`；商店展示价格、持有数、余量和购买一件按钮。

`state:flags.subscribe` 把同一轮的多次变化合并成一次重画，撤下时退订。「返回」只退栈，不清长期旗标。本批不新增剧本指令或主页快捷入口。

## 验证

- `test/contract/collection.test.ts`：真实装载与撤层、图鉴幂等、任务状态、价格机制、异常不写、实现回落、购买及 Save 写入读回。
- `test/ui/collection-screen.test.ts`：真实 DOM 与键盘、图标、尺寸监听、旗标订阅、迟到回调和三个页面的根插件登记。

相关测试使用原创合成数据。构建、网页／宿主契约与真实宿主分别记录；只有对应双端契约通过，才将本范围标为已完成。

2026-11-07 验收：完整回归 1266 项通过、82 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 443 项通过、2 项跳过，含 Collection 与真实存档往返；类型检查与两端原生构建通过。本页所述范围已完成，Phase 3 整体仍为实现中。

2026-12-02（doc-v1.146.0／Q122）验收：`pnpm run typecheck && pnpm test --maxWorkers=4`（Node + Web Chromium）通过 270 文件 / 跳过 11 文件（1810 通过 / 191 跳过，0 失败）；`pnpm run test:tauri:linux` 通过 711 项 / 跳过 17 项（共 728 项，0 失败、0 未处理异常）；`pnpm run build:debug && pnpm run build:editor` 通过（`dist/rpm.json` 15 插件不含 `author`，`manifestHash` 为 `sha256:a45772cbf1d1e7ededc68af30780c654023ad95baa3e1cb4ff69c0081c1afb9c`；`dist-editor/rpm.json` 16 插件含 `author`）；Windows 11（WebView2 `Edg/158.0.0.0`）、Android 14 `x86_64`（API 34，`Chrome/113.0.5672.136`）与 macOS 15.8.3 `x86_64`（`24H241`，`WebKit 20621`）三端调试构建均通过 Game 冒烟及 `collection`（7）、`save-indexeddb`（6）、`save-auto-quick`（9）共 22 项共享原生契约（各端均 22 通过 / 0 跳过 / 0 失败 / 0 未处理异常）。
