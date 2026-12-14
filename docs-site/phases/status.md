---
title: 当前状态与测试
description: 各阶段状态、测试记录、证据位置与尚未覆盖的平台，以及「已完成」的判定标准。
---

# 当前状态与测试

2026-12-14，显式单精度战斗公式 `binary32-basic` 为无开战暴击与防守被动的二至十四人合法编成（我方 1–5 名、敌方 1–9 名，全部成员 `element = 'none'` 且单格站位）补齐横向／纵向贯通（`pierce` `direction: 'row' | 'column'`）零至三目标普通攻击：按 `current.target` 所在行或列筛选全部存活敌对目标并严格按核心格升序结算，顺序执行单精度卡系数与位置倍率（`piercePosition > 1` 时单步相乘），在同一击内共用一条 `mulberry32` 随机流（低值补抽顺移后续目标起点）；带任意被动或状态、斜向／反斜向贯通、`piercePosition < 1` 及多格单位仍在取数前拒绝，空目标仍完整校验贯通规则表且不取随机数。独立干净工作区类型检查与全量回归通过 3,272 项（323 个文件通过、11 个按平台跳过；203 项按平台条件跳过，0 失败），公开聚焦在 Node（含单元测试，共 9 个文件 212 项）与系统 Edge（8 份共用契约 130 项）全部通过、原样参照对照各通过 10 项，四端真实原生 WebView（Linux WebKitGTK、Android 14 x86_64 模拟器 `-read-only` System WebView 113.0.5672.136、Windows 11 WebView2 158.0.4370.61、macOS 15.8.3 WKWebView）专项各通过 140 项（0 跳过、0 失败）。

2026-12-07，显式单精度战斗公式 `binary32-basic` 将单目标暴击与一次性防守扩展至二至十四人全部 45 种合法分队（补齐十一至十四人 `5v6`、`4v7`、`3v8`、`2v9`、`5v7`、`4v8`、`3v9`、`5v8`、`4v9`、`5v9`，遵守我方 1–5 人、敌方 1–9 人限额），独立干净工作区类型检查与全量回归通过 3,095 项（311 个文件通过、11 个按平台跳过；201 项按平台条件跳过，0 失败），Node 与系统 Edge 聚焦共用契约各通过 350 项（合计 700 项）、逐击对照各通过 1,194 项（合计 2,388 项），四端原生 WebView 专项分别在 Linux WebKitGTK 通过 1,660 项、Windows 11 WebView2／Android 14 模拟器 System WebView／macOS 15.8.3 WKWebView 各通过 1,544 项（均 0 跳过、0 失败；单目标暴击与一次性防守的全部合法分队已闭合，多目标与多格攻击仍不在支持范围）。

2026-12-06，显式单精度战斗公式 `binary32-basic` 将单目标暴击与一次性防守扩展至二至十人（我方 1–5 人、敌方 1–9 人范围内全部合法分队，补齐十人五对五、四对六、三对七、二对八与一对九），独立干净工作区类型检查与全量回归通过 2,933 项（311 个文件通过、11 个按平台跳过；201 项按平台条件跳过，0 失败），Node 与系统 Edge 聚焦共用契约各通过 269 项（合计 538 项）、逐击对照各通过 601 项（合计 1,202 项），四端原生 WebView 专项分别在 Linux WebKitGTK 通过 986 项、Windows 11 WebView2／Android 14 模拟器 System WebView／macOS 15.8.3 WKWebView 各通过 870 项（均 0 跳过、0 失败；十一人及以上带效果编成、多目标与多格攻击仍不在支持范围）。同日完成离线断网测试证书与 TLS 1.3 后量子迁移（`ML-DSA-65` + `X25519MLKEM768` 在真实浏览器通过 6/6 离线冷启动与回退／升级验证），以及交互式架构图、双语说明页与文档站审校基线同步。

2026-12-04，官方签名清单信任根完成向后量子签名迁移（内嵌第 2 版 SLH-DSA 清单，默认 `ML-DSA-65`、离线根托底 `SLH-DSA-SHA2-192s` 并拒签新建 Ed25519、保留历史 Ed25519 兼容验签），三个 Web 发行入口（运行时、编辑器、独立信任页）补全实际打包 npm 依赖的第三方许可告知，`Author` 补齐分类可吸附积木工作区，双源网页预览与顺序多回合 AUTO 契约回归通过（2,733 passed / 201 skipped）。

2026-12-03，自动资源变体与本次翻译内存会话完成实现及网页／Linux 原生验证。类型检查通过；Node＋浏览器全量 284 个文件通过、11 个跳过，1,920 项通过、194 项按平台跳过。重新构建的 Linux Tauri WebKitGTK 运行 103 个契约文件，101 个通过、2 个跳过；736 项通过、17 项按平台跳过，0 失败、0 未处理异常。新增自动变体 3 项、在线翻译 17 项均在网页与该原生宿主执行通过。看板浏览器 UI 16 项通过，并核对桌面和手机视口的布局、键盘与会话清理。该批没有重新验证 Windows、macOS、Android 或 iOS 物理设备；旧平台记录保持其原范围。用例入口：`test/contract/asset-variants.test.ts`、`test/contract/translate-online.test.ts`、`test/ui/translate-board.test.ts`。

2026-12-02，整项目多图多章节导出读回、网页 release 回环源护栏、弃用实现位 N-1 窗口非拒绝审计、Collection 任务可选静态奖励、`DB_VERSION = 5` 自动／快速存档槽、全玩法控件级皮肤覆盖，以及 **Phase 6（`Author` 全部四批创作与运营工坊）** 已完成已列浏览器与原生宿主范围的验收。静态托管版本作用域 Service Worker 隔离方案另在无害回环夹具上通过三引擎（Chromium／Firefox／WebKit）本地容器与 GitHub Actions 复验；该实验不包含原生宿主，也不替代完整应用冷启动与生产 HTTPS 验收。

2026-11-22，首批「应用级离线模式」与连带定位到的独立信任页批准按钮刷新修复已在网页端与 Linux、Windows、macOS、Android 四个原生宿主完成复验（iOS 仍待设备验收）。类型检查通过，`pnpm test` 共 226 个文件通过、9 个跳过（1490 项通过、129 项按环境跳过）。本批未改动 `src-tauri/` 原生代码，仍按最终源码在上述四个原生宿主重新构建并实跑：

- **实际断网冷启动、本机包与存读档**：桌面浏览器双本机 HTTPS 源专项 6 项全过（覆盖准备中断拦截、断网冷启动、独立信任页常规按压批准本机包、缺包取消保留原档、补包续玩、内置故事断网存读档及更新中断回退旧版）；Linux WebKitGTK 在回环网络命名空间通过 4/4 项离线检查（另有宿主冒烟 27/27、写出冒烟 10/10）；Windows 11 虚拟机（WebView2 157）在断网规则阻断外网条件下通过 5/5 项；Android 14 x86_64 模拟器（WebView 113）在飞行模式断网下通过 6/6 项（含恢复联网云队列核验）；macOS 15.8.3 虚拟机（WKWebView）在封禁外网路由下，修复信任页按钮每 100ms 重写文本节点导致的常规鼠标按压丢失 `click` 问题后复跑 6/6 项全过（覆盖 120ms 按住跨刷新周期批准、缺包取消不损原档与补包免二次审批续玩）。
- **真实原生 WebView + 模拟网络传输的云队列续传**：断网保存后重开持久化 IndexedDB 存储、恢复联网按原队列仅同步一次的契约用例，在真实 Linux WebKitGTK（完整原生契约 545 项通过、12 项按环境跳过）、Windows 11 WebView2（云存档契约 10/10 通过）、Android 14 WebView 113（云存档契约 10/10 通过）与 macOS 15.8.3 WKWebView（定向续传用例 1 项通过、9 项未选跳过、0 失败）均通过。该层使用真实 WebView 与持久化存储配合模拟网络传输，不替代真实远端云服务验收。
- **既有遗留与未覆盖项**：macOS 历史遗留的三项 Pixi WebGL 用例（画质分级、舞台重建与独立战斗舞台减少动态效果）仍待有稳定 WebGL 的 Mac 复验；iOS 仍待设备验收。

2026-11-22，首批「减少动态效果」通过网页与 Linux 原生完整回归。Node 与网页共 1488 项通过、128 项按环境跳过，Linux WebKitGTK 原生窗口 544 项通过、12 项按环境跳过。Windows 11 虚拟机（WebView2 157）和 Android 14 x86_64 模拟器（WebView 113）各通过 17 项舞台专项，其中 6 项为本批新增。浏览器通过媒体偏好模拟在同一条震动指令中切换开关，画面随之归位、恢复抖动，随后可正常中断。

Intel macOS 15.8.3 虚拟机在原生 WKWebView 中运行 6 项减少动态效果专项，5 项通过、1 项失败。偏好查询及回退、扩展只读访问、Canvas 剧情镜头中途切换，以及剧情、战斗和存档读回对照均通过。独立战斗舞台的 Pixi 用例在初始化渲染器时丢失 WebGL 上下文，未能执行画面断言。该机报告 0 个 Metal 设备。此项与上批完整契约中的 Pixi 画质分级、舞台重建共 3 项，待有稳定 WebGL 的 Mac 复验。

2026-11-22，按提交 `2ddec349` 在 Intel macOS 15.8.3 虚拟机中启动调试版应用，通过原生握手，回到主页后也能收到就绪回执。其 WKWebView 运行 76 个文件的完整契约，534 项通过、10 项失败、4 项跳过。8 项网页产物写出用例遇到缺失的 `FileSystemFileHandle.createWritable` 方法。另 2 项 Pixi 用例在初始化时失去 WebGL 上下文，虚拟机报告 0 个 Metal 设备。单独运行的性能分级专项为 10 项通过、1 项失败，失败项与完整契约中的 Pixi 震动用例相同。通过 Tauri 原生文件接口写入、列出并读回的 6 个字节一致。

修复网页写出能力判断后，各端在同一组 19 项专项中的结果如下。

| 运行环境 | 通过 | 跳过 | 写出验证 |
| --- | ---: | ---: | --- |
| Linux 原生窗口（WebKitGTK） | 11 | 8 | 测试会话缺少网页私有目录写入能力，跳过需要实际写文件的用例。另跑的原生文件写出检查 10 项全过，包含磁盘读回比对 |
| Windows 11 虚拟机（WebView2 157） | 19 | 0 | 原生窗口内完成网页私有目录的写入、提交与读回 |
| Android 14 x86_64 模拟器（WebView 113） | 19 | 0 | 原生应用内完成同一套写入、提交与读回 |
| macOS 15.8.3 虚拟机（WKWebView） | 11 | 8 | 文件句柄缺少写入方法，8 项实际写文件用例按能力跳过 |
| 可写的桌面浏览器 | 19 | 0 | 完成全部网页写出用例 |

macOS 完整契约复验为 536 项通过、2 项失败、12 项跳过。Pixi 镜头震动和舞台重建仍须在能稳定提供 WebGL 的 Mac 上复验。

2026-11-22，内置镜头震动的性能分级专项在网页、Linux 原生、Windows 11 虚拟机（WebView2 157）和 Android 14 x86_64 模拟器（WebView 113）各通过 11 项。

2026-11-18（Phase 4 第二轮）：Save 云存档宿主契约与云同步孤儿删除传播规则已全面落地——新增 `save:cloud` 服务（`status`/`conflicts`/`queue`/`pendingTombstones` `public`、`syncNow`/`exportBundle`/`importBundle` `ask-on-use`、`resolveConflict` `trusted`）、`save:on-sync` 与 `save:on-conflict` 通知，以及 `save:cloud@1` 单实现位（`onUnload: 'vacant'`）；IndexedDB 升至 `DB_VERSION = 4`（新增 `'syncMeta'`、`'syncQueue'`、`'syncConflicts'` 与 `'remoteTombstones'`）；以基线修订号和内容摘要识别冲突，支持三种裁决（保留本地、采用远端、保留两份），并提供带 JCS + SHA-256 摘要校验的跨端 `SaveBundle`（`format: 1`、`bundle: 'weftale-save-bundle'`）导出／导入，以及云端孤儿删除传播边界（`public` 块纯属单机缓存不产墓碑；`closed` 墓碑遵守「已认领优先」`claimed-wins` 与未装载 `pending-confirm` 待确认且默认不勾选；远端拉取自动保护本机孤儿命名空间与远端未装载命名空间）；`boot:settled` 的 `shell.settle()` 按 BS2 先异步执行 `cloud.syncNow()` 再扫描 `gc.scan()`，并在内置外壳存档弹窗与独立设置「存储与清理」面板提供应用内冲突裁决、存档包互导与远端墓碑忽略控件（`src/shell/cloud-modal.ts`），**Phase 4 状态保持「实现中」**。

2026-11-17（Phase 4 首轮）：Save 完整孤儿 GC 已全面落地——`Provenance` 升级至 `schema: 2`（前迁 `schema: 1`，收录自清单 `unitName` 与中性 `summary`）、IndexedDB 升至 `DB_VERSION = 3`（`'gcConfig'` 与 `'publicBlocks'`）、`src/boot/main.ts` 首帧后异步发出 `boot:settled` 并调用 `shell.settle()`、新增应用内确认模态（`src/shell/gc-modal.ts`）与 `core:settings`「存储与清理」面板（默认开启、闲置 `30` 天／占用 `64 MiB`／冷却 `7` 天（`0`/`7`/`30` 可调）、关闭显式告警「孤儿数据将无限累积」），`public` 块默认可清而未装载单元存档槽中 `closed` 旗标块永不自动清理且支持显式勾选＋二次确认剥离、`save:on-gc-completed` 通知实发；同步交付 Linux WebKitGTK W3C WebDriver 自动化（`test/host/linux-webdriver.mjs`）与自定义协议子源 `hasTauri()` 修复，并新建 Android 14（API 34，WebView `113.0.5672.136`）模拟器跑通全套原生契约与首屏视觉核验，**Phase 4 状态更新为「实现中」**。

2026-11-17（Phase 3 收口）：Guard 已升级为装载期纯函数策略节点树／可组合规则管线与运行期 Cordis AOP 代理（含 `ask-on-use` 异步方法混合提权与增量动作记忆）。在 2026-11-17 已提交基线上完成全量回归（1411 项通过、101 项按环境跳过）、Windows 11 WebView2 157 原生共用契约（504 项通过、4 项按条件跳过）与宿主／写出冒烟（25／10 项通过）、Linux 原生 `src-tauri` 单元测试（49 项通过）与可执行文件构建、Android 四架构编译检查与调试 APK 构建，并汇总核验 Phase 3 全部交付与四条通用出口，**Phase 3 状态更新为「已完成」**。

2026-11-10：伤害实现位已提供内置默认与卸载回落，在现有公式机制内执行；实战与 AI／AUTO 推演使用同一获选实现，成功提交保留公式来源和结果。两端契约已通过。详见 [Battle 接口页](/plugins/battle)。

2026-11-10：主动技能可按显式养成等级在开局选择冷却与效果，并保持本场快照。Growth 存档元数据已升级为 schema 2，兼容旧档并保护技能依赖；缺定义拒绝相关技能操作与开局。两端契约和实际进程重启验收已通过。详见 [Growth 接口页](/plugins/growth)与 [Battle 接口页](/plugins/battle)。


本页回答三个问题：现在处于什么状态、依据是什么、还有哪些环境没有验证。状态不是主观进度百分比，而是由**契约测试与出口条件**共同判定的结果。

当前 Guard 细粒度策略、Phase 3 玩法（含后续补充的 Collection 任务可选静态奖励）／界面／存档交界、Phase 4 推进项（Save 完整孤儿 GC、云存档宿主契约／离线同步队列／三路冲突裁决／跨端 `SaveBundle` 互导／云端孤儿删除传播、`DB_VERSION = 5` 自动／快速存档槽、全玩法控件级皮肤、宿主后端持久化、六项剧情多指手势与 `input:scheme@1`、Linux W3C WebDriver 自动化与多端原生验证，以及静态托管版本作用域 SW 三引擎无害夹具可行性验证）、Phase 5（`Online` 四批收口）与 Phase 6（`Author` 四批创作与运营工坊收口、可吸附积木工作区、后量子工坊签名、网页 release 回环源护栏与弃用实现位 `AUDIT_DEPRECATED_SLOT`）的接口和状态已核对至 2026-12-07（同步纳入单精度战斗二至十四人全部合法分队单目标收口、官方签名清单后量子根轮换、三个 Web 发行入口第三方许可告知与后量子离线浏览器验证）。每行测试记录分别标明代码范围与实跑环境；旧日期条目不能覆盖后续新增代码；维护方式见[关于本站](/project/about)。

## 「已完成」的定义

一个阶段标记为「已完成」，必须同时满足：

1. 该阶段登记的全部交付物已实现；
2. 该阶段的专属出口条件逐项核验；
3. **网页与宿主两端的契约测试都通过**；
4. 通用出口条件（接口登记、四档归属、guard 判定、两端测试）满足。

只在 Node 下通过、只在浏览器里手动操作成功、或只在单一宿主上跑通，都不构成「已完成」。测试数量增加也不自动改变状态。

## 状态快照

| 阶段 | 状态 | 判定依据 | 详情 |
| :--- | :---: | :--- | :--- |
| Phase 0 内核与契约 | 已完成 | 拒绝矩阵与装载闭环在两端通过；Rust 与宿主冒烟通过 | [Phase 0](/phases/phase-0) |
| Phase 1 翻译层与剧本播放 | 已完成 | 剧本 IR、隔离翻译、VM、分支与存档的契约测试在两端通过 | [Phase 1](/phases/phase-1) |
| Phase 2 演出与音频 | 已完成 | 真实章节功能、真实信任页与原生写出各 409 项通过；Android 13／WebView 109 的实际显示器截图可见背景与模型 | [Phase 2](/phases/phase-2) |
| Phase 3 玩法与内容 | 已完成 | Battle（S5、AUTO、序列、策略替换、奖励领取、伤害实现与养成数值交界）、Explore（地图、会话内道具与剧情导航）、Growth（等级、觉醒、装备、技能强化与跨重启缺定义保护）、Collection（图鉴、任务与购买事务）、Extra（`gameplay:module@1` 受控生命周期）与 Platform（导航栈、主页／设置／剧情界面与默认皮肤）全部交付与通用出口已核验；双端回归 1411 项通过，Windows WebView2 157 共用契约 504 项与 MuMu Android 15／WebView 110 共用契约 499 项通过 | [Phase 3](/phases/phase-3) |
| Phase 4 进度进阶与平台适配 | 实现中 | 已落地 Save 完整孤儿 GC（`boot:settled`、`schema: 2` 归属、`public` 块存储、应用内确认模态与「存储与清理」配置）、云存档宿主契约与同步（`save:cloud`／`save:cloud@1`、IndexedDB `DB_VERSION = 5` 在云同步仓库上新增 `'autoSaveConfig'`）、轮转 10 自动槽（`auto-01`–`auto-10`）与 6 快速槽（`quick-01`–`quick-06`、`F5`/`F9`／工具栏快存快读）、全玩法控件级皮肤覆盖（`core:battle`/`explore`/`growth`/`gallery`/`quests`/`shop` 等）、宿主后端 `host:backend@1` 本机持久化与独立设置「宿主与平台」切换、剧情输入 `input:route`（含六项多指手势）与第三方输入方案 `input:scheme@1`、Linux WebDriver 自动化与多端原生回归；内置舞台按画质档位和系统「减少动态效果」偏好播放震动，应用级离线启动与续玩已通过网页及四端原生验收。静态托管版本作用域 SW 已通过三引擎无害夹具可行性验证。剩余实体手柄、Android 真机人手触控、macOS 历史 Pixi WebGL 复验与 iOS 设备验收待完成 | [Phase 4–6](/phases/phase-4-6) |
| Phase 5 在线与运营 | 已完成 | 第 1 批底座／`account:auth`／`net:transport@1`，第 2 批分发热更新（`update:hotfix`、远程签名清单同步与禁改大插件／RPM 双重硬守卫），第 3 批活动日程／邮箱／社交（`liveops:*`／`social:*`、受限代理 `host.online.authed`），与第 4 批扭蛋及支付（`gacha:pools`、`gacha:draw`、`gacha:resolve-pool`、`gacha:rng@1`、`payment:catalog`、`payment:orders`、`payment:provider@1`、`host.online.payment.*` Rust 本地回环／独立源 HMAC-SHA256 回调核验与顶栏「扭蛋」「商城」弹窗，全链路绝不改动单机 Save）已全部通过网页与四个原生宿主（Linux WebKitGTK、Android 14 模拟器、Windows 11 WebView2、macOS 15.8.3 WKWebView）24/24 共享契约与宿主冒烟；Phase 5 全部出口逐项闭合 | [Phase 4–6](/phases/phase-4-6) |
| Phase 6 创作与后台 | 已完成 | `Author` 全部四批（分类可吸附积木与代码双向编辑、节点预览与全图／全项目同构试玩、扩展命令与节点钩子隔离、「我的积木」后量子签名工坊〔默认 ML-DSA-65、离线托底 SLH-DSA-SHA2-192s，保留历史 Ed25519 验签〕、多图与音频／多语言／控件级皮肤资源包工作区、`ops:console`、`telemetry:sink` 及多图多章节整项目 `bundle` 导出读回与只读项目查询）已全部通过浏览器及 Linux／Windows 11／Android 14／macOS 15.8.3 原生验收；仅进 `dist-editor/`、`dist/` 保持零夹带，`editor:view@1` 与 `telemetry:sink-impl@1` 按设计保留可选空缺 | [Phase 4–6](/phases/phase-4-6) |

## 测试记录

以下为既有记录的汇总；相同日期也可能对应不同代码基线。

| 日期 | 环境与范围 | 既有结果 | 来源 |
| :--- | :--- | :--- | :--- |
| 2026-12-14 | `Battle` 单精度公式 `binary32-basic` 无开战暴击与防守编成的横纵贯通（`pierce` `row`／`column`）零至三目标单格普通攻击；Node、系统 Edge、Linux WebKitGTK、Android 14 模拟器 System WebView、Windows 11 WebView2、macOS 15.8.3 WKWebView | 独立干净工作区验证：类型检查通过；独立全量回归 323 文件通过／11 跳过（`3,272 passed \| 203 skipped`，0 失败）；公开聚焦在 Node 通过 9 文件 212 项（82 单测＋130 契约）、系统 Edge 通过 8 份契约 130 项，原样参照对照各通过 10 项（0 跳过、0 失败）；四端原生 WebView 定向专项各通过 140 项（含 Linux WebKitGTK、Android 14 `-read-only` System WebView 113、Windows 11 WebView2 158 与 macOS 15.8.3 WKWebView，均 0 跳过、0 失败） | `src/core/battle/pack/binary32-{basic,scalar}.ts`、`battle-binary32-pierce*.test.ts`、`test/unit/battle-binary32-basic.test.ts` |
| 2026-12-07 | `Battle` 单精度公式 `binary32-basic` 十一至十四人全部十种合法分队（闭合二至十四人我方 1–5 人、敌方 1–9 人全部合法分队单目标暴击与一次性防守）；Node、系统 Edge、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | 独立干净工作区验证：`pnpm run typecheck` 通过；独立全量回归 311 文件通过／11 跳过（`3,095 passed \| 201 skipped`，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 350 项（700 项）、逐击对照各通过 1,194 项（2,388 项，0 跳过、0 失败）；Linux WebKitGTK 原生专项通过 1,660 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 1,544 项（均 0 跳过、0 失败） | `src/core/battle/pack/binary32-basic.ts`、`battle-binary32-critical*.test.ts` |
| 2026-12-06 | `Battle` 单精度公式 `binary32-basic` 十人五对五、四对六、三对七、二对八与一对九（扩展二至十人全部合法分队单目标暴击与一次性防守）；Node、系统 Edge、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | 独立干净工作区验证：`pnpm run typecheck` 通过；独立全量回归 311 文件通过／11 跳过（`2,933 passed \| 201 skipped`，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 269 项（538 项）、逐击对照各通过 601 项（1,202 项，0 跳过、0 失败）；Linux WebKitGTK 原生专项通过 986 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 870 项（均 0 跳过、0 失败） | `src/core/battle/pack/binary32-basic.ts`、`battle-binary32-critical*.test.ts` |
| 2026-12-06 | `Battle` 单精度公式 `binary32-basic` 九人五对四、四对五、三对六、二对七与一对八（扩展二至九人全部合法分队单目标暴击与一次性防守）；Node、系统 Edge、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | 独立干净工作区验证：`pnpm run typecheck` 通过；独立全量回归 311 文件通过／11 跳过（`2,853 passed \| 201 skipped`，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 229 项（458 项）、逐击对照各通过 563 项（1,126 项，0 跳过、0 失败）；Linux WebKitGTK 原生专项通过 908 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 792 项（均 0 跳过、0 失败） | `src/core/battle/pack/binary32-basic.ts`、`battle-binary32-critical*.test.ts` |
| 2026-12-06 | `Battle` 单精度公式 `binary32-basic` 八人一对七与二对六（闭合二至八人全部合法分队单目标暴击与一次性防守）；Node、系统 Edge、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | 独立干净工作区验证：`pnpm run typecheck` 通过；独立全量回归 311 文件通过／11 跳过（`2,771 passed \| 201 skipped`，0 失败）；聚焦共用契约在 Node 与系统 Edge 各通过 188 项、逐击对照各通过 245 项（0 跳过、0 失败）；Linux WebKitGTK 原生专项通过 549 项，Windows 11 WebView2、Android 14 模拟器 System WebView 与 macOS 15.8.3 WKWebView 原生专项各通过 433 项（均 0 跳过、0 失败） | `src/core/battle/pack/binary32-basic.ts`、`battle-binary32-critical*.test.ts` |
| 2026-12-06 | 后量子离线测试证书与双源网页断网冷启动验收；两个干净发布构建、独立 Chromium/Edge 用户目录与自建 OpenSSL 后量子环境 | `test/host/offline-web.mjs` 迁移至 `ML-DSA-65` 临时证书与 `TLSv1.3 + X25519MLKEM768` 密钥交换，在系统 Edge 完成 6/6 断网冷启动、信任页批准、缺包恢复、断网读档与版本回退／升级全部流程 | `test/host/offline-web.mjs`、`guardrails/policy/check.py` |
| 2026-12-04 | 官方签名清单信任根向后量子轮换、三个 Web 发行入口第三方许可告知、以及四至七人分队和八人 `4v4`/`3v5`/`5v3` 单目标暴击分批验收；Node、Edge 与四端原生宿主 | 官方第 2 版 SLH-DSA 清单与 `ML-DSA-65` 签发／旧清单兼容回归通过；三入口实际打包依赖告知通过发布组装校验；顺序多回合 AUTO 回归达 `2,733 passed \| 201 skipped`（0 失败），各批单精度战斗在 Linux／Windows 11／Android 14／macOS 分批实测全绿 | `src/shared/signing-list.ts`、`src/core/battle/pack/binary32-basic.ts`、`build/pages-publish.py` |
| 2026-12-03 | 受控方法的装载实例生命周期；Node、真实 Edge、Linux Tauri WebKitGTK 与 Windows 11 WebView2 | 类型检查通过；合并后的 Node＋网页回归 1960 项通过／194 项环境跳过。以 `319c197c` 重建原生 Runtime：Linux 完整契约 755 项通过／17 项环境跳过，Windows 四文件专项 55 项通过／0 跳过，两者均 0 失败、0 未处理异常。新增生命周期 19 项在 Node、Edge 和上述两个原生宿主分别通过；原生专项另覆盖自动变体与翻译内存会话。同 realm 隔离限制不变，未扩张为其他设备验收。 | [生命周期契约](https://github.com/CyberNova2333/weftale/blob/319c197c89415a0ba24ee75f8a3898b0e6eedfb5/test/contract/guard-lifecycle.test.ts) |
| 2026-12-03 | 双源网页 release 断网验收；干净的 `beb17284` 与 `319c197c` 构建、独立浏览器用户目录和原创测试包 | 两版源、CSP、完整离线清单及发布产物扫描通过；六组实际浏览器流程通过，覆盖准备中断、双源断网后整个浏览器重启、离线确认与缺包补回、存档冷启续玩、新版失败回退旧版，以及联网重试后冷启新版。此结果仅为网页断网专项。 | [离线验收器](https://github.com/CyberNova2333/weftale/blob/55b38c2699e5bfcf37276fdb5585b40511145ace/test/host/offline-web.mjs) |
| 2026-12-02 | 静态托管不可变版本作用域 Service Worker 可行性实验；固定容器 `mcr.microsoft.com/playwright/python:v1.57.0-noble` 与 GitHub Actions（Run 46874465800）三引擎矩阵 | 本机 Docker 容器与 GitHub Actions 云端工作流均实跑全绿：`chromium 143.0.7499.4` 12/12、`firefox 144.0.2` 12/12、`webkit 26.0` 12/12 PASS，强制核验 `X-Content-Type-Options: nosniff`、防 `unsafe-eval` CSP／`frame-ancestors`、跨版本隔离、双源不可达与禁用 SW 显式拒入；Node 单元测试 `947 passed \| 188 skipped`（151 文件，0 失败）与类型检查通过。注：仅验证无害回环夹具，未覆盖完整应用冷启动与全局吊销 | `test/research/sw-scoped-feasibility/scope_probe.py`、`.github/workflows/sw-scoped-feasibility.yml` |
| 2026-12-02 | 整项目多图多章节 `bundle` 工作台、网页 release 回环源护栏与弃用实现位 N-1 审计 `AUDIT_DEPRECATED_SLOT`；Node + Chromium、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过（0 错误），`pnpm test` 全量 276 文件通过／11 跳过（`1831 passed \| 192 skipped`，0 失败）；`pnpm run test:tauri:linux` 共 716 通过／17 跳过（733 项，0 失败）；Editor（16 插件）与 Game（15 插件、`dist/` 静态扫描零污染）隔离构建通过；Windows 11 连续 5 次 Game 冷启动全绿（无握手超时）且 Win11／Android 14／macOS 15.8.3 三端均通过 Editor/Game 冒烟与 5 份共享契约（`deprecated-slot` 1、`author` 8、`editor-project` 2、`asset-media` 9+1 跳过、`trust-page` 11，各 31 通过／1 按条件跳过／0 失败） | `src/core/author/project-pack.ts`、`build/web-origins.ts`、`src/core/kernel/loader.ts`、`deprecated-slot.test.ts`、`editor-project.test.ts` |
| 2026-12-02 | Collection 任务可选静态奖励分发与领取预检重入保护；Node + Chromium、Linux WebKitGTK、Windows 11 WebView2、Android 14 模拟器、macOS 15.8.3 WKWebView | `pnpm run typecheck` 与 `pnpm test` 270 文件通过／11 跳过（`1810 passed \| 191 skipped`，0 失败）；Linux WebKitGTK `711 passed / 17 skipped`；Windows 11、Android 14 与 macOS 15.8.3 均通过 Game 冒烟与 `collection`（7）、`save-indexeddb`（6）、`save-auto-quick`（9）共 22 项共享原生契约（0 跳过／0 失败） | `src/core/collection/{data,logic,screen}.ts`、`collection.test.ts`、`collection-screen.test.ts` |
| 2026-12-02 | Save `DB_VERSION = 5` 轮转 10 自动槽（`auto-01`–`auto-10`）与 6 快速槽（`quick-01`–`quick-06`）、`F5`/`F9`／工具栏快存快读；Node + Chromium、Linux WebKitGTK、Win11、Android 14、macOS 15.8.3 | `pnpm run typecheck` 与 `pnpm test` 270 文件通过／11 跳过（`1805 passed \| 191 skipped`，0 失败）；Linux WebKitGTK `709 passed / 17 skipped`；Win11、Android 14 与 macOS 15.8.3 三端实机通过自动存档开关＋触发＋只读自动页签＋快存／快读确认恢复闭环及 5 份共享原生契约 41/41 全过（`save-auto-quick` 9、`save-inheritance` 6、`save-indexeddb` 6、`save-cloud` 10、`playback-renderers` 10） | `src/core/save/slots.ts`、`save-auto-quick.test.ts`、各端原生报告 |
| 2026-12-01 | 控件级皮肤深化第 1+2 批（`core:explore`/`growth`/`gallery`/`quests`/`shop` 全覆盖 + Author 皮肤资源包工作区）与 Phase 6 第 2–3 批（多图/音频工作区、`ops:console`、`telemetry:sink`）；Node + Edge/Chromium 及四端原生宿主 | 第 1+2 批合并回归 `pnpm test` 267 文件通过／11 跳过（`1786 passed \| 189 skipped`，0 失败）、Linux WebKitGTK `700 / 17` 跳过、`skin-pipeline`（1）＋`editor-skins`（6）在 Win11 & Android 14 各 7/7 通过、macOS `6 / 1` 跳过（缺少网页私有目录写接口）；第 2–3 批运营／埋点回归 `1767 passed \| 185 skipped`、Linux `695 / 16` 跳过、`editor-images`(6)/`editor-media`(8)/`editor-ops`(5)/`editor-telemetry`(6) 在 Win11 & Android 14 各 25/25 通过、macOS 23 通过／2 按能力跳过 | `src/core/author/{skin-pack,ops,telemetry}.ts`、`editor-{skins,media,ops,telemetry}.test.ts` |
| 2026-11-26–11-28 | Phase 6 第 1–2 批（积木／代码双向编辑、节点预览与全图试玩、扩展命令与钩子隔离、数据包导出、「我的积木」Ed25519 签名工坊、PNG 背景与多语言工作区）；Node + Edge、Linux WebKitGTK、Win11、Android 14、macOS 15.8.3 | 类型检查、Editor（16 插件）／Game（15 插件）构建与各批 Node + Edge 全套回归（1684–1732 项通过）全过；Linux 638–673 项通过；Win11、Android 14 与 macOS 均完成双包隔离实机导出、签名篡改拒绝与独立游戏装载抵达同结局闭环验收（macOS 按能力跳过 `createWritable` 网页目录写入断言，另以原生磁盘中止读回核验） | `src/core/author/{index,datapack,workshop,language-pack}.ts`、`editor-*.test.ts` |
| 2026-11-24 | Phase 5 第 4 批（扭蛋 `gacha:pools`／`gacha:draw`／`gacha:resolve-pool`／`gacha:rng@1`／`gacha:on-result`，支付 `payment:catalog`／`payment:orders`／`payment:provider@1`／`payment:on-order`、支付专属 `Callers::TrustFrame` 路由 `host.online.payment.*`、Rust 本地回环 `127.0.0.1:0`＋HMAC-SHA256 与网页独立信任源 WebCrypto HMAC-SHA256 回调核验、顶栏「扭蛋」「商城」弹窗及设置单选切换）与 Phase 5 收口；Node + 浏览器（Chromium）、Rust `src-tauri`、Android 四架构编译、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过（0 错误），`pnpm test` 共 247 个文件通过／10 跳过（共 257 文件；1569 项通过、142 项按环境跳过、0 失败，含新增 `online-gacha-payment.test.ts` 5 项、RPM 契约与 35 项新 `data-skin` 覆盖校验）；`src-tauri` 55 项 Rust 单元测试全过（含 `payment_loopback_hmac_verifies_and_strips_secrets` 与 `payment_authed_proxy_rejects_payment_paths` 及 17 条 `Callers::TrustFrame` 专属 `host.online.*` 路由守卫），Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）编译核验通过；Linux WebKitGTK 原生宿主冒烟 34/34 通过（含外壳口令拒调 `host.online.payment.{request,callback.start,callback.poll}`）、完整原生契约 590 项通过／12 跳过／0 失败；Android 14 模拟器（API 34，WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3（24H241，WebKit 20621）均按本轮源码重建隔离调试包（核验 `rpm.manifestHash`、顶栏「扭蛋」「商城」弹窗、设置页 `gacha:rng@1`／`payment:provider@1` 与 `host.online.payment.*` 口令隔离），各通过 `online-protocol.test.ts`（4 项）＋`online-account.test.ts`（6 项）＋`online-hotfix.test.ts`（4 项）＋`online-liveops-social.test.ts`（5 项）＋`online-gacha-payment.test.ts`（5 项）共 24/24 项共享契约（0 跳过／0 失败）。Phase 5 全部出口逐项闭合，状态收敛为「已完成」 | `online-gacha-payment.test.ts`、`src-tauri/src/online_vault.rs`、`src/shell/{gacha-modal,payment-modal}.ts`、`tauri-smoke.js` 与各端原生报告 |
| 2026-11-24 | Phase 5 第 3 批（活动日程 `liveops:schedule`、邮箱 `liveops:mail`、`liveops:on-event`、社交与名片助战 `social:friends`／`social:profile`／`social:on-update`、受限鉴权代理路由 `host.online.authed`、顶栏「在线中心」三页签界面与启动后静默刷新）；Node + 系统 Edge、Rust `src-tauri`、Android 四架构编译、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 245 个文件通过／10 跳过（1559 项通过、142 项按环境跳过，含新增 `online-liveops-social.test.ts` 5 项、RPM 契约与在线中心皮肤覆盖校验）；`src-tauri` 53 项 Rust 单元测试全过（含 `authed_request_enforces_origin_path_allowlist_and_revocation` 与 14 条 `Callers::TrustFrame` 专属 `host.online.*` 路由守卫），Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）编译核验通过；Linux WebKitGTK 原生宿主冒烟 31/31 通过（含外壳口令拒调 `host.online.authed`）、完整原生契约 585 项通过／12 跳过／0 失败；Android 14 模拟器（API 34，WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3（24H241，WebKit 20621）均按本轮源码重建隔离调试包（核验 `rpm.manifestHash`、顶栏「在线中心」三页签交互与 `host.online.authed` 口令隔离），各通过 `online-protocol.test.ts`（4 项）＋`online-account.test.ts`（6 项）＋`online-hotfix.test.ts`（4 项）＋`online-liveops-social.test.ts`（5 项）共 19/19 项共享契约（0 跳过／0 失败）。Phase 5 保持「实现中」，第 4 批（扭蛋支付）待实现 | `online-liveops-social.test.ts`、`src-tauri/src/online_vault.rs`、`src/shell/online-hub-modal.ts` 与各端原生报告 |
| 2026-11-24 | Phase 5 第 2 批（分发热更新 `update:hotfix`、`update:on-progress`、远程签名清单同步 `GET /v1/trust/signing-list`、Tauri Rust `host.online.download.*` 流式暂存下载与 SHA-256 校验、清单与归档双重禁改大插件／RPM 硬守卫、下载浮层与吸底总进度栏及 `boot:settled` 静默检查）；Node + 系统 Edge 157、Rust `src-tauri`、Android 四架构编译、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 243 个文件通过／10 跳过（1548 项通过、142 项按环境跳过，含新增 `online-hotfix.test.ts` 4 项、RPM 契约校验与 6 项新 `data-skin` 覆盖校验）；`src-tauri` 52 项 Rust 单元测试全过（含 `hotfix_download_streams_verifies_sha256_registers_pack_and_cleans_on_mismatch_or_cancel` 与 13 条 `Callers::TrustFrame` 专属 `host.online.*` 路由守卫），Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）编译核验通过；Linux WebKitGTK 原生宿主冒烟 30/30 通过（含外壳口令拒调 `host.online.download.start`）、完整原生契约 580 项通过／12 跳过／0 失败；Android 14 模拟器（API 34，WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3（24H241，WebKit 20621）均按本轮源码重建隔离调试包（核验 `rpm.manifestHash`、热更新控制栏、`settings.route.check-hotfix` 按钮、「原生宿主隔离」标识与下载路由口令隔离），各通过 `online-protocol.test.ts`（4 项）＋`online-account.test.ts`（6 项）＋`online-hotfix.test.ts`（4 项）共 14/14 项共享契约（0 跳过／0 失败）。Phase 5 保持「实现中」，第 3–4 批（活动社交、扭蛋支付）待实现 | `online-hotfix.test.ts`、`src/shared/hotfix-guard.ts`、`src-tauri/src/online_vault.rs`、`tauri-smoke.js` 与各端原生报告 |
| 2026-11-23 | Phase 5 第 1 批（`online@1` 底座、开放 REST/JSON v1 协议、宿主持有凭据保险库、`account:auth`、`online:resolve-endpoint`、`account:on-login`、`net:transport@1`、顶栏线路胶囊与独立设置「下载线路」「账号」）；Node + 系统 Edge 157、Rust `src-tauri`、Android 四架构编译、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 241 个文件通过／10 跳过（1540 项通过、142 项按环境跳过，含新增 `online-protocol.test.ts` 4 项、`online-account.test.ts` 6 项、RPM 15/16 根插件校验与 28 项新 `data-skin` 覆盖校验）；`src-tauri` 51 项 Rust 单元测试全过（含 `online_vault` 本地回环登录／令牌文件守卫／实名摘要及 10 条 `Callers::TrustFrame` 专属 `host.online.*` 路由守卫），Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）接入 `ureq 3.5.2` + `rustls` 编译核验通过；Linux WebKitGTK 原生宿主冒烟 29/29 通过（含信任页凭据保险库访问与外壳口令直调拒绝）、完整原生契约 576 项通过／12 跳过／0 失败；Android 14 模拟器、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView 均按本轮源码重建隔离调试包（核验 `rpm.manifestHash`、顶栏线路胶囊、设置页「下载线路」「账号」解锁与「原生宿主隔离」标识），各通过 `online-protocol.test.ts`（4 项）＋`online-account.test.ts`（6 项）共 10/10 项共享契约（0 跳过／0 失败）。Phase 5 状态更新为「实现中」，第 2–4 批（热更新、活动社交、扭蛋支付）待实现 | `online-protocol.test.ts`、`online-account.test.ts`、`src-tauri/src/online_vault.rs`、`linux-webdriver.mjs` 与各端原生报告 |
| 2026-11-23 | 剧情多指手势扩展（双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP）；Node + 系统 Edge 157、Linux WebKitGTK、Android 14 模拟器（WebView 113 含自动化 CDP 实景多指）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 237 个文件通过／10 跳过（1519 项通过、142 项按环境跳过，含新增 `multi-touch-gestures.test.ts` 3 项及真实 Blink 被动监听 `cancelable: false` 边界回归）；Linux WebKitGTK 完整原生契约 566 项通过／12 跳过／0 失败；Android 14 模拟器、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView 均按本轮源码重建隔离调试包（核验 `rpm.manifestHash`），各通过 `multi-touch-gestures.test.ts`（3 项）＋`two-finger-tap.test.ts`（4 项）＋`input-scheme.test.ts`（4 项）共 11/11 项共享契约（0 跳过／0 失败）；Android 14 模拟器打包应用另以自动化 CDP 多指输入在内置短篇实景通过全部五项新手势、双指轻点关窗与捏合缩放拒收。`src-tauri/` 未改动；实体手柄、Android 物理真机与人手触控、macOS 历史 Pixi WebGL 复验与 iOS 仍待验 | `multi-touch-gestures.test.ts`、`two-finger-tap.test.ts`、`input-scheme.test.ts`、`linux-webdriver.mjs` 与各端原生报告 |
| 2026-11-23 | 宿主后端 `host:backend@1` 选择持久化与独立设置「宿主与平台」切换；Node + 系统 Edge 157、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 235 个文件通过／10 跳过（1515 项通过、140 项按环境跳过，含新增 `host-backend-persistence.test.ts` 3 项、RPM `selectPolicy: 'never'` 与皮肤名覆盖校验）；Linux WebKitGTK 完整原生契约 563 项通过／12 跳过／0 失败；Android 14 模拟器、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView 均按本轮源码重建隔离调试包（核验 `rpm.manifestHash` 与设置页「宿主与平台」UI），各通过 `host-backend-persistence.test.ts`（3 项）＋`host-switch.test.ts`（7 项）＋`platform.test.ts`（9 项）共 19/19 项共享契约（0 跳过／0 失败）。`src-tauri/` 未改动；其余多指手势、实体手柄、Android 物理真机与人手触控、macOS 历史 Pixi WebGL 复验与 iOS 仍待验 | `host-backend-persistence.test.ts`、`host-switch.test.ts`、`platform.test.ts`、`linux-webdriver.mjs` 与各端原生报告 |
| 2026-11-23 | 第三方输入方案实现位 `input:scheme@1` 首批；Node + 系统 Edge 157、Linux WebKitGTK、Android 14 模拟器（WebView 113）、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 233 个文件通过／10 跳过（1510 项通过、139 项按环境跳过，含新增 `input-scheme.test.ts` 4 项、RPM 元数据与皮肤名覆盖校验）；Linux WebKitGTK 完整原生契约 560 项通过／12 跳过／0 失败；Android 14 模拟器、Windows 11 WebView2 157 与 macOS 15.8.3 WKWebView 均按本轮源码重建隔离调试包（核验 `rpm.manifestHash` 与设置页输入方案 UI），各通过 `input-scheme.test.ts`（4 项）＋`story-keyboard.test.ts`（3 项）共 7/7 项共享契约（0 跳过／0 失败）。`src-tauri/` 未改动；实体手柄、Android 物理真机与人手触控、macOS 历史 Pixi WebGL 复验与 iOS 仍待验 | `input-scheme.test.ts`、`story-keyboard.test.ts`、`linux-webdriver.mjs` 与各端原生报告 |
| 2026-11-22 | 双指轻点返回首批；Node + 系统 Edge 157、Edge 双源实时多指、Linux WebKitGTK、Windows 11 WebView2 157、Android 14 模拟器（WebView 113）与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 1503 项通过、138 项按环境跳过；Linux 完整原生契约 556 项通过、12 项跳过；Windows 11 WebView2、Android 14 模拟器与 macOS 15.8.3 WKWebView 各通过 4/4 项双指轻点共享契约（0 跳过）。Edge 双源网页与 Android 14 模拟器打包应用另以自动化 CDP 多指输入验证内置故事、分支选项、滑动／捏合／长按拒收与独立信任页隔离。Android 物理真机与人手触控未纳入自动化实测，保持待验 | `two-finger-tap.test.ts`、`linux-webdriver.mjs` 与各端原生验收报告 |
| 2026-11-22 | 应用级离线模式与信任页批准按钮刷新修复；桌面浏览器双 HTTPS 源、Linux WebKitGTK、Windows 11 WebView2 157、Android 14（WebView 113）与 macOS 15.8.3 WKWebView | `pnpm run typecheck` 通过，`pnpm test` 共 1490 项通过、129 项按环境跳过；实际断网专项在浏览器（6/6）、Linux（4/4，另含冒烟 27/10）、Windows 11（5/5）、Android 14（6/6）与 macOS 15.8.3（6/6，含 120ms 常规按压跨刷新批准）全过；真实原生 WebView 配合持久化存储与模拟网络传输核验云队列单次同步，Linux 完整契约 545 通过／12 跳过，Windows 与 Android 云契约各 10/10 通过，macOS 定向云队列用例通过。`src-tauri/` 未改动 | `offline-web.mjs`、`linux-webdriver.mjs`、`save-cloud.test.ts`、`trust-dialog.test.ts` 与各端原生报告 |
| 2026-11-22 | Android 14 x86_64 模拟器，页面重建 | 配置重建与后台释放后返回均完成握手；按一次返回仅关闭存读档面板。另以系统字体粗细变化触发重建，读回原槽并成功写入新槽 | Android 系统生命周期测试、日志与 WebView 操作记录 |
| 2026-11-22 | Windows 11 原生 WebView2，首批统一剧情输入 | 5 项相关契约全部通过，共享套件 533 项通过、4 项跳过。键盘、鼠标和模拟单指点按都进入预期分支，关闭上层弹窗时剧情停留在原台词 | 原生契约与内置短篇操作记录 |
| 2026-11-18 | Save 云存档宿主契约、IndexedDB `DB_VERSION = 4` 离线同步队列、三路冲突裁决、跨端 `SaveBundle` 互导与云端孤儿删除传播；Node + Playwright Chromium、Windows 11 WebView2 157、Linux WebKitGTK、Android 14（API 34 x86_64）与 `macOS-Sequoia` 编译核验 | `pnpm run typecheck` 通过；完整回归 `1444 passed \| 105 skipped`（`test:node` 125 文件通过／5 跳过、`805 passed \| 101 skipped`，`test:web` 94 文件通过／2 跳过、`639 passed \| 4 skipped`）；网页与信任页冒烟各 `6/6`（含 `bootSettled: true` 及篡改 `SaveBundle` fail-closed 拦截验证）；`build:editor`、`build:debug`、`acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过；Linux WebKitGTK（`WebKitWebDriver` + `tauri-driver`）运行共用契约 `511 passed / 12 skipped`（总 523）、宿主冒烟 `27/27`、写出冒烟 `10/10`；Windows 11 WebView2 157 与 Android 14（API 34，WebView `113.0.5672.136`）模拟器各通过共用契约 `519 passed \| 4 skipped`（71 文件通过／2 跳过）、宿主冒烟 `25/25` 与写出冒烟 `10/10`；Android 四架构（`aarch64`／`armv7`／`i686`／`x86_64`）与 `x86_64-apple-darwin`（配合 `macOS-Sequoia` 虚拟机）离线 `cargo check` 通过 | `save-cloud.test.ts`、`cloud-modal.test.ts`、`save-indexeddb.test.ts` 与全平台原生契约报告 |
| 2026-11-17 | Save 完整孤儿 GC、`hasTauri()` 子源修复、Linux WebKitGTK W3C WebDriver 自动化与 Android 14 原生验证；Node + Edge 157、Windows 11 WebView2 157、Linux WebKitGTK、Android 14（API 34 x86_64） | `pnpm run typecheck` 通过；完整回归 `1427 passed \| 102 skipped`（`test:node` 124 文件 800 通过／98 跳过，`test:web` Edge 157 无头 92 文件 627 通过／4 跳过）；网页与信任页冒烟各 `6/6`（含 `bootSettled: true`）；`build:release`、`scan:release`、`build:editor`、`build:debug` 通过；`acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过；Linux WebKitGTK（`WebKitWebDriver` + `tauri-driver`）运行共用契约 `503 passed / 12 skipped`（总 515）、宿主冒烟 `27/27`、写出冒烟 `10/10`；Windows 11 WebView2 157 与 Android 14（API 34，WebView `113.0.5672.136`）模拟器各通过共用契约 `511 passed \| 4 skipped`（70 文件通过／2 跳过）、冒烟 `25/10` 及 Android 首屏视觉核验；Android 四架构与 `x86_64-apple-darwin` 离线 `cargo check` 通过 | Save GC 契约／IDB／模态测试、`linux-webdriver.mjs` 与原生契约报告 |
| 2026-11-17 | Guard 细粒度策略树、AOP 运行期代理与 Phase 3 总体验收；Linux（Node + 系统 Edge 157、Rust `src-tauri`／`acgcore`）、Windows 11 WebView2 157、Android 11（API 30 x86_64）与 macOS Sequoia 15.8.3 编译核验 | 完整回归 1411 项通过、101 项按环境跳过（`test:node` 794 通过／97 跳过，`test:web` Edge 157 无头 617 通过／4 跳过）；网页与信任页双源冒烟 6／6 项通过；Windows 11 WebView2 157 原生共用契约 504 项通过、4 项按条件跳过（含新增 5 项运行期代理与 `ask-on-use` 提权契约），原生宿主冒烟 25 项、写出冒烟 10 项通过；Linux `acgcore` 16 项与 `src-tauri` 49 项 Rust 单元测试全部通过，Linux 原生调试宿主、`x86_64-pc-windows-gnu`、Android 四架构（`x86_64`／`aarch64`／`armv7`／`i686`）及 `x86_64-apple-darwin` 编译检查通过；Android 11（API 30）模拟器安装调试 APK 并完成原生启动与 `http://tauri.localhost/` 协议响应（内置 AOSP WebView 83 不支持 ES2022 语法，Android 侧共用契约继续由 2026-11-10 MuMu Android 15／WebView 110 的 499 项与 Android 13／WebView 109 记录覆盖）。发布构建与 `scan:release` 扫描零残留。 | Guard 契约、原生契约报告与指南变更记录 |
| 2026-11-10 | 伤害实现选择、公式组合、推演与结果记录 | 完整回归 1392 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 499 项共用契约通过、4 项按条件跳过，包含全部 9 项伤害实现契约。类型检查、前端及两端原生构建通过；界面表现验证来自系统 Edge，Android 为模拟器。 | Battle 伤害实现契约与原生报告 |
| 2026-11-10 | 主动技能等级交界、schema 2 技能依赖与实际重启 | 完整回归 1365 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项按条件跳过。两种宿主均完成三个实际重启阶段，每阶段觉醒与技能用例各 1 项通过，合计每宿主 6 项、无跳过。类型检查、前端与两端原生构建通过。 | Battle／Growth／Save 契约及原生报告 |
| 2026-11-10 | 觉醒依赖存档与跨重启缺定义保护；Node／系统 Edge、Windows、Android | 完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。 | Growth／Save 接口与原生报告 |
| 2026-11-10（保护补充前） | Growth 觉醒、装备、技能强化；Node／系统 Edge、Windows WebView2 158、MuMu Android 15／WebView 110 | 完整回归 1322 项通过、87 项跳过；两种原生宿主各 468 项通过、2 项跳过，含新增 13 项共用契约；类型检查、前端与两端原生构建通过；页面键盘在系统 Edge 验证，跨重启缺定义保护待设计审阅 | 根 README、Growth 接口页与原生契约报告 |
| 2026-11-07 | Growth／Battle 显式数值交界；属性、可选等级、公式、撤层、序列与 Save；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1296 项通过、84 项跳过（临时指定浏览器测试端口）；两种真实宿主各 455 项通过、2 项跳过，含全部 7 项交界契约与存档后再次开局；类型检查、前端调试构建与两端原生构建通过 | 根 README、Battle／Growth 接口页与当前源码、原生契约报告 |
| 2026-11-07 | Battle 奖励表、解析机制、幂等领取、结算页、序列与 Save 往返；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1277 项通过、83 项跳过（临时指定浏览器测试端口）；两种真实宿主各 448 项通过、2 项跳过，含全部 5 项奖励契约与真实存档往返；类型检查、前端调试构建与两端原生构建通过 | 根 README、Battle 接口页与当前源码、原生契约报告 |
| 2026-11-07 | Collection 图鉴、任务、商店、购买事务与 Save 往返；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1266 项通过、82 项跳过（临时指定浏览器测试端口）；两种真实宿主各 443 项通过、2 项跳过，Collection 与存档往返均通过；类型检查、前端调试构建与两端原生构建通过 | 根 README、Collection 接口页与当前源码、契约记录 |
| 2026-11-06 | Growth 等级、强化、公式与消耗机制、显式旗标、养成页与 Save 往返；Battle 策略替换生命周期；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1252 项通过、81 项跳过（临时指定浏览器测试端口）；两种真实宿主各 438 项通过、2 项跳过，Growth 与策略替换契约均通过；类型检查、前端调试构建与两端原生构建通过 | 根 README、Growth 接口页与当前源码、契约记录 |
| 2026-11-05 | Explore 地图、表现、会话内道具、寻路、界面与剧情导航；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1228 项通过、80 项跳过；两种真实宿主各 432 项通过、2 项跳过，Explore 两份共用契约均通过；类型检查、前端调试构建与两端原生构建通过；浏览器覆盖真实键盘与图片纹理 | 根 README、Explore 接口页与当前源码、契约记录 |
| 2026-11-05 | Battle S5 完整范围：C2、属性／统计、AUTO、会话内序列；Node、系统 Edge、Windows WebView2、MuMu Android 15／WebView 110 | 完整回归 1204 项通过、80 项跳过；两种真实宿主各 424 项通过、2 项跳过，场景、AUTO 与序列契约均通过；类型检查与两端原生构建通过 | 根 README 与当前源码、契约记录 |
| 2026-11-05 | Extra 受控生命周期：Node、系统 Edge、Windows WebView2、标准 Android 13／WebView 109 | 完整回归 1173 项通过、80 项跳过；两种真实宿主各 420 项通过、2 项跳过，Extra 的 7 项均通过；类型检查、前端与两端原生构建通过 | 当前工作树根 README 与私有验收记录 |
| 2026-11-04 | Phase 2 真实章节与原生写出：Windows WebView2 157、MuMu Android 15／WebView 110 | 各 409 项通过；真实信任页、两条分支、三组原生包与全部文件摘要、5 个模型、16 条语音及非零 PCM 调度通过，三类错误为零；Android 截图仍为黑帧，不计为视觉验收通过 | 当前工作树根 README 与仓库外私有验收记录 |
| 2026-11-04 | Phase 2 视觉补验：标准 Android 13 x86_64、WebView 109、主显示器 | 同一真实章节验收 409 项通过；实际显示器截图可见背景与真实模型。CDP 截图省略 WebGL 层，不作为渲染失败依据 | 仓库外私有验收记录 |
| 2026-11-04 | Phase 2 立绘切换：系统 Edge、Windows WebView2 157、MuMu Android 15／WebView 110 | 三种环境各 86 项检查通过；插件分类、同一立绘 ID 双向切换、真实模型像素及覆盖后重新挂载通过，三类错误均为零；未覆盖完整真实章节、真实信任页与原生磁盘，热失效未自动重取模型 | 当前工作树根 README 与仓库外私有验收记录 |
| 2026-11-04 | Phase 2 内置资产整体替换及当前共用契约：Node、系统 Edge、Windows WebView2 157、MuMu Android 15／WebView 110 | 完整回归 1160 项通过、79 项跳过；两种真实宿主共用契约各 413 项通过、2 项跳过，均含资产替换与 Battle S5 首批 | 当前工作树根 README 与指南变更记录 |
| 2026-10-19 | 信任页返回键、恢复默认与皮肤修复后：Windows Node + 系统 Edge；类型检查 | 981 项通过、76 项跳过；类型检查通过 | 固定代码基线中的根 README，历史记录 |
| 2026-10-19 | Android 模拟器：API 33 x86_64、WebView 109，信任页返回键与配置变化 | 12 项通过；信任管理页关闭不退底层导航栈，系统字体大小与显示密度变化未重建 Activity，原生桥与返回键继续工作 | 固定代码基线中的根 README，历史记录 |
| 2026-10-19 | 同一 Android 模拟器：宿主／写出冒烟与共用契约 | 冒烟 25／10 项通过；共用契约 395 项通过、2 项按条件跳过 | 固定代码基线中的根 README，历史记录 |
| 2026-10-19 | 系统 Edge：默认皮肤与外壳冒烟 | 导航、设置、12 个内置界面皮肤名，以及浅深主题下对话框、存读档与历史面板均有通过记录 | 固定代码基线中的根 README，历史记录 |
| 2026-10-19 | Battle 三个机制插槽的载荷与校验落地后，`pnpm test` | 966 项通过、76 项跳过；新增 8 项载荷校验用例，未记录原生 WebView 复跑 | 机制插槽载荷实现提交说明 |
| 2026-10-19 | Battle 运行载荷与状态机落地后，`pnpm test` | 958 项通过、76 项跳过；新增 11 项覆盖种子、封装、回滚、终局、单次结算、隔离与可重放 | 根 README、运行载荷实现提交说明 |
| 2026-10-19 | 内置默认皮肤：系统 Edge 与 Android 模拟器 | 首启套用、明确不换皮后刷新不回落、选回恢复；两端均显示默认皮肤与两个章节 | 根 README |
| 2026-10-18 | 共享随机算法：Windows Node + 系统 Edge；类型检查 | 948 项通过、76 项跳过；类型检查通过 | 根 README |
| 2026-10-18 | 导航、独立设置与皮肤：Windows Node + 系统 Edge | 936 项通过、76 项跳过；既有系统 Edge 冒烟覆盖导航、设置和 12 个内置界面的皮肤名 | 根 README |
| 2026-10-18 | Windows Rust 宿主／acgcore | 宿主后续回归 46 项通过；acgcore 既有记录 16 项通过 | 根 README（两项非同一轮执行） |
| 2026-10-18 | Windows WebView2 156：共用契约；调试版宿主与写出冒烟 | 契约 393 项通过、2 项按条件跳过；既有冒烟分别为 25 项、10 项通过 | 根 README、远程调试实现提交说明 |
| 2026-10-18 | Android：Kotlin 在途配额与销毁处理 | `:app:compileArm64DebugKotlin` 编译通过 | 根 README |
| 2026-10-18 | Android 模拟器：API 33 x86_64、WebView 109；来源桥按请求体原文限长之后 | 宿主／写出冒烟 25 项／10 项通过；共用契约 387 项通过、2 项按条件跳过 | 根 README |
| 2026-10-18 | Android 13、WebView 128、Intel 平台：x86_64 原生 | 宿主／写出冒烟 25 项／10 项通过；共用契约 393 项通过、2 项按条件跳过 | 根 README |
| 2026-10-18 | 同一 Android 环境：强制 armeabi-v7a 32 位转译 | 启动就绪；宿主／写出冒烟 25 项／10 项通过；这不是 ARM 设备原生运行证据 | 根 README |
| 2026-10-18 | Android 32 位编译：`armv7-linux-androideabi`、`i686-linux-android` | 两个目标离线 `cargo check` 通过；i686 无设备实测 | 根 README |
| 2026-10-18 | Android 模拟器：API 33 x86_64、WebView 109，物理返回键 | 11 项通过：主页吸收、设置退栈、剧情菜单、隐藏对话框先恢复、模态先关闭；全程未退出 | 根 README |
| 2026-10-18 | Linux（WSL）：仅 `fsguard` 的 unix 文件路径 | 单独编译并通过 5 项；未覆盖整套 Tauri 宿主 | 根 README |
| 2026-10-18 | 上次文档基线：Windows Node + 系统 Edge／文档站检查 | 881 项通过、74 项跳过；当时的类型、文档构建、内容与链接检查通过 | 上次本站状态页 |
| 2026-10-17 | Linux（WSL）：Node、WebKit、Firefox | 414 项、391 项（跳过 6 项）、395 项通过；修复前基线，不作为当前验证结论 | 根 README |
| 2026-10-16 | Phase 1：Windows WebView2／Android WebView 109 | 共用契约分别 300 项／144 项通过 | 根 README |

上述 Edge、WebView 与原生记录来自框架回归。浏览器页面实测与兼容性测试使用 Playwright，项目已有回归脚本继续保留；工具连接、测试执行与具体结果分别记录。

## 测试层级

| 层级 | 位置 | 覆盖内容 | 是否算两端证据 |
| :--- | :--- | :--- | :---: |
| 单元测试 | `test/unit/` | 纯函数、解析、边界条件 | 否 |
| 契约测试（Node） | `test/contract/` 的 node 项目 | 无浏览器依赖的契约路径 | 否；是回归补充 |
| 契约测试（Web） | `test/contract/` 的 web 项目 | 浏览器环境下的同一契约 | 是（网页侧） |
| 界面测试 | `test/ui/` | 外壳与渲染交互，只在浏览器运行 | 否 |
| Rust 测试 | `src-tauri/`、`acgcore/` | 宿主路由、文件守卫、解码与子集化 | 否 |
| 宿主共用契约 | `pnpm run test:tauri` 与 `test/host/` | 在真实 WebView 运行共用契约包 | 是（宿主侧） |
| 宿主冒烟 | `test/host/` | 真实 Tauri 宿主的装载、播放、写出与信任流程 | 仅证明覆盖到的宿主流程 |
| 产物扫描 | 构建流程 | 发布产物中的 dev 挂载符号、调试通道残留 | 否 |

「两端契约测试」指网页与真实 Tauri 宿主中的共用契约。Node 项目、Rust 测试、宿主冒烟与产物扫描分别补充不同证据，不能互相代替，也不能单独把阶段推成「已完成」。

## 各阶段证据

| 阶段 | 主要测试文件 | 说明 |
| :--- | :--- | :--- |
| Phase 0 | `kernel.test.ts`、`guard.test.ts`、`manifest.test.ts`、`signing-list.test.ts`、`host-switch.test.ts`、`dropped-input.test.ts`、`listing-limit.test.ts`、`boot-deadline.test.ts`、`web-origins.test.ts`、`registry-incremental.test.ts` | 装载、拒绝、签名、宿主切换、启动期限、网页源与输入边界 |
| Phase 1 | `ir.test.ts`、`isolated-codec.test.ts`、`translate.test.ts`、`asset.test.ts`、`scriptplay.test.ts`、`chapters.test.ts`、`i18n.test.ts`、`notify.test.ts`、`save.test.ts`、`author.test.ts` | IR、隔离翻译、播放、章节、语言、通知与存档 |
| Phase 2 | `asset-media.test.ts`、`isolated-media.test.ts`、`stage.test.ts`、`stage-director.test.ts`、`audio.test.ts`、`text.test.ts`、`text-fonts.test.ts`、`graphemes.test.ts`、`autoplay.test.ts`、`presentation.test.ts` | 表现层、音频、媒体取消、文本分段与字体、演出改写 |
| Phase 3 | `battle.test.ts`、`battle-runtime.test.ts`、`battle-mechanisms.test.ts`、`battle-sequence.test.ts`、`battle-policy.test.ts`、`battle-rewards.test.ts`、`battle-reward.test.ts`、`battle-growth.test.ts`、`extra.test.ts`、`explore-data.test.ts`、`explore.test.ts`、`explore-command.test.ts`、`explore-screen.test.ts`、`growth-data.test.ts`、`growth.test.ts`、`growth-screen.test.ts`、`collection.test.ts`、`collection-screen.test.ts`、`random.test.ts`、`platform.test.ts`、`story-screen.test.ts`、`screen-host.test.ts`、`skin-pipeline.test.ts`、`skin-engine.test.ts`、`skin-coverage.test.ts`、`skin-hit-area.test.ts` | 战斗载荷与边界、场景与会话内序列、奖励领取与结算页、数值交界、策略替换生命周期、Extra 生命周期、Explore 数据／服务／导航／界面、Growth 数据／公式／强化／存档／页面、Collection 图鉴／任务／购买／存档／页面、显式随机状态、导航与界面实现、皮肤应用及覆盖 |
| Phase 4（实现中） | `save-gc.test.ts`、`save-indexeddb.test.ts`、`gc-modal.test.ts`、`save-cloud.test.ts`、`save-inheritance.test.ts`、`save-auto-quick.test.ts`、`skin-coverage.test.ts`、`performance-tier.test.ts`、`reduced-motion.test.ts`、`story-keyboard.test.ts`、`gamepad.test.ts`、`two-finger-tap.test.ts`、`multi-touch-gestures.test.ts`、`input-scheme.test.ts`、`host-backend-persistence.test.ts`、`linux-webdriver.mjs` | 孤儿 GC、云存档、自动／快速存档槽、控件级皮肤、周目继承、画质分级、减少动态效果、应用级离线模式、宿主后端本机持久化、统一剧情输入／改键／手柄／六项多指手势与 `input:scheme@1` |
| Phase 5（已完成） | `online-protocol.test.ts`、`online-account.test.ts`、`online-hotfix.test.ts`、`online-liveops-social.test.ts`、`online-gacha-payment.test.ts`、`src-tauri/src/online_vault.rs`、`tauri-smoke.js` | 全四批开放 REST/JSON v1 协议（36 端点）、32 项集中错误码、`net:transport@1`、`online:resolve-endpoint`、17 条 `Callers::TrustFrame` 限定 `host.online.*` 路由、`account:auth`、`update:hotfix`（禁改大插件／RPM 双重硬守卫）、`liveops:*`、`social:*`、`gacha:*`（含 `gacha:resolve-pool`、`gacha:rng@1`）、`payment:*`（`payment:provider@1` 与 Rust 回环／独立源 HMAC-SHA256 回调核验、绝不改动单机 Save）及顶栏／设置全套 UI |
| Phase 6（已完成） | `author.test.ts`、`editor-datapack.test.ts`、`editor-workshop.test.ts`、`editor-images.test.ts`、`editor-languages.test.ts`、`editor-media.test.ts`、`editor-ops.test.ts`、`editor-telemetry.test.ts`、`editor-skins.test.ts`、`editor-project.test.ts` | 文档与项目模型、双向编辑、工坊签名、媒体／本地化／皮肤工作区、运营与匿名埋点、整项目导出读回；浏览器与四端原生验收范围见上方逐批记录 |

测试文件存在不代表覆盖完整；具体覆盖范围以测试断言与出口条件核验记录为准。

## 平台覆盖矩阵

下表保留 Phase 0–3 与早期 Phase 4 的分端历史覆盖，主要套件数量来自 2026-11-17，macOS 离线专项来自 2026-11-22；这些数量不是当前全量回归总数。后续自动／快速存档、在线与创作工坊的验收范围以本页上方逐批测试记录为准。

| 环境 | Phase 0 | Phase 1 | Phase 2 | Phase 3 | 说明 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Linux／Windows：Node + 系统 Edge | 通过 | 通过 | 契约通过 | 通过 | 2026-11-17 完整回归 `1427 passed \| 102 skipped`，覆盖 Phase 0–3 及 Phase 4 孤儿 GC 全部已登记单元、契约与 UI 测试；网页与信任页冒烟 `6/6`（含 `bootSettled: true`） |
| Windows WebView2 | 通过 | 通过 | 共用契约与真实章节功能已复跑 | 通过 | Windows 11 WebView2 157 共用契约 `511 passed \| 4 skipped`（70 文件通过／2 跳过），含孤儿 GC 契约；宿主／写出冒烟 `25/10` 通过；立绘切换 86 项、真实章节 409 项通过 |
| Android x86_64 WebView | 通过 | 通过 | 共用契约、真实章节与视觉证据已通过 | 通过 | Android 14（API 34，WebView `113.0.5672.136`）模拟器跑通共用契约 `511 passed \| 4 skipped`（70 文件通过／2 跳过）、冒烟 `25/10` 并完成首屏视觉核验；MuMu Android 15／WebView 110 与标准 Android 13／WebView 109 已验证；Android 11（API 30）AOSP WebView 83 低于 ES2022 要求 |
| Android armeabi-v7a 转译 | 冒烟 | 冒烟 | 未逐项记录 | 未逐项记录 | 仅启动及两个冒烟结果，不是 ARM 真机或完整契约证据 |
| Linux：Node／WebKit／Firefox | 历史通过 | 历史通过 | 未完整记录 | Edge／Chromium 通过 | 2026-11-17 Linux 下 Node 与系统 Edge 157 无头完整回归 `1427 passed \| 102 skipped`；WebKit／Firefox 仍为早期基线 |
| Linux：Tauri 原生 | WebDriver 自动化已通过 | WebDriver 自动化已通过 | 共用契约已通过 | 已通过 | `acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过；经 `WebKitWebDriver` + `tauri-driver`（`pnpm run test:tauri:linux*`）在真实 WebKitGTK 调试窗跑通共用契约 `503 passed / 12 skipped`（总 515）、宿主冒烟 `27/27` 与写出冒烟 `10/10` |
| macOS 15.8.3（Intel 虚拟机） | 调试窗口启动与握手通过 | 完整契约见右栏 | 完整契约见右栏 | 完整契约见右栏 | 应用级离线冷启动、常规按压信任审批、补包续玩及真实 WKWebView 云队列续传 6 项全过。历史三项 Pixi WebGL 用例（画质分级、舞台重建、独立战斗舞台减少动态效果）仍待有稳定 WebGL 的 Mac 复验 |
| iOS | 待验 | 待验 | 待验 | 待验 | 尚无设备上的原生运行记录 |

## 设备缺口与验证边界

以下区分 Phase 4 尚未完成的设备验收、已有自动化记录及其适用范围：

- **Android 实体手机**。页面重建、系统返回与存读档已在 x86_64 模拟器验证，实体设备记录待补。
- **Android 架构与低版本 WebView 范围**：`x86_64`、`aarch64`、`armv7`、`i686` 四架构均已通过离线编译检查；`armeabi-v7a` 的已有运行记录使用转译，不能据此宣称所有 ARM 真机已验证；未更新系统 WebView 的 Android 11 AOSP（WebView 83）不支持前端 ES2022 语法，运行环境需具备支持 ES2022 的现代 WebView（如已验证的 WebView 109／110／128）。
- **Linux 版 Tauri 宿主自动化（已覆盖）**：以下为 2026-11-17 记录，后续增量见上方测试记录。`acgcore` 16 项与 `src-tauri` 49 项 Rust 测试通过，且已通过 `test/host/linux-webdriver.mjs`（`pnpm run test:tauri:linux` / `test:tauri:linux:smoke` / `test:tauri:linux:pack-writer`）经 `WebKitWebDriver` + `tauri-driver` 在真实 WebKitGTK 调试窗跑通共用契约 `503 passed / 12 skipped`（总 515 项）、宿主冒烟 `27/27` 与写出冒烟 `10/10`（同步修复了自定义协议源 `trust://localhost` iframe 中 `hasTauri()` 未识别 `__ADV_HOST_INVOKE__` 的缺陷）。
- **macOS 与 iOS**。macOS 已有完整窗口运行记录，画质分级、舞台重建和战斗舞台减少动态效果这三项 Pixi 用例仍需在有稳定 WebGL 的 Mac 上复验。iOS 尚待设备验收。
- **真实输入设备**：标准手柄、剧情键盘改键与六项剧情多指手势均已通过网页与四端原生自动化契约，Edge 与 Android 14 模拟器另完成自动化 CDP 多指实测；实体手柄和 Android 物理真机人手触控仍待验收。
- **真实在线环境**：Phase 5（开放协议、账号认证、分发热更新、活动邮箱社交、扭蛋与支付）全部四批已通过网页与四端原生共享契约并完成阶段收口，测试一律使用可复现回环替身服务，文档示例统一使用 `https://api.example.invalid`，绝不把生产凭据或内部端点写进仓库与文档。

## 复跑与状态更新

阶段状态只在以下条件满足时更新：

1. 写文档前先读取上次内容基线并固定本次代码提交；旧基线可追溯时核对增量，不可追溯时改做当前源码、契约、测试与页面的逐项对照，明确实际覆盖范围，不虚报历史提交审查；未提交实现单独处理；
2. 保留既有 `pnpm test`、类型检查、Rust、原生共用契约及冒烟脚本，按改动范围运行并分项记录；
3. 浏览器页面实测与兼容性验证使用 Playwright，分别确认连接与具体测试结果；
4. 把测试日期、代码范围、环境、结果与来源补进记录，避免把历史结果写成本轮重跑；
5. 对照阶段出口逐项核验；只有两端证据与出口条件都齐备，才把状态改为「已完成」。

Phase 0–3、Phase 5 与 Phase 6 均为「已完成」。Phase 2 的完整真实章节、信任页与原生读回，Phase 3 的五大玩法与导航皮肤，以及 Phase 5 全四批在线契约均有对应的历史出口记录。Collection 可选静态任务奖励已在后续批次补充；兑换与跨进程玩法续玩仍不属于既有交付。Phase 6 的编辑、工坊、资源与语言工作区、运营与埋点及整项目导出读回已完成浏览器和四端原生验收，仅随编辑器构建分发。

**Phase 4 保持「实现中」**：孤儿 GC、云存档、自动／快速槽、输入方案、宿主后端选择、控件级皮肤、画质分级、减少动态效果与应用级离线模式已有软件与原生宿主记录。实体手柄、Android 物理真机人手触控、macOS 三项历史 Pixi WebGL 复验与 iOS 设备验收仍待完成；无害 SW 夹具的三引擎通过不扩大这些硬件验收范围。

## 已知环境问题

- Linux 版 Chromium 在 WSL 镜像网络下大量并发加载模块时不稳定；同一引擎在 Windows Edge 上全部通过，因此记为环境问题，而不是契约失败。
- 没有系统 Edge 的环境可改用 Playwright 自带浏览器；WSL 镜像网络下需要调整测试主机地址，并在跑测试前移除代理变量。
- 宿主冒烟需要以调试版启动宿主并连接调试通道；发布版不注册、不监听调试接口。
- Windows 的 WebView2 远程调试参数已由 `debug-channel` 宿主显式设置，保留既有宿主回归脚本的连接方式；发布构建不开放该调试通道。
- Android 请求桥按 `args` 原文字节数限制 JSON 请求体；对应 Kotlin 编译与 x86_64 模拟器冒烟已有记录。编译通过、模拟器运行与实体设备验证仍须分别记录。

## 相关页面

- [阶段总览](/phases/)
- [Phase 0](/phases/phase-0)
- [Phase 1](/phases/phase-1)
- [Phase 2](/phases/phase-2)
- [Phase 3](/phases/phase-3)
- [Phase 4–6](/phases/phase-4-6)
- [快速开始](/guide/)
- [安装、运行与构建](/guide/install)
- [故障排查](/guide/troubleshooting)
- [参与贡献](/project/contributing)
