---
title: Collection 大插件
description: 图鉴、任务、商店、显式进度旗标、独立页面与购买事务。
---

# Collection（图鉴·任务·商店）

Collection 提供图鉴解锁、任务完成与领取、商品购买及三个独立页面。它的长期状态来自数据条目显式声明的旗标，继续使用现有 Save 归属，不另建集合专用存档协议。

契约版本为 `collection@1`，源码位于 `src/core/collection/`。

## 接口

| 名称 | 类型 | policy | 用途 |
| --- | --- | --- | --- |
| `archive:gallery` | 服务 | `trusted` | 读取图鉴并执行解锁 |
| `gallery:layout@1` | 实现位（single） | `public` | 按容器宽度与条目数计算图鉴列数，内置 `builtin`，卸载回落 |
| `quest:registry` | 服务 | `trusted` | 查询、完成、领取与追踪任务 |
| `quest:resolve-completion` | 机制插槽 | `trusted` | 求任务的完成条件 |
| `quest:on-complete` | 通知 | — | 首次实际完成任务时广播 |
| `quest:tracker@1` | 实现位（single） | `public` | 解析当前追踪 ID；内置 `builtin`，卸载回落 |
| `vendor:shop` | 服务 | `trusted` | 查询商品、读取价格与购买一件 |
| `vendor:resolve-price` | 机制插槽 | `trusted` | 求商品的实际价格 |
| `vendor:on-purchase` | 通知 | — | 购买成功并提交后广播 |

公共 registry 为 `archive:entries`、`quest:definitions`、`vendor:items`，分别保存图鉴内容、任务定义与商品定义。条目 ID 由数据包路径决定，不在正文重复写 ID。

## 共同的进度边界

进度旗标沿用 `state:flags` 的名称、保留命名空间和已装载所有者约束。数量是非负安全整数，消耗是正安全整数；一次操作的写入旗标必须互不相同。读取结果给独立副本，缺失条目、引用和坏值明确报错。

`state:flags` 没有通用事务接口。服务在写入前核完全部数值、范围、余额和所有者，预先计算全部 `set` 值后逐项提交，不通过其他存储或临时变量模拟交易。页面关闭、数据撤层和插件撤销都不清除长期旗标，Save 按既有规则保存和恢复这些值。

条件复用共享的 `evaluateCondition`，不会在插件之间直接 import 实现模块。

## 图鉴

`archive:entries` 条目：

```ts
{
  title: IrText
  description?: IrText
  presentation?: string // Explore 表现条目的稳定 ID
  unlocked: string      // 布尔旗标，缺省 false
  when?: Condition      // 解锁条件；缺省允许
}
```

`archive:gallery.list()` 返回 `{ id, title, description?, presentation?, unlocked, available }[]`。`available` 为 `unlocked || evaluate(when)`。已经解锁的事实不会因后续条件变化而撤销。

`unlock(id)` 只在 `available` 时把解锁旗标写为 `true`，返回 `{ id, unlocked: true, changed }`。重复解锁不重复写入，也不重复执行操作；不可解锁时明确报错。本期没有额外图鉴解锁通知，页面通过旗标订阅刷新。

`gallery:layout@1` 条目提供 `layout({ width, count }) → { columns }`。内置实现返回 `max(1, min(count, floor(width / 240)))`，空列表固定一列；240 是本框架的界面基准，不是外部内容规则。输出必须是正整数且不超过非空条目数。页面按容器尺寸重算，撤下时停止监听。

图鉴 `presentation` 指向 Explore 的表现条目。界面读取该条目的 `icon` 并经 Asset 取用；缺失时明确显示不可用，不自动换用其他图片。撤下时释放图标显示地址。

## 任务与追踪

`quest:definitions` 条目：

```ts
{
  title: IrText
  description?: IrText
  when: Condition
  state: string       // pending / completed / claimed 字符串旗标
  tracking?: string   // 可选的当前追踪 ID 旗标
  rewards?: { flag: string; count: number }[] // 可选静态奖励配置列表
}
```

`quest:registry` 提供 `list()`、`read(id)`、`complete(id)`、`claim(id)`、`track(id)`。视图为 `{ id, title, description?, state, eligible, tracked }`。

- `complete` 仅在 pending 且 `eligible` 时写入 `completed`，并广播 `quest:on-complete { quest }`。重复完成不重复通知。
- `claim` 把 `completed` 改成 `claimed`，并按可选的 `rewards` 发放奖励。pending 不可领取，已领取不重复执行；未声明 `rewards` 的任务维持旧行为（不发奖励），声明 `rewards` 时须为非空密集数组且不与自身或其它任务的 `state`／`tracking` 冲突，领取时依次预检余额／归属／冲突、只读复核定义未被篡改、按顺序发放静态奖励旗标并在最后写入 `state = 'claimed'`（共享重入锁并在刷新视图失败时保留领取结果提示）。
- `track` 要求条目声明 `tracking`，把当前追踪 ID 写成该任务 ID。没有此字段即明确报不支持追踪，不另造隐式状态。
- `quest:resolve-completion` 输入 `{ quest, state, when }`，输出 `{ eligible }`，默认用共享条件求值器，输出必须是布尔值；异常或非法输出不写任务旗标。

`quest:tracker@1` 条目提供 `select({ quests, current }) → string | undefined`。内置只保留仍然存在的当前任务 ID，不自动改选第一项。输出须为候选之一或 `undefined`。各任务共用同一个追踪旗标，避免不同条目互相覆盖追踪状态。

## 商品与购买

`vendor:items` 条目：

```ts
{
  name: IrText
  description?: IrText
  price: { flag: string; count: number }[]
  grant: string
  stock?: string
}
```

`price` 必须非空，每项 `count` 为正安全整数，货币旗标不重复；缺字段不解释为免费。`grant` 是交付物品数量旗标，缺省 0，每次购买交付一件。`stock` 是可选余量旗标，缺省不限量且不写余量。

`vendor:shop` 提供 `list()`、`read(id)`、`purchase(id)`。商品视图包含 `{ id, name, description?, price, owned, remaining? }`，其中 `owned` 是交付旗标值，`remaining` 只在声明 `stock` 时存在。

每次 `purchase` 执行以下顺序：

1. 经 `vendor:resolve-price` 以 `{ product, price }` 求得 `{ price }` 并完整校验。默认原样返回声明价格，不计算折扣、活动日程或兑换。
2. 核对货币余额、可选余量、交付后数量、相关写入旗标互不相同及其所有者。
3. 任一余额不足、余量为零、数量越界、机制异常或非法输出，都不写旗标、不发通知。
4. 全部通过后一次提交：各货币减去实际价格，`stock` 存在时减一，`grant` 增加一。
5. 成功后广播 `vendor:on-purchase { product, price, remaining?, granted: 1 }`，返回同形独立副本。同一调用只交付一次，不从通知反推余额。

## 三个独立页面

| 页面 | 参数 | 内容 |
| --- | --- | --- |
| `core:gallery` | `{}` | 图鉴、解锁状态、可用时的解锁按钮、实际列数 |
| `core:quests` | `{}` | 条件与任务状态、完成、领取（含可选静态奖励列表）、追踪按钮 |
| `core:shop` | `{}` | 商品价格、持有数、余量与购买一件按钮 |

按钮具有可读标签，支持焦点和键盘操作；结果区域使用 `aria-live`，错误明确显示。页面订阅 `state:flags`，把同一轮多次变化合并成一次重画；撤下时退订、释放图标和尺寸监听，迟到文本不写旧界面。

「返回」只退栈，不清除进度。扩展通过 `ui:navigator.open` 打开页面。本期不新增剧本指令、主页快捷入口、奖励协议或 Stage 场景。

## 验证

- `test/contract/collection.test.ts`：真实装载与撤层、图鉴幂等、任务状态、价格机制、异常不写、实现回落、购买及真实 Save 写入读回。
- `test/ui/collection-screen.test.ts`：真实 DOM、键盘、图标、尺寸监听、旗标订阅、迟到回调和三个页面的根插件登记。

2026-12-02 补充验收：随任务静态奖励分发支持上线，Node + Web（Chromium）完整测试 270 文件通过 / 11 文件跳过（`1810 passed | 191 skipped`，0 失败），Linux WebKitGTK `711 passed / 17 skipped`，Windows 11、Android 14 与 macOS 15.8.3 三端独立包均通过 Game 冒烟及 `collection`（7）、`save-indexeddb`（6）、`save-auto-quick`（9）共 22 项共享原生契约。

当前状态：已完成（本页所述图鉴、任务及可选静态奖励发放、商店与购买事务范围）。通用物品兑换需另行登记；活动日程、联机商城和扭蛋天井兑换参见 [Online](/plugins/online) 与[当前状态与测试](/phases/status)。

## 相关页面

- [大插件总表](/plugins/)
- [Explore 大插件](/plugins/explore)
- [Growth 大插件](/plugins/growth)
- [Save 大插件](/plugins/save)
- [Phase 3 玩法与内容](/phases/phase-3)
- [插槽与实现位](/concepts/slots)
