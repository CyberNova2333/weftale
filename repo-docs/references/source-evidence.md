# Weftale 源码证据

这是调查台账：记录本指南中启动主链与核心机制解释所依赖的源码依据与核对边界，不能替代真实运行或双端验收日志。此前源码调查锚点为 `b491efb0`，涵盖自动／快速存档槽、IndexedDB `DB_VERSION = 5`、云同步／包导出隔离与外壳三分页签。本次内容快照复核以 `43863b8e` 的已提交行为为语义边界，补正审计字段、接口名与验证范围；旧全站基线在当前提交图中缺失，因此不声称完成了缺失基线以来的逐提交审查，也不把历史验收计作本次重跑。

## 两遍源码调查日志（Evidence Traversal Log）

| 轮次 | 目的 | 已核查源码与配置证据 | 对行为模型的修正与确认 |
| --- | --- | --- | --- |
| 第 1 轮（Pass 1） | 建立输入、状态转移与主输出路径 | `package.json`、`vite.config.ts`、`build/rpm-plugin.ts`、`src/boot/main.ts`、`src/boot/trust.ts`、`src/core/kernel/index.ts` | 确认 `runtime`（15 根插件）与 `editor`（16 根插件含 `author`）构建清单差异；确认单点宿主判定位于 `src/boot/` |
| 第 2 轮（Pass 2） | 反查异常分支、孤儿依赖与核心不变式 | `src/boot/deadline.ts`、`src/shared/rpm.ts`、`src/core/kernel/manifest.ts`、`src/core/kernel/inspect.ts`、`src/core/kernel/guard/judge.ts`、`src/core/kernel/loader.ts`、`test/unit/layering.test.ts`、`test/unit/rpm.test.ts`、`test/unit/boot-deadline.test.ts` | 确认 `BootRun` 对超时后滞后登记撤销的就地阻断机制；确认 `inspect` 与无状态 `judge` 的职责拆解及 `test/unit/layering.test.ts` 机械守卫 |

## 证据表

| Claim | Evidence | Confidence | Caveat | Used by |
| --- | --- | --- | --- | --- |
| `runtime` 含 15 个根插件，`editor` 额外含 `author` 共 16 个 | `build/rpm-plugin.ts` 与 `test/unit/rpm.test.ts`（`loadContracts('runtime')` / `loadContracts('editor')`） | Confirmed | 当前代码全部 16 个根插件均已建立 `contract.ts` 并进入 RPM | [构建期 RPM 与 60 秒启动期限](../modules/rpm-and-boot.md) |
| 构建期与运行期对 RPM 计算同一 JCS + SHA-256 摘要 | `src/shared/rpm.ts`（`computeManifestHash`、`hashedRpmFields`、`isRpmShape`） | Confirmed | 形状中出现任何未知字段即 fail-closed 拒绝 | [构建期 RPM 与 60 秒启动期限](../modules/rpm-and-boot.md) |
| 全启动共享 60 秒时限且按 LIFO 逆序清理，滞后登记立即撤销 | `src/boot/deadline.ts`（`BOOT_DEADLINE_MS`、`withDeadline`）及 `test/unit/boot-deadline.test.ts` | Confirmed | 仅约束启动交接链；就绪后各插件运行时另受生命周期管理 | [主流程](../walkthroughs/one-real-run.md)、[构建期 RPM 与 60 秒启动期限](../modules/rpm-and-boot.md) |
| 单元装载拆为清单校验、逐文件取证、无状态三态裁决与裁剪挂载 | `src/core/kernel/{manifest,inspect,guard/judge,loader}.ts` | Confirmed | 代码单元缺失 `persistence` 或隔离插槽缺 `formats` 均直接拒绝 | [七步单元装载管线与三态 guard 裁决](../modules/loader-and-guard.md) |
| 壳（5173）与信任页（5174）在浏览器和 Tauri 均保持独立源隔离，核心层禁止跨插件与宿主静态导入 | `vite.config.ts`、`src/boot/trust.ts`、`src/host/tauri/ipc.ts` 与 `test/unit/layering.test.ts` | Confirmed | 浏览器端同源策略、`hasTauri()` 双通道判定（兼容 `trust://localhost` 子源）与 `test/unit/layering.test.ts` 机械断言共同守卫 | [分层守卫、双端宿主与独立信任通道](../modules/host-and-trust.md) |
| 首帧后非阻塞 `boot:settled` 调度与封闭 `SaveGcControl`／`SaveCloudControl`／`SaveAutoQuickControl` 交付 | `src/boot/main.ts`、`src/core/save/{slots,data,gc,cloud,cloud-sync,storage,manager,index}.ts`、`test/contract/{save-gc,save-cloud,save-auto-quick}.test.ts`、`test/ui/save-auto-quick.test.ts` | Confirmed | 控制句柄经 `onGcControl`、`onCloudControl` 与 `onAutoQuickControl` 专供内置外壳，`save:slots` 保持 6 个方法且未改动 `src/core/save/contract.ts`，`save:orphans` 仍维持只读，先执行 `cloud.syncNow()` 再执行 `gc.scan()` | [一次真实主流程](../walkthroughs/one-real-run.md) |

## 反证与后续问题

- **反证检查（Falsifying check）**：如果在 `isRpmShape`、`computeManifestHash` 或根入口字节哈希校验失败后界面仍报告 `ready`，或启动超时后已登记的信任通道/上下文未被逆序清理，或新增核心文件跳过 `layering.test.ts` 直接引入 `@tauri-apps/*`，则本文档描述的安全与架构不变式即告失守。
- **下一位读者可能问（Next reader question）**：外部单元挂载后，剧本 IR 虚拟机、PixiJS 舞台演出、战斗与存档之间的数据流与接口契约是什么？这部分内容已按分层由独立契约与架构规范站（[`weftale-spec`](https://docs.cbnv.me/weftale-spec/)）承接，快速上手与常见概念浅解见[表层文档站](../../docs-site/index.md)。

## 覆盖与未追踪范围

- **已覆盖**：构建期 RPM 冻结与双目标差异、60 秒 `BootRun` 启动流水线、Kernel 七步单元装载与 `guard` 三态裁决、`src/boot/` 单点宿主判断、独立源信任通道及机械分层约束。
- **未在本轮重新实跑/未完整拆解**：其余 15 个业务大插件内部完整状态机与 `src-tauri/` 全部 Rust 业务路由仅保留高层职责索引；本次文档体系整修未触发全量 Playwright 浏览器套件或真机/模拟器原生编译验收（历史原生测试归属仍在 `change-log.md` 按原批次区分记账）。

证据状态：除特别标注外，本页基于当前源码已确认。
