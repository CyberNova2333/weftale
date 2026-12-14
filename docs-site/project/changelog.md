---
title: 更新记录
description: 项目与文档站的公开更新记录，按日期倒序，只列可核对的变化与测试结果。
---

# 更新记录

本页只记录公开可核对的变化：文档站内容、实现状态、已合并的修复与已完成的测试。项目当前不按语义化版本号发布，记录以日期为序；不列内部编号、提交哈希或未公开的审计材料。

## 2026-12-14

### 战斗单精度无被动编成横纵贯通（`pierce` `row`／`column`）零至三目标普通攻击

- 为 `Battle` 显式单精度公式（`binary32-basic`）与标量输入 `Binary32ScalarInput` 补齐无开战暴击与防守被动（全部单位 `passives` 与 `statuses` 均为空、无属性 `none` 且单格站位）编成的横向／纵向贯通（`pierce` `direction: 'row' | 'column'`）零至三目标普通攻击：按 `current.target` 所在行或列收集全部在场（`hp > 0`）敌对目标并严格按核心格（`0..8`）升序结算，顺序执行单精度卡系数与站位倍率（`piercePosition > 1` 时单步相乘），并在同一击内共享唯一 `mulberry32` 随机游标（低值补抽顺移后续目标）。带任意被动或状态的编成继续保持纯聚能单目标校验并拒绝 `pierce` 卡与贯通攻击；斜向／反斜向贯通、`piercePosition < 1` 与多格单位仍在取数前拒绝，空目标完整校验贯通规则表且不消耗随机数。
- 新增 `battle-binary32-pierce.test.ts` 与 `battle-binary32-pierce-host.test.ts` 覆盖 0–3 目标、乱序名册按格序结算、跳过同线已倒下成员、位置 `0`–`2` 与组合 `0`–`3`、低尾顺移、推演中点、真实宿主混编多回合／AUTO 重播／回合内击倒改打及越界原子回滚，并扩展 `test/unit/battle-binary32-basic.test.ts` 与双语文档、代码地图。
- 独立干净工作区实测：类型检查通过；独立全量回归 `3,272 passed / 203 skipped`（323 文件通过／11 跳过，0 失败）；公开聚焦在 Node 通过 9 文件 212 项（82 单测＋130 契约）、系统 Edge 通过 8 份契约 130 项，原样参照对照各通过 10 项；四端原生 WebView（Linux WebKitGTK、Android 14 `-read-only` 模拟器 System WebView 113、Windows 11 WebView2 158、macOS 15.8.3 WKWebView）定向专项各通过 140 项（均 0 跳过、0 失败）。

## 2026-12-07

### 战斗单精度十一至十四人全部分队收口（闭合二至十四人单目标暴击与防守）

- `Battle` 显式单精度公式（`binary32-basic`）将带开战暴击或一次性防守被动的合法分队上限扩展至十四人全部分队（补齐十一至十四人 `5v6`、`4v7`、`3v8`、`2v9`、`5v7`、`4v8`、`3v9`、`5v8`、`4v9` 与 `5v9`，闭合我方 1–5 人、敌方 1–9 人范围内全部 45 种合法编成），覆盖交替出手、全员守方及九敌满格旁观者换位、末位已倒下成员空目标校验、超五人及十五人编成在取数前拒绝及原子回滚；多目标与多格攻击仍在受支持范围之外。
- 独立干净工作区实测：`pnpm run typecheck` 通过；独立全量回归 `3,095 passed / 201 skipped`（311 文件通过／11 跳过，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 350 项（合计 700 项）、逐击样本对照各通过 1,194 项（合计 2,388 项）；Linux WebKitGTK 原生专项通过 1,660 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 1,544 项（均 0 跳过、0 失败）。

## 2026-12-06

### 战斗单精度十人五种合法分队单目标暴击与防守扩展

- `Battle` 显式单精度公式（`binary32-basic`）将带开战暴击或一次性防守被动的合法分队上限扩展至二至十人全部分队（补齐十人 `5v5`、`4v6`、`3v7`、`2v8` 与 `1v9`，遵守我方 1–5 人、敌方 1–9 人限额），覆盖交替出手、全员及唯一守方连击、第十名已倒下成员空目标校验、临界概率、名册逆序与超界编成拒绝及原子回滚；十一人及以上带效果编成、多目标与多格攻击仍在受支持范围之外。
- 独立干净工作区实测：`pnpm run typecheck` 通过；独立全量回归 `2,933 passed / 201 skipped`（311 文件通过／11 跳过，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 269 项（合计 538 项）、逐击样本对照各通过 601 项（合计 1,202 项）；Linux WebKitGTK 原生专项通过 986 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 870 项（均 0 跳过、0 失败）。

### 战斗单精度九人五种合法分队单目标暴击与防守扩展

- `Battle` 显式单精度公式（`binary32-basic`）将带开战暴击或一次性防守被动的合法分队上限扩展至二至九人全部分队（补齐九人 `5v4`、`4v5`、`3v6`、`2v7` 与 `1v8`，遵守我方 1–5 人、敌方 1–9 人限额），覆盖交替出手、全员及唯一守方连击、第九名已倒下成员空目标校验、临界概率、名册逆序与超界编成拒绝及原子回滚；十人及以上带效果编成、多目标与多格攻击仍在受支持范围之外。
- 独立干净工作区实测：`pnpm run typecheck` 通过；独立全量回归 `2,853 passed / 201 skipped`（311 文件通过／11 跳过，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 229 项（合计 458 项）、逐击样本对照各通过 563 项（合计 1,126 项）；Linux WebKitGTK 原生专项通过 908 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 792 项（均 0 跳过、0 失败）。
- 连带修正中英文状态页既有表格中的 `src/core/battle/pack/binary32-basic.ts` 路径写法。

### 战斗单精度八人一对七与二对六收口、后量子离线测试证书与全站文档同步

- `Battle` 显式单精度公式（`binary32-basic`）将带开战暴击或一次性防守被动的合法分队上限扩展至二至八人全部分队（配合我方 1–5 人、敌方 1–9 人限额，补齐八人一对七与二对六），覆盖交替出手、唯一守方连击、空目标倒下成员校验及超界编成拒绝与原子回滚；九人及以上带效果编成、多目标与多格攻击仍在受支持范围之外。
- 独立干净工作区实测：`pnpm run typecheck` 通过；独立全量回归 `2,771 passed / 201 skipped`（311 文件通过／11 跳过，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 188 项、逐击样本对照各通过 245 项；Linux WebKitGTK 专项通过 549 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 433 项（均 0 跳过、0 失败）。
- 更新安全护栏混合密钥签名检查流程，并将 `test/host/offline-web.mjs` 双源离线测试服务器迁移至 `ML-DSA-65` 临时证书与 `TLSv1.3 + X25519MLKEM768` 密钥交换，在真实浏览器通过 6/6 断网冷启动、信任页批准与版本回退／升级验收。
- 校准 8 张交互式架构图、双语架构／概念／阶段／插件说明页与 `meta.json`，并在全站双语文档完成多轮增量审校与 Playwright 双视口实测后推进内容审校基线。

## 2026-12-04

### 官方签名清单后量子根轮换、Web 三入口许可告知与五至八人单目标暴击扩展

- 随受信客户端更新轮换官方签名清单信任根并迁移至后量子签名（内嵌第 2 版 SLH-DSA 清单并保留上一根本地过渡快照）；作者工坊与根签名工具默认采用 `ML-DSA-65`、离线托底采用 `SLH-DSA-SHA2-192s` 并拒绝新签 Ed25519（保留历史 Ed25519 只读验签兼容）；运行时依赖引入 `@noble/post-quantum`。
- 为运行时、编辑器与独立信任页三个 Web 发行入口及其对应源码导出补齐实际打包 npm 依赖的版权与许可原文告知，对齐中英文文档的 CC BY-SA 4.0 原创文档授权范围。
- 战斗 `binary32-basic` 分批扩展至四人至七人各合法分队以及八人四对四、三对五、五对三的单目标暴击与一次性防守，完成分批原生契约与对照验收；多回合与同种子重播 AUTO 契约改为单 worker 顺序校验后全量回归达 `2,733 passed / 201 skipped`。
- 统一公共静态托管双源网页预览入口模板，并补齐慢链路分块回收、准备阶段错误归因以及版本查询／注册／激活的既有期限边界。

## 2026-12-03

### 受控方法装载生命周期、可吸附积木工作区与单精度伤害公式首批落地

- `Kernel` 为受控服务方法绑定原装载实例与真实作用域（入口、等待裁决后与审计后复核，卸载与销毁精确撤销而不影响同 ID 后继），并将标准 `register`／`hook` 升级为 check／commit 两阶段按实际写入精确配对审计与释放（Node + 浏览器全量 `1,960 → 2,386 passed`；Linux WebKitGTK `755 → 911 passed`；双源网页 release 断网冷启动验收 6/6 通过）。
- `Author` 创作工作台补齐分类积木库、可吸附脚本插槽工作区与实时节点预览，支持鼠标、触控（390 像素浏览器触控通过 4 项）与键盘放置及递归条件编辑，保持同一 IR 与校验边界（Node + 浏览器 `2,186 passed / 201 skipped`，Linux `818 / 17`）。
- `Battle` 新增显式可选单精度实现 `binary32-basic`，先后落地无被动全编成（我方 1–5、敌方 1–9）、每击失效目标归一化，以及一对一／一对二／二对一单目标暴击、一次性防守、换目标独立防守、低伤害重抽与伤害上限叠加，完成 Node、系统 Edge 与四端原生 WebView 分批验收。

### 自动变体与本次翻译会话

- Asset 支持可选 `.variants.json` 旁文件，按交付形态、精确语言与现有性能档位选择候选，显式变体优先。规则与缺失候选参与缓存身份和失效依赖。
- 翻译默认保存离线目录，也可选择「仅本次会话」。内存产物经普通取证、准入与信任确认逐包装载；结束会话、换输入、整次重试或卸载翻译器时先撤销使用再释放来源，保护同 ID 的外部重装记录。
- 修复看板工序卡片高度限制导致的重叠；覆盖准备／取证／信任期间取消、参数冻结、目录计量与同步通知重入，保留独立信任请求的既有协议边界。
- 类型检查通过；Node＋浏览器全量 `1920 passed / 194 skipped`；真实 Linux Tauri WebKitGTK `736 passed / 17 skipped`，新增两组共 20 项契约全部执行通过；看板浏览器 UI 16 项通过。其他平台与物理设备未在本次重验。

## 2026-12-02

### 三引擎不可变版本作用域 Service Worker 可行性验证

- 新增独立无害实验夹具 `test/research/sw-scoped-feasibility/`（`scope_probe.py`、`README.md`）与工作流 `.github/workflows/sw-scoped-feasibility.yml`，验证纯静态托管无自定义响应头场景下的不可变版本作用域 Service Worker 隔离方案。
- 本机 Docker 容器（`mcr.microsoft.com/playwright/python:v1.57.0-noble`）与 GitHub Actions（Run 46874465800）三引擎实跑结果：`chromium 143.0.7499.4` 12/12、`firefox 144.0.2` 12/12、`webkit 26.0` 12/12 PASS，强制校验 `X-Content-Type-Options: nosniff`、`unsafe-eval` 禁用 CSP、`frame-ancestors`、跨版本隔离、双源不可达与禁用 SW 显式拒入（范围仅限无害回环夹具，未涵盖完整应用冷启动与全局吊销）。

### 多图多章节整项目工作台、网页 release 回环源护栏与弃用实现位审计

- `Author` 落地 `src/core/author/project-pack.ts`（`createProjectWorkspace`、`readProjectBundle`）、`editor:doc` 只读项目查询（`projectSnapshot`、`listGraphs`、`listChapters`）及工作台面板（`src/shell/editor-project.ts`），支持多图跨图连线核验、章节排序与条件、媒体/多语言/皮肤合并打包、可选 Ed25519 已签名工坊命令插件（显式拒收 Mod 与节点钩子），以 `units/assets` → `units/plugins/<id>` → `units/data` 次序导出标准 `bundle`（无需修改运行时即可一次装载）并支持全项目同构试玩。Phase 6 `Author` 全部四批收口为**已完成**，严格只进 `dist-editor/`、`dist/` 保持零夹带。
- 网页 release 源解析新增回环与开发主机拦截（拒绝 `localhost`、`*.localhost`、`127.*`、`::1`、`0.0.0.0` 等进入发布构建）；实现位新增 `deprecated`、`replacedBy`、`deprecatedSince` 声明（纳入 RPM 清单哈希）与 N-1 兼容窗口非拒绝审计码 `AUDIT_DEPRECATED_SLOT`；加固信任页 `adv-trust-loaded` 抗竞态握手；Vite 配置拆分 Pixi 懒加载分包，消除构建警告与首屏预加载。
- 实测结论：`pnpm run typecheck` 通过；`pnpm test` 276 文件通过／11 跳过（`1831 passed | 192 skipped`，0 失败）；Linux WebKitGTK `716 passed / 17 skipped`；Windows 11 连续 5 次 Game 冷启动全绿且 Win11／Android 14／macOS 15.8.3 三端均通过 Editor／Game 冒烟与 5 份共享契约 31 通过／1 按条件跳过。

### Collection 任务可选静态奖励与 Save 自动／快速存档槽（`DB_VERSION = 5`）

- `Collection` 任务新增可选 `rewards?: { flag, count }[]` 静态奖励配置，领取前按序预检余额／归属／冲突、只读复核定义防篡改、顺序写奖励并将 `state = 'claimed'` 放最后，配合重入锁与 `<ul data-skin="collection.quests.rewards">` 列表覆盖；Node + Web 270 文件通过／11 跳过（`1810 passed | 191 skipped`），Linux `711 / 17`，Win11／Android 14／macOS 三端均通过 22/22 共享原生契约。
- `Save` 新增 `src/core/save/slots.ts`，IndexedDB 升至 `DB_VERSION = 5`（新增 `'autoSaveConfig'` 对象仓库），落地 10 轮转自动槽（`auto-01`–`auto-10`，进入场景与 `core:choice` 自动抓拍并做状态指纹去重，自动页签只读、不参与云同步，可作周目继承源但不可作继承目标）与 6 快速槽（`quick-01`–`quick-06`、`F5`/`F9`／工具栏快存快读）及设置页自动开关，通过 `onAutoQuickControl` 私有注入外壳；Node + Web `1805 passed | 191 skipped`，Linux `709 / 17`，Win11／Android 14／macOS 三端均通过实机闭环及 41/41 共享契约。

## 2026-12-01

### 全玩法控件级皮肤深化第 1+2 批、运营后台 `ops:console` 与匿名埋点 `telemetry:sink`

- 为 `core:explore`、`core:growth`、`core:gallery`/`quests`/`shop` 补齐 `data-skin` 控件级皮肤覆盖并修复高权重渐变按钮纯色覆写；在 `Author` 落地「皮肤资源包工作区」（`src/core/author/skin-pack.ts`），支持设计变量、PNG 贴图、九宫格切片、同源隔离 `<iframe>` 实时预览与双子单元 `bundle` 导出读回。合并回归 267 文件通过／11 跳过（`1786 passed | 189 skipped`），Linux `700 / 17`，Win11／Android 14 通过 7/7、macOS 6/1 跳过。
- 落地 `Author` 媒体工作区（多图与 WAV／OGG／MP3／M4A／FLAC／WebM 音频及读回续改）、仅进 `dist-editor/` 的 `ops:console`（6 类 Online-v1 配置校验导出、8 条 `/v1/ops/*` 端点、集中错误码、本地阻断禁区与敏感凭据）与默认关闭／零 PII 白名单／7 天 TTL 的 `telemetry:sink`／`telemetry:sink-impl@1`；回归 `1767 passed | 185 skipped`，Linux `695 / 16`，Win11／Android 14 各 25/25 通过、macOS 23/2 跳过；工作区语言包支持预览读回续改。

## 2026-11-26–11-28

### Author 创作工作台第 1–2 批（积木／代码编辑器、工坊与语言／图片资源包）

- 实现剧情积木与 IR JSON 代码双向编辑、`editor:doc` 草稿与正式导出边界、节点实时预览与完整试玩、扩展命令／节点钩子隔离、「我的积木」Ed25519 签名工坊、单图单章节剧情数据包导出、PNG 背景工作区与多语言文本工作区；通过浏览器与 Linux／Windows 11／Android 14／macOS 原生隔离实包验证。

## 2026-11-25

### 全仓稳定性与安全隔离加固

- 完成涵盖内核权限代理、`acgcore` 字体子集化、原生热更与回环安全、独立源 CSP／OPFS 清理、Platform 偏好写盘与重复触控拦截、Trust 队列、Online 域与支付隔离、Save 孤儿清理事务及界面并发锁的多模块审查与回归加固（Node + Edge 247 文件通过／10 跳过，`1679 passed | 146 skipped`）。

## 2026-11-24

### Phase 5 全四批收口：`Online`（账号、热更新、活动／邮件／社交、扭蛋与支付）

- 相继完成 Phase 5 第 1–4 批交付并标为**已完成**：开放 REST/JSON v1 协议（36 端点／32 错误码）、宿主持有凭据保险库与 17 条 `Callers::TrustFrame` 限定 `host.online.*` 路由、`account:auth`、`update:hotfix`（清单与归档双重禁改大插件／RPM 硬守卫与远程签名清单同步）、`liveops:schedule`/`mail`、`social:friends`/`profile`、受限鉴权代理 `host.online.authed`、`gacha:*`、`payment:*`（Rust 回环／独立信任源 HMAC-SHA256 回调核验、绝不改动单机 Save）及对应 UI；浏览器全量 `1569 passed | 142 skipped`（0 失败），Linux `590 / 12` 跳过，Win11／Android 14／macOS 均通过全部 24/24 共享契约。

## 2026-11-22–11-23

### Phase 4 平台适配与离线模式：多指手势、`input:scheme@1`、`host:backend@1`、手柄、减动效与性能分级

- 完成剧情标准手柄轮询、剧情键盘改键保存、六项剧情多指手势（双指轻点返回、双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP）、第三方输入方案实现位 `input:scheme@1`、宿主后端 `host:backend@1` 本机持久化与「宿主与平台」切换、舞台性能分级（中位数 40 ms 判定）与系统「减少动态效果」适配，以及网页与四端原生应用级离线模式（含独立信任页按钮防丢点击修复）。

## 2026-11-18

### Save 云存档宿主契约、离线同步队列、三路冲突裁决、跨端存档包互导与云端孤儿删除传播

- 落地 `save:cloud` 宿主服务契约（`status`／`conflicts`／`queue`／`pendingTombstones` 为 `read`／`public`／`async`；`syncNow`／`exportBundle`／`importBundle` 为 `write`／`ask-on-use`／`async`；`resolveConflict` 为 `admin`／`trusted`／`async`）、`save:on-sync` 与 `save:on-conflict` 通知，以及 `save:cloud@1` 单实现位（`trusted`、`single`、`onUnload: 'vacant'`，无内置远端账号后台，卸载后悬空）。
- IndexedDB 升至 `DB_VERSION = 4`，新增 `'syncMeta'`、`'syncQueue'`、`'syncConflicts'` 与 `'remoteTombstones'` 仓库，持久记录存档修订号、规范摘要与待推送操作；以基线修订号和内容摘要识别冲突，支持保留本地、采用远端或保留两份，并提供带 JCS + SHA-256 整体摘要校验的跨端 `SaveBundle`（`format: 1`、`bundle: 'weftale-save-bundle'`）导出与导入。
- 落地云同步下孤儿删除传播规则：`public` 块纯属单机派生缓存，绝不产生或同步云端删除墓碑；`closed` 槽位旗标块仅在用户显式勾选并二次确认剥离后才生成 `OrphanPurgeTombstone`；拉取远端 `closed` 墓碑遵守「已认领优先」（`claimed-wins`，本机已装载时自动忽略并保留旗标），本机同样未装载时转入 `pending-confirm` 并在 GC 清单展示「云端曾清理」提示与「忽略云端建议」操作（保持默认不勾选，绝不静默删档）；拉取远端槽位时保留墓碑所指、仍在本机使用或等待确认的旗标。
- `src/boot/main.ts` 的 `shell.settle()` 按 BS2 先异步执行 `cloud.syncNow()` 再扫描 `gc.scan()`；新增 `src/shell/cloud-modal.ts` 应用内冲突裁决与存档包互导模态层，并在存档弹窗与独立设置「存储与清理」面板接入同步、互导、冲突裁决与副本槽展示，登记 22 项新增 `[data-skin]` 词条。
- 实测结论：`pnpm run typecheck` 通过；完整双端回归 `1444 passed | 105 skipped`（`test:node` 125 文件通过／5 跳过、`805 passed | 101 skipped`，`test:web` 94 文件通过／2 跳过、`639 passed | 4 skipped`）；网页与信任页冒烟各 `6/6`（含 `bootSettled: true` 及篡改 `SaveBundle` fail-closed 拦截验证）；`acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过；Linux WebKitGTK 原生窗口共用契约 `511 passed / 12 skipped`（总 523）、宿主冒烟 `27/27`、写出冒烟 `10/10` 通过；Windows 11（WebView2 157）与 Android 14（API 34，WebView `113.0.5672.136`）模拟器各通过 `519 passed | 4 skipped`（71 文件通过／2 跳过）、宿主冒烟 `25/25`、写出冒烟 `10/10`；四 Android 架构与 `x86_64-apple-darwin`（配合 `macOS-Sequoia` 虚拟机）离线 `cargo check` 通过。

## 2026-11-17

### Save 完整孤儿 GC、Linux WebDriver 自动化与 Android 14 原生回归

- 落地 Save 完整孤儿 GC 闭环：`Provenance` 升级至 `schema: 2`（收录自受审清单的 `unitName` 与中性 `summary`，读取前迁 `schema: 1`），IndexedDB 升级至 `DB_VERSION = 3`（新增 `'gcConfig'` 与 `'publicBlocks'` 对象仓库），`src/core/save/gc.ts` 与 `manager.ts` 实现 `scanGc`、`skipGcBatch`、`purgeOrphans`（GC1–GC6 fail-closed 约束、`public` 默认可清、未装载单元存档槽中的 `closed` 旗标块永不自动清理但支持用户显式勾选并二次确认剥离且保留槽位容器／`core:`／`sui:`／其他单元）与 `save:on-gc-completed` 通知。
- `src/boot/main.ts` 在首帧渲染后异步发出 `boot:settled` 并调用 `shell.settle()`（不阻塞启动首帧），`SaveGcControl` 仅以封闭句柄注入内置外壳；新增应用内清理确认模态层（`src/shell/gc-modal.ts`）与 `core:settings`「存储与清理」配置面板（默认开启、闲置 `30` 天、占用 `64 MiB`、冷却 `7` 天（`0`/`7`/`30` 天可调）、关闭提示显式告警「孤儿数据将无限累积」）。Phase 4 状态更新为**「实现中」**。
- 补齐 Linux 原生 WebKitGTK W3C WebDriver 自动化（`test/host/linux-webdriver.mjs` + `test:tauri:linux*` 脚本），并修复 `src/host/tauri/ipc.ts` 中 `hasTauri()` 在自定义协议子源 iframe 未注入 `__TAURI_INTERNALS__` 时识别 `__ADV_HOST_INVOKE__` 的缺陷。
- 实测结论：`pnpm run typecheck` 通过；完整双端回归 `1427 passed | 102 skipped`（`test:node` 124 文件 800 通过／98 跳过，`test:web` Edge 157 无头 92 文件 627 通过／4 跳过）；网页与信任页冒烟各 `6/6`（含 `bootSettled: true`）；`acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过；Linux WebKitGTK 原生窗口共用契约 `503 passed / 12 skipped`（总 515）、冒烟 `27/27` 与写出冒烟 `10/10` 通过；Windows 11（WebView2 157）与 Android 14（API 34，WebView `113.0.5672.136`）模拟器各通过 `511 passed | 4 skipped`（70 文件通过／2 跳过）、宿主冒烟 `25/25`、写出冒烟 `10/10`；四 Android 架构与 `x86_64-apple-darwin` 离线 `cargo check` 通过；发布构建与 `scan:release` 扫描零残留。

### Guard 细粒度策略树、AOP 运行期代理与 Phase 3 总体验收

- 重构 Guard 为「Phase A 装载期纯函数策略树与 9 条有序规则管线 + Phase B 运行期 `KernelGuard` Cordis AOP 代理」双阶段模型；服务方法与机制插槽策略细化至动作／方法节点，新增方法级 `ask-on-use`（仅限 `async: true`）异步混合提权与同 `archiveHash` 增量动作同意记忆。
- 汇总核验 Phase 3 全部已登记交付（Battle S5／策略替换／奖励领取／伤害实现／养成数值交界、Explore 地图／道具／剧情导航、Growth 等级／觉醒／装备／技能强化／跨重启缺定义保护、Collection 图鉴／任务／商店购买、Extra `gameplay:module@1` 受控生命周期与 Platform 导航栈／独立设置／皮肤）及四条通用出口，**Phase 3 正式收口为「已完成」**。
- 实测结论：完整回归 1411 项通过、101 项按环境跳过（`test:node` 794 通过／97 跳过，`test:web` Edge 157 无头 617 通过／4 跳过）；网页与信任页双源冒烟 6／6 项通过；Windows 11 WebView2 157 原生共用契约 504 项通过、4 项按条件跳过，宿主与写出冒烟 25／10 项通过；Linux `acgcore` 16 项与 `src-tauri` 49 项 Rust 单元测试及 Linux 调试宿主编译通过；Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）与 `macOS Sequoia 15.8.3`（`x86_64-apple-darwin`）离线 `cargo check` 通过，Android 11（API 30）模拟器安装调试 APK 并验证原生启动响应；发布构建与 `scan:release` 扫描零调试标记残留。

## 2026-11-15

### 四阶段文档架构收口与源码导读接入

- 全站顶栏、侧栏与中英文首页重构为统一的四阶段递进导航：**起步与部署 → 契约与扩展 → 架构与内核原理 → 版本变更与迁移**，保留既有交互动态图表、定制主题与全部公开技术条目路径。
- 重新通过 `docs-site/repo-guide/`（VitePress `@include`）接入已升级为 Standard 模式的根 `repo-docs/`，补充单次启动走查、RPM 与 60 秒期限、七步装载与三态 guard、双端宿主与独立信任源隔离专题及术语表。
- 校准架构总览（15 个已实现大插件与 1 个规划中大插件 Online）、包管理器命令描述（统一为 `pnpm`）与自定义域名口径（`weftale.cbnv.me`），清理过时或冗余维护文本。
- 本次同步聚焦文档结构与可核对源码事实对齐，未重跑全量业务或双端原生契约测试；历史批次测试数据保留原日期归属。

## 2026-11-07

### Growth 与 Battle 数值交界

- 新增公共 registry `battle:growth-links`，按稳定 ID 显式关联我方单位与养成目标，不按名称推断，不改写静态单位表。
- 开局经 Cordis 只读调用 `growth:stats`，映射 HP／攻击／防御，可选交接当前等级；完整副本经既有单位校验，不自动取整或添加倍率。
- 缺服务、目标或属性时明确拒绝；当前战斗保留开局快照，序列先读取本步数值再继承，长期进度仍沿用显式旗标与 Save。
- 完整回归 1296 项通过、84 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 455 项共用契约通过、2 项跳过，含全部 7 项交界契约与存档后再次开局。类型检查与两端原生构建通过。
- 本期显式数值交界已完成；觉醒、装备、技能强化、活动日程与跨进程战斗续玩未闭合，Growth、Battle 与 Phase 3 整体仍为实现中。

### Battle 奖励领取与结算进度

- 新增 `battle:rewards` 公共数据表及同名 trusted 服务，奖励可按结果条件发放，实际数量由 `battle:resolve-reward` 机制解析。
- 遭遇与连续遭遇的每一步均可声明奖励；领取事实和进度使用显式旗标，首次与重复领取分开报告，Save 按既有归属保存。
- 预检失败不写旗标；已提交奖励不因后续遭遇中止或界面撤下而回滚。奖励处理失败不抹掉胜负，也不遮挡继续按钮。
- 原 `core:battle` 结算区显示本次实际奖励或已领取状态，不新增独立页面，不把奖励塞进规则表或单位状态。
- 完整回归 1277 项通过、83 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 的共用契约各 448 项通过、2 项跳过，含全部 5 项奖励契约与真实 Save 往返。类型检查与两端原生构建通过。
- Battle 的本期奖励范围已完成；活动日程、兑换、后续养成和持久续玩尚未闭合，Phase 3 保持实现中。

### Collection 图鉴、任务与购买

- 新增 Collection 根插件与图鉴、任务、商品三个公共 registry；支持条件解锁、完成／领取／追踪、价格与购买机制、余额与余量校验以及单次购买提交。
- 解锁、任务状态、货币、库存与余量均使用显式旗标，沿用 Save 归属；预检失败不写任何进度，成功通知只发一次。
- 分别登记 `core:gallery`、`core:quests`、`core:shop`，覆盖真实 DOM、键盘、布局与追踪实现回落、旗标订阅、图标及尺寸监听清理。
- 完整回归 1266 项通过、82 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 443 项通过、2 项跳过，Collection 与存档往返均通过；类型检查与两端原生构建通过。
- Collection 的本期图鉴、任务与购买范围已完成；奖励、活动日程、兑换、后续养成和持久续玩尚未闭合，Phase 3 保持实现中。

## 2026-11-06

### Growth 等级、强化与养成页

- 新增 Growth 根插件及养成目标、属性表、素材三个公共 registry；内置公式按等级精确读表，扩展可替换公式、上限与消耗机制。
- 等级与素材使用条目显式声明的旗标，沿用 Save 归属；强化在全部校验通过后扣减素材并更新等级，失败不写旗标或通知。
- 新增独立 `core:growth` 页面，支持真实 DOM、键盘强化、余额与上限展示、旗标订阅刷新及撤下清理；存档用例验证等级与素材写入并读回。
- 新增可替换盘策略的生命周期契约，覆盖插件登记、显式选择、开局、行动、结算、停止与卸载回落，不把公共实现位误记为 trusted 改写。
- 完整回归 1252 项通过、81 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 438 项通过、2 项跳过。类型检查与两端原生构建通过。
- Growth 的等级与强化范围已完成，插件整体仍为实现中；觉醒、装备、技能强化、Battle 数值交界、Collection、奖励与持久续玩尚未闭合，Phase 3 保持实现中。
- 测试配置增加可选 `ADV_TEST_PORT`，供默认浏览器测试端口不可用时覆盖监听端口；默认行为不变。

## 2026-11-05

### Explore 地图与会话内探索

- 新增 Explore 根插件及地图、表现、道具三个公共 registry；逻辑表只引用稳定表现 ID，资源 VPath 与热区几何由表现表管理。
- 支持移动、旗标、剧情与调查四类动作，条件与机制异常不改变未执行的状态；消耗品仅在成功使用后扣减，默认寻路按声明顺序执行并支持卸载回落。
- 新增 `core:explore` 与 `explore:map`；独立 Stage 场景、真实 DOM 热区、键盘操作、库存、地图与剧情往返及迟到回调清理均有界面用例。
- 完整回归 1228 项通过、80 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 432 项通过、2 项跳过，Explore 的两份共用契约均通过；类型检查、前端调试构建与两端原生构建通过。
- Explore 的上述会话内范围更新为「已完成」。地图与库存不自动写 Save，不提供跨进程恢复；Phase 3 仍为「实现中」，Growth、Collection、奖励与持久续玩出口尚未闭合。

### Battle S5 完整范围

- 在首批多格与场景修正之上，补齐追加攻击修正、开场冷却例外、非克制／无属性／属性强化系数与评价统计。
- 新增 `complete` 结果、AUTO 整组出卡和会话内连续遭遇；支持阶段限出场、倒下单位限制、逐单位与池化继承。
- 序列只存在于一次剧本指令内，不跨进程恢复，不自动写存档、发奖励或处理活动日程。
- 完整回归 1204 项通过、80 项按环境跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 424 项通过、2 项跳过，场景、AUTO 与序列契约均通过。
- S5 更新为「已完成」；Phase 3 仍为「实现中」，Explore、Growth、Collection 与奖励出口尚未闭合。

## 2026-11-04

### Phase 2 出口核验

- 完整真实章节、真实信任页与原生磁盘验收在 Windows WebView2 和 Android 各通过 409 项检查；两条分支、三组原生产物及全部文件读回均已核验。
- image 与 l2d 均可作为插件切换；内置演出资产可整体替换；机制改写与审计回滚通过既有契约。
- Android 13／WebView 109 的实际显示器截图可见背景与真实模型。CDP 截图省略 WebGL 层属于采集边界，不作为业务渲染失败依据。
- Phase 2 更新为「已完成」。双语证据沿用既定的两张前端语言表，不把本章字面量台词称为双语；实际听感与全部内容不在本次范围。

### Extra 受控生命周期

- 新增 Extra 根插件、`gameplay:module@1` 与 `extra:modules`，支持外部玩法模块登记、受控挂载、退出和卸载清理。
- 模块只得到容器与复制后的参数，不交根控制面；机制改写与撤销保留审计，异常退出也会清除活动实例。
- 原创签名外部插件夹具覆盖完整生命周期；Windows WebView2 与 Android 原生共用契约各 420 项通过、2 项按条件跳过，其中 Extra 的 7 项均通过。
- 上述完成范围仅限 Extra 的受控生命周期；Phase 3 整体仍为「实现中」。

## 2026-11-02

### 品牌与构建说明局部同步

- 项目品牌统一为 Weftale · 织叙，应用显示名为 Weftale；文档中的技术前缀统一为 `ADV`／`adv`，仓库链接更新为当前公开地址。
- 原创标识与应用图标随项目以 AGPLv3 授权，第三方组件和字体的许可保留。
- 安装说明补充新的应用与网页存储命名空间：旧数据保留，不自动迁移或删除。
- 文档流水线只构建静态产物，不再读取部署密钥、上传产物或绑定域名。发布地址尚未配置，暂不生成站点地图或带域名的页面元数据。
- 本轮仅核对上述说明与配置，不推进全站内容基线，也不提升任何阶段的验收状态。构建、检查与发布分别记账。

## 2026-10-19

### 实现同步

- 内置默认皮肤随内置数据包与资源包提供；未设置偏好时首次启动即套用，用户显式选择不换皮后刷新也保留该选择。
- Battle 增加运行载荷校验、状态与随机快照、规则管线交接、原子回滚与单次结算约束。
- Battle 的伤害、目标与回合顺序机制插槽补齐输入输出类型，以及顺序、目标和事件的显式输出校验。插槽须由规则执行者显式调用，当前默认管线尚未接入这些插槽，内置规则集仍为空，具体战斗规则与数值尚未交付。
- 文档补齐导航与皮肤操作、界面与播放结果通知、控制面实现来源查询，以及阶段和平台验证范围。
- Battle 的顺序校验补上非空、无重复的输入要求；合成盘策略验证三个机制的调用、事件按序消费、随机状态交接与非法结果回滚，默认规则仍为空。
- Android 返回键在信任页显示时转交该页，只拒绝裁决或关闭管理页，底下的界面不退栈；系统字体大小与显示密度变化加入避免 Activity 重建的处理。
- 画面组恢复默认会清除皮肤选择并回到默认皮肤；修复透明补足区挡住卡片内按钮、九宫格清空底色，以及默认对话框配色与工具条宽度问题。

### 文档边界补充

- 区分 Android 配置变化与 Activity 重建：字体大小、显示密度变化已有模拟器记录；其他原因导致同一进程内 Activity 重建后的恢复仍未实现。
- 统一皮肤位置与尺寸的 CSS 像素说明，保持外壳整体缩放与舞台缩放的区分。

### 核验记录的范围

下表转录仓库中对应日期的既有记录，不表示本次文档同步重新执行了这些测试。

| 环境 | 既有结果 |
| :--- | :--- |
| Windows Node 与系统 Edge：信任页、设置与皮肤修复后 | 根 README 记录 981 项通过、76 项跳过，类型检查通过；不是本轮页面实测 |
| Android 模拟器：信任页返回键与配置变化 | 根 README 记录 12 项通过；同批次宿主／写出冒烟 25／10 项通过，共用契约 395 项通过、2 项跳过 |
| 系统 Edge：默认皮肤界面冒烟 | 根 README 记录导航、设置、12 个内置界面皮肤名，以及浅深主题下对话框、存读档与历史面板核对通过 |
| 系统 Edge 与 Android 模拟器：内置默认皮肤 | 首启套用；显式不换皮与重新选择皮肤均有验证记录 |
| Windows Node 与系统 Edge：Battle 运行载荷加入后的全量回归 | 958 项通过，76 项跳过；对应运行载荷与状态机的既有记录 |
| Windows Node 与系统 Edge：三个机制插槽校验加入后 | 提交正文记录全量 966 项通过、76 项跳过，新增 8 项校验用例；不是原生 WebView 验收 |

完整的阶段缺口与历史测试范围见[当前状态与测试](/phases/status)。Phase 2 仍为「测试中」，Phase 3 仍为「实现中」。

## 2026-10-18

### 实现同步

- 翻译归档读取按实际读入与解出量取大者计入输入预算；中央目录最多 64 MiB，单条目的压缩数据与解压结果各最多 256 MiB，解压比最多 100:1，等待队列最多 64 项。
- 目录输入与网页拖入补齐文件数、目录数、单文件、总量与路径深度边界；网页选择目录不再先展开整个 `FileList`。
- Asset 失效代次、Stage 播放区替换与立绘令牌、ScriptPlay 章节排序与候选边校验、通知监听器隔离、Text 语言异步竞态均已同步实现。
- Tauri 产物文件在已核对的暂存目录句柄下逐级创建，并统一拒绝符号链接与 Windows 重解析点。
- Tauri 目录读取改为每块不超过 64 MiB；包列表最多 10,000 个，包句柄闲置 24 小时后在下一次登记时失效；在途请求体合计最多 1 GiB，Android 页面销毁时丢弃排队请求。
- Tauri 暂存产物最多 16 个、合计 4 GiB，空闲 1 小时回收；网页写出要求 OPFS 与 Web Locks 同时可用，完成标记不超过 4 KiB，已完成产物最多 10,000 个，未完成目录超过 24 小时且无写入者才回收。
- 启动全程共享 60 秒期限并逆序清理；信任页非交互调用每次 10 秒，用户点选的裁决与管理操作不设自动期限。
- 媒体会话同时允许 16 个在途请求、另排队 64 个，Worker 内逐个处理并在取消后丢弃迟到结果；存档 `visited` 限制为最多 1,000,000 个稠密字符串，每项不超过 1 KiB。
- Text 增加无 `Intl.Segmenter` 时的最小字素回退，语言与字体安装改由宿主提供；Registry 使用受影响条目的增量重算；Stage 过渡使用失效代理句柄保护迟写。
- 网页构建新增显式 HTTPS 外壳源与信任页源参数，输出相对基址与两份 CSP 文件。

### 导航、皮肤与宿主增量

- 外壳改由导航栈驱动，内置主页、独立设置与剧情界面已接入；数据包可声明界面的默认实现，用户选择优先并可跨卸载保留。
- 设置界面展示实现来源；代用户选择实现仅属于框架控制面，扩展单元不能通过服务代理取得选择权限。
- 控件皮肤支持实例段回退、逐级叠加、浅深主题变量与集中皮肤名表；尺寸和位置以 CSS 像素计，透明补足区保证交互下限，窄屏顶栏可折行。
- 剧情界面随挂载开始播放、随撤销停止；播放结果由通知交给外壳，停播同时阻止后续自动接章。
- Stage 的 typed array 参数向渲染器和快照分别提供副本；共享可恢复随机算法保持既有剧本序列。
- OPFS 创建目录前先持有产物锁，创建时刻不明的残留目录保留，避免并发清理误删正在初始化的产物。
- Android 原生桥按参数原文字节限长，修正 32 位目录类型比较；物理返回键按 Esc 路由处理。Windows 调试渠道构建开放 WebView2 远程调试连接。

### 后续历史验证

这些是仓库已有的不同批次记录，不能合并为同一个版本的验收结果；下方较早的核验表保留作历史记录。

| 环境 | 既有结果与范围 |
| :--- | :--- |
| Windows Node 与系统 Edge：共享随机算法之后 | 948 项通过、76 项跳过，类型检查通过；随机新增用例尚未在原生 WebView 复跑 |
| Windows WebView2：共用契约 | 393 项通过、2 项按条件跳过 |
| Android WebView 109：共用契约 | 387 项通过、2 项按条件跳过 |
| Android 13 / WebView 128：x86_64 原生 | 宿主与写出冒烟 25／10 项通过，共用契约 393 项通过、2 项按条件跳过 |
| 同一 Android 环境：armeabi-v7a 转译 | 启动就绪，宿主与写出冒烟 25／10 项通过；不据此推断其他 ARM 设备 |
| Android 模拟器：返回键 | 11 项通过，覆盖主页吸收、设置退栈、剧情菜单、恢复对话框及关闭模态 |

### 核验

| 环境 | 结果 |
| :--- | :--- |
| Windows：Node 与系统 Edge，`pnpm test -- --run` | 126 个测试文件通过，2 个跳过；881 项通过，74 项跳过 |
| Windows：`pnpm run typecheck` | 通过 |
| Windows：`src-tauri` Rust 测试（`debug-channel`） | 43 项通过 |
| Windows：`acgcore` Rust 测试 | 16 项通过 |
| 文档站构建、内容卫生与内部链接检查 | 全部通过 |

## 2026-10-17

### 文档站

- 文档站上线，使用 VitePress 构建，站点基址为域名根路径。
- 建立文档基线，按「指南 → 概念 → 架构 → 插件参考 → 路线图 → 参考 → 项目」分层。
- 完成首批页面：快速开始、环境与依赖、安装运行、首次运行、常见问题、故障排查；四档模型、policy 与写边、插槽与实现位、信任、翻译层、剧本 IR、包结构；RPM、装载与 guard、资源管线、孤儿数据、命名、双端矩阵、隔离；11 个已实现大插件与 5 个规划中大插件；Phase 0–6 与当前状态；IR Schema、原因码、包清单、术语、决策摘要。
- 项目页补齐参与贡献、反馈渠道、许可协议、更新记录与关于本站。
- 站点启用本地搜索、`sitemap.xml` 与最后更新时间；文档与代码不一致时以代码与测试为准。

### 实现状态

以下为当日的历史快照，当前状态见[当前状态与测试](/phases/status)。

| 阶段 | 状态 | 公开说明 |
| :--- | :---: | :--- |
| **Phase 0** 内核与契约 | 已完成 | RPM 生成与启动校验、装载器、guard 准入、Ed25519 签名清单与信任裁决、能力注入、网页与 Tauri 宿主 |
| **Phase 1** 翻译层与剧本播放 | 已完成 | 剧本 IR v1、隔离翻译器与 ZIP 输入、Asset 最小版、剧本 VM、章节推进、槽位存档、`editor:doc` |
| **Phase 2** 演出与音频 | 测试中 | Asset 完整版、Stage、Audio、自动／快进／历史、逐字显示与台词子集字体；出口实跑已在本机完成，真实 WebView2 与 Android 内容复跑仍待进行 |
| **Phase 3** 玩法与内容 | 实现中 | Battle 最小生命周期外壳、通用规则管线、Platform 界面层接口；外壳尚未改用导航栈与皮肤，战斗数值与结算、Explore、Growth、Collection、Extra 未实现 |
| **Phase 4–6** | 未实现 | 云存档、孤儿 GC 完整版、输入路由、性能分级、无障碍、在线与运营、完整创作工具 |

### 修复与加固

**内核、IR 与剧本播放**

- 全图指令总数增加上限；跨字段引用、Schema 与 Registry 不再读取原型链。
- 剧本 VM 增加连续同步推进上限并定期让出，补齐命令表与章节卸载的边界。
- 隔离 Worker 内的 codec 结果先按单元包上限与输出预算核对，超出不转交。

**翻译、资源与表现**

- ZIP 会话对中央目录与单条目设上限，读取先扣作业输入预算并逐个进行。
- HCA 解码前先读文件头核对预算，头部算术一律做溢出检查。
- Asset 在实现位与机制插槽变化时使缓存失效；元数据先过预算；纹理关闭出错不再钉住缓存。
- Stage 渲染器出错时回滚并释放纹理，合成器排序与在场集合保持一致。
- Text 修复章节子集字体的换章竞态与失败回退。

**宿主与构建**

- 宿主写出器在提交或取消后直接拒绝后续写入，不再复制整块字节。
- Tauri 宿主的目录列举、提交与暂存清理全程按句柄核对；残留清理不跟随暂存根链接。
- 外壳 CSP 收紧，移除未使用的默认 IPC 来源；原生冒烟按实际运行时推出源。
- 产物写出路径在两端使用同一规则，取各平台文件名限制的交集。

### 测试

| 环境 | 结果 |
| :--- | :--- |
| Windows：Node 与系统 Edge，`pnpm test` | 820 项通过，69 项跳过（浏览器专用用例在 Node 下跳过） |
| Windows：`src-tauri` 与 `acgcore` 的 Rust 测试 | 35 项与 16 项通过 |
| Windows WebView2 调试版：宿主冒烟与包写出冒烟 | 25 项与 10 项全部通过 |
| Linux（WSL）：Node、WebKit、Firefox | 414 项、391 项（跳过 6 项）、395 项全部通过 |
| Linux（WSL）：`src-tauri` 的 `fsguard` 单独编译 | 3 项全部通过 |
| 隔离测试的墙钟预算 | 共用预算放宽至 10 秒，降低全量并行负载下的偶发超时 |

网页端测试可经 `ADV_TEST_BROWSER=webkit|chromium|firefox` 选择 Playwright 自带浏览器；WSL 镜像网络下可用 `ADV_TEST_HOST` 把测试服务改绑回环地址。

尚未覆盖：Phase 2 之后的 Android 与 Windows WebView2 共用契约复跑；Linux 版 Tauri 原生程序；macOS 与 iOS（暂无设备）。

## 2026-10-16

- Phase 1 共用契约测试：Windows WebView2 通过 300 项；Android WebView 通过 144 项。

## 记录口径

- 只写已经合并、可经仓库与本站核对的变化；不写计划中的功能，也不把「正在讨论」写成「已交付」。
- 状态只取「已完成／测试中／实现中／未实现」；「已完成」指网页与宿主两端的契约测试都通过。
- 测试数字来自对应日期的本机记录，环境不同结果可能不同；数字不代表覆盖率或质量评级。
- 文档页面的增删改随站点构建更新，具体页面以当前站点地图为准；反馈问题见[反馈渠道](/project/feedback)，实现细节见[当前状态与测试](/phases/status)。
