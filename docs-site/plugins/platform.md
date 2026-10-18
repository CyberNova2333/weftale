---
title: Platform（平台）
description: Platform 大插件 platform@1：宿主抽象、后端选择、包内地址重定向与界面层接口。
---

# Platform（平台）

| 项 | 内容 |
| :--- | :--- |
| 契约版本 | `platform@1` |
| 当前状态 | 实现中 |
| 源码目录 | `src/core/platform/` |
| 页面定位 | 宿主抽象与界面层参考：后端如何被选择、资源地址如何重定向、界面如何登记与导航 |

Platform 把「网页」与「Tauri 宿主」的差异收在一个抽象后面，并把外壳的界面层接口登记为大插件契约的一部分。它只记录状态与分发请求，画界面仍归外壳。

## 职责

**负责**：

- 宿主抽象：平台宿主信息、能力表、实现位选择、播放区句柄。
- 包内逻辑地址重定向：在 Asset 解析段内调整 `pack` 来源。
- 界面层：界面条目登记与选择、导航栈、皮肤 registry。
- 外壳请求：把「打开存档／菜单／历史／设置」作为通知发出，不回调、不直接调用外壳函数。

**不负责**：

- 不判断 Tauri、操作系统或浏览器类型；运行环境只在 boot 判断一次，由 `PlatformConfig.host` 传入对应实现。
- 不绘制界面、不实现模态层、不持有用户设置。
- 不实现输入路由、性能分级、无障碍与离线模式；这些属于后续阶段，未在当前根契约中预留空服务。
- 不读取资源字节；资源读取仍由 Kernel 与 Asset 完成。

## 对外接口

### 服务

| 名称 | policy | 说明 |
| :--- | :---: | :--- |
| `platform:host` | `closed` | `info()` 查询宿主快照；`select(name)` 选择后续装载使用的后端；`surface()` 只读返回外壳播放区；`language()` 返回界面语言；`fonts()`（可选）安装章节字体；`resolveAssetUrl({ vpath, as, source })` 执行包内地址重定向，默认原样返回 |
| `ui:navigator` | `trusted` | `open(name, params?)` 压栈；`back()` 弹栈，栈底返回 `false`；`current()`；`subscribe(listener)` |

### 机制插槽

| 名称 | policy | 说明 |
| :--- | :---: | :--- |
| `platform:resolve-asset-url` | `trusted` | 输入 `{ vpath, as, source }`，输出包内来源 `{ scheme: 'pack', unit, version, path }`；目标由 Asset 按本次解析快照核对 |

### 通知

| 名称 | 载荷 | 触发时机 |
| :--- | :--- | :--- |
| `platform:on-capability-change` | 与 `info()` 相同 | 生效后端变化，包括直接操作实现位、自动选中、撤销登记与单元卸载 |
| `platform:on-ui-request` | `{ view: 'save' \| 'menu' \| 'history' \| 'settings' }` | 渲染器请求外壳打开对应界面；不携带回调，返回值不影响剧本 |
| `platform:on-asset-url-change` | 无 | 重定向插槽的钩子登记、撤销，或生效宿主后端切换 |
| `ui:on-navigate` | `{ from?, to }` | 导航栈每次变化；只广播事实 |

### 实现位与 registry

| 名称 | 类别 | policy | 基数／默认 | 说明 |
| :--- | :--- | :---: | :--- | :--- |
| `host:backend@1` | 实现位 | `public` | `single`／`builtin` | boot 选定的宿主后端以固定名 `builtin` 作为内置条目；网页与 Tauri 各自一份，名字相同；卸载回落 `fallback` |
| `ui:screen@1` | 实现位 | `public` | `multi`／— | 条目 `{ screen, render(container, { params, navigate, back }) }`，以自己的实现名登记、声明所充当的界面名；卸载置空 |
| `ui:skins` | registry | `public` | — | 条目 `{ name, tokens?, slices? }`；两份文件须为 `assets/<ns>/skin/` 下的 `.json`，至少一项 |

## 关键语义

### 宿主信息与后端选择

`info()` 返回独立快照：

```ts
{
  backend: string,
  tier: 'web' | 'tauri-desktop' | 'tauri-mobile',
  capabilities: Array<{
    name: string,
    sensitivity: 'T1' | 'T2' | 'T3',
    available: boolean
  }>
}
```

调用方修改返回的数组或能力描述不会影响宿主原始能力表。能力不可用只表示事实，不表示宿主提供了替代实现。

选择顺序目前为：

1. 显式调用 `select(name)` 选中的条目；
2. 匹配宿主档的最早登记条目；
3. 默认条目。

`select(undefined)` 清除显式选择；未知名称抛出 `SlotError`，现有选择保留。场景声明与选择持久化尚未接入。重复选择同一生效后端不重复广播；卸载未选中的条目不改变当前后端；选中条目卸载时回落 `builtin` 并广播。

### 装载期间的后端固定

Kernel 每次调用 `load` 时通过 Cordis 读取 `host:backend@1` 的当前条目，并在读取来源前固定该后端。本次准入、裁决后的重新判定、能力创建与模块执行都使用同一对象，分发包中的各单元也沿用本次选择。中途切换或撤销后端登记不改变这次装载；后续装载使用新的当前后端，已装载单元保留原有能力对象。

宿主条目由 `HostBackend` 定义：

| 成员 | 作用 |
| :--- | :--- |
| `name`、`tier` | 实现名称与宿主档 |
| `capabilities()` | 返回 `{ name, sensitivity, available }[]` |
| `createCap(name, unit)` | 为获准单元创建能力对象；具体契约由能力自身定义 |
| `importModule(code, label)` | 执行已通过装载管线核验的 ESM，返回模块导出 |
| `language()` | 返回界面语言标签；读取失败或为空时返回 `und` |
| `fonts()`（可选） | 提供章节字体安装能力；缺失时 Text 跳过子集字体并继续使用原字体 |

网页与 Tauri 的差异实现分别在 `src/host/web/` 与 `src/host/tauri/`。`info().capabilities` 报告 `src/host/shared/capabilities.ts` 声明的三项：`caps:raw-bytes`（可用）、`caps:fs-read`（可用，仅隔离环境）与 `caps:net-fetch`（不可用）。当前不向普通单元交出能力对象，`createCap` 一律报错；模块执行分别使用 blob URL 与原生自定义协议。

界面语言与字体安装是宿主适配层提供的普通查询和可选能力；核心层不直接读取 `navigator` 或 `document.fonts`。宿主无法报告语言时统一使用 `und`，没有字体安装能力时由 Text 发出提示并保留原字体。

### 包内地址重定向

执行位置固定在 Asset 五段管线的 ① 解析段：

1. Asset 先经 `asset:resolve-path` 与 `asset:resolve-source-order` 得出排好序的候选来源；
2. 对每个 `pack` 候选经 `platform:host.resolveAssetUrl` 重定向；
3. 此后不再回看来源栈。

重定向目标可以是本次解析快照中任一已装载资源包的文件。包不在快照、版本不符、路径不合法或文件不存在，一律以 `redirect-invalid` 报错，不静默改读其他文件。

`asset:acquire`、`asset:exists`、`asset:fingerprint` 使用同一重定向；`asset:list` 仍枚举实际包内路径，不凭空生成别名。缓存键使用重定向后的实际目标；来源包或目标包卸载即令相关逻辑路径失效。Asset 收到 `platform:on-asset-url-change` 后保守清空资源缓存，并对已缓存路径发 `asset:on-invalidate`。

### 界面层

界面名与指令名写法相同，都是 `<ns>:<名>`。同一界面名下可以有多个条目，按「注册＋选择」决定生效者：

- 用户为该界面选过的条目优先；
- 其次是内置条目；
- 没有内置条目的新界面取最早登记的条目；
- 插件登记条目不会自动替换内置界面；所选条目卸载时回落内置条目，再选已卸载的条目报错。

`screens.ts` 另提供 `candidates(screen)`（按登记先后列出全部条目，供设置界面展示）与 `choose(screen, name)`（记录用户选择，传 `undefined` 清除）。选择的长期保存由外壳负责，启动时再设回。数据包声明作为选择优先级的来源尚无登记方式，未实现。

导航语义：

- `open` 只接受已有条目的界面；参数须为对象，按结构化克隆复制后逐层冻结，不能克隆的值报错且栈不变；
- `back()` 在栈底返回 `false`；
- 每次栈变化广播 `ui:on-navigate`，载荷只含 `{ from?, to }`。

### 皮肤

皮肤两份文件都是 `assets/<ns>/skin/` 下的 `.json`，逐项校验，不合格的项列入 `rejected`，合格部分照常可用：

| 文件 | 内容 | 校验要点 |
| :--- | :--- | :--- |
| `tokens.json` | 设计变量的扁平表 | 只收白名单变量名（外壳与内置界面已有的颜色变量，不含字体族）；值只收 `#rgb`、`#rrggbb`、`#rrggbbaa`、`rgb()`、`rgba()`；含 `url(`、`var(`、`;`、`}` 等写法一律拒绝 |
| `slices.json` | 「皮肤名 → `{ image, slice, repeat? }`」 | `image` 须在 `assets/<ns>/skin/` 下；`slice` 为上、右、下、左 4 个 0–1024 整数；`repeat` 只取 `stretch`（默认）或 `round` |

皮肤名按控件逐个拆分，写作 `<界面>.<控件>[:<状态>]`，状态取 `hover`、`pressed`、`disabled`、`active`、`checked`、`playing`。查找逐级回退，例如 `dialog.tool.auto:active` → `dialog.tool.auto` → `dialog.tool`。

## 当前实现范围

**已完成**：

- 宿主抽象双端骨架、能力快照、实现位选择与回落通知、宿主切换联动。
- `platform:resolve-asset-url` 与 Asset 的重定向、缓存失效衔接。
- `ui:screen@1`、`ui:navigator`、`ui:skins` 的登记、选择、导航与校验逻辑；相关单元与契约用例已覆盖。

**实现中／未完成**：

- 外壳尚未改用导航栈与皮肤；由导航栈驱动的界面容器尚未接入。
- 外壳尚未读取 `ui:skins`、应用变量与九宫格、给控件标皮肤名。
- 输入路由、性能档、无障碍与离线状态未交付。
- 场景声明、选择持久化与数据包声明选择优先级未实现。

## 相关链接

- [插槽与实现位](/concepts/slots)
- [policy 与写边](/concepts/policy-and-writes)
- [装载管线与 guard](/architecture/loader-guard)
- [网页与 Tauri](/architecture/platform)
- [资源管线](/architecture/asset)
- [Kernel（内核）](/plugins/kernel)
- [Asset（资源）](/plugins/asset)
