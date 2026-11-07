# Collection（图鉴·任务·商店）

依据设计文稿 §18 Collection、§27 Phase 3 与附录 D Q114（doc-v1.108.0）。契约版本 `collection@1`。三个公共 registry 是 `archive:entries`、`quest:definitions`、`vendor:items`，长期进度只写条目显式给出的旗标，沿用 Save 的既有归属。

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

任务条目 `{ title,description?,when,state,tracking? }`。状态旗标只取 `pending`／`completed`／`claimed`，缺省 pending。pending 且条件满足时才完成；completed 才可领取，claimed 不重复执行；本批不发奖励。`tracking` 存在时，各任务共用同一个当前追踪 ID 旗标；`track` 写入自己的 ID，缺此字段的任务明确报不支持追踪。

## 商店与购买

商品条目 `{ name,description?,price,grant,stock? }`：

- `price` 是非空 `[{ flag,count }]`，每项消耗为正安全整数，货币旗标不重复；缺价格不当免费商品。
- `grant` 是交付数量旗标，缺省 0，每次购买一件。
- `stock` 是可选余量旗标，缺省不限量且不写余量；写有余量为零即拒绝购买。

`vendor:shop`（trusted）提供 `list()`、`read(id)`、`purchase(id)`。`vendor:resolve-price`（trusted）以 `{ product,price }` 求得 `{ price }`，默认原样返回声明价格，不计算折扣或活动。

购买先核对全部货币余额、可选余量、交付上限、写入旗标互不相同及其所有者，再经预先算好的 `set` 一次提交货币扣减、可选余量减一与交付加一。任何检查、价格机制或数量异常都不写旗标、不发通知。成功广播 `vendor:on-purchase { product,price,remaining?,granted:1 }`；同一调用只交付一次。

## 独立页面

经 `ui:screen@1` 分别登记 `core:gallery`、`core:quests`、`core:shop`，参数均为 `{}`。页面使用普通 DOM，不建 Stage 场景，不新增依赖；按钮支持焦点与键盘，结果区域使用 `aria-live`。图鉴应用布局实现并监听容器尺寸，撤下时停止监听、释放图标与迟到文本；任务按 pending／completed／claimed 切换完成、领取和追踪按钮；商店展示价格、持有数、余量和购买一件按钮。

`state:flags.subscribe` 把同一轮的多次变化合并成一次重画，撤下时退订。「返回」只退栈，不清长期旗标。本批不新增剧本指令、主页快捷入口或奖励协议。

## 验证

- `test/contract/collection.test.ts`：真实装载与撤层、图鉴幂等、任务状态、价格机制、异常不写、实现回落、购买及 Save 写入读回。
- `test/ui/collection-screen.test.ts`：真实 DOM 与键盘、图标、尺寸监听、旗标订阅、迟到回调和三个页面的根插件登记。

相关测试使用原创合成数据。构建、网页／宿主契约与真实宿主分别记录；只有对应双端契约通过，才将本范围标为已完成。

2026-11-07 验收：完整回归 1266 项通过、82 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 443 项通过、2 项跳过，含 Collection 与真实存档往返；类型检查与两端原生构建通过。本页所述范围已完成，Phase 3 整体仍为实现中。
