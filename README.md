<p align="center">
  <img src="public/brand/weftale.png" alt="Weftale · 织叙" width="96" />
</p>

<h1 align="center">Weftale · 织叙</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPLv3-blue.svg" alt="License: AGPLv3" /></a>
  <a href="https://docs.cbnv.me/weftale/"><img src="https://img.shields.io/badge/Docs-docs.cbnv.me-0ea5e9.svg" alt="Docs" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://docs.cbnv.me/weftale/">在线文档站</a> · <a href="repo-docs/README.md">工程源码指南</a> · <a href="#快速开始">快速开始</a>
</p>

Weftale 是一个基于 **Cordis 4** 插件内核、在现代浏览器与 **Tauri 2** 原生宿主间同构运行的通用 ADV（视觉小说）框架，结合 **PixiJS 8** 与 WebAudio 提供演出、文本、存档及可扩展玩法能力。大插件集合在构建期冻结，第三方仅通过数据包、资源包、插件与 Mod 四档单元在受控插槽与写边机制下扩展功能。

## 核心能力与运行流

- **构建期冻结的 RPM**：全部 16 个大插件均已落地 `contract.ts`（`runtime` 目标包含 15 个运行时根插件，`editor` 目标纳入 `Author` 共 16 个），构建期冻结为不可变清单并在 60 秒启动期内完成 JCS + SHA-256 同算核验。
- **四档扩展与 fail-closed 准入**：数据包、资源包、插件、Mod 按是否含代码及是否产生写边划分边界，装载时经过清单校验、逐文件签名取证、无状态纯函数 `judge` 裁决及裁剪作用域挂载。
- **隔离翻译层与中立剧本 IR v1**：外部输入源在独立 Web Worker 与离线编译的 Rust/WASM（`acgcore`）中解码转译。产物默认写入离线目录，也可选择「仅本次会话」逐包装载；结束会话或卸载翻译器后撤销产物。两种模式均使用标准数据包／资源包与普通准入。
- **资源自动变体**：可选 `.variants.json` 旁文件按交付形态、语言与性能档位选择有序变体；显式变体优先，补入候选、规则或切换语言会使相关缓存失效。
- **应用级离线模式**：网页首次联网打开后，在「运行环境」中查看「离线启动」。显示「可离线使用」后，可以关闭所有窗口，断网重开，继续内置故事或从「离线导入」装载已保存的本机包。仅临时选择的目录或 ZIP 在下次启动时需要重新选择。原生应用安装后即可断网首次启动。
- **双端同构与独立源信任通道**：自动化分层测试守卫 `src/core/` 与 `src/shared/` 零宿主、零跨插件静态引用；浏览器端拆分外壳源（`5173`）与信任源（`5174`），Tauri 使用独立自定义协议源与文件守卫。

## 能力定位与明确不能做什么

| 维度 | 能做到什么程度（已实现能力） | 明确不能做什么（非目标与硬限制） |
| :--- | :--- | :--- |
| 大插件与阶段覆盖 | 全部 `16` 个 `contract.ts` 大插件已落地（`runtime` 15 个、`editor` 含 `Author` 16 个），含完整 Save 孤儿 GC、云存档契约／离线同步队列／跨端存档包互导、10 个本地自动槽与 6 个快速槽、周目继承、Phase 6 `Author` 创作工作室与 Phase 5 `Online` 全部四批能力（账号认证、热更新与禁改 RPM 硬守卫、活动／邮箱／社交、扭蛋与宿主持有凭据支付），60 秒内完成 RPM JCS + SHA-256 核验 | 内置 `Online` 仅提供开放协议与隔离客户端，不附带运营后端或私钥；第三方**不可新增大插件** |
| 宿主权限 (`caps:*`) | 双端开放 `caps:raw-bytes`（T3）与 `caps:fs-read`（T2），隔离翻译与字节读写由主 realm 代理并二次校验 | `caps:net-fetch` **当前不可用**；宿主**绝不交出原生能力句柄**（`createCap` 直接报错） |
| 准入与信任边界 | 四档单元经 7 步装载、ML-DSA-65／SLH-DSA 签名（兼容旧 Ed25519）+ `judge` 无状态三态裁决与独立源（`5174` / Tauri 独立源）授权 | `release` 通道无条件拒收未签名代码单元；严禁皮肤或扩展触碰 `assets/sui/` 安全关键界面 |
| 内容与迁移策略 | 隔离 Worker + `acgcore` 转译外部源为中立 IR v1，内置原创示例「一封晚到的信」 | 仓库**不含**任何第三方剧本/音画素材，也不附带旧版数据目录自动迁移脚本 |

```mermaid
flowchart LR
  A["输入源与外部单元 (ZIP / 目录)"] --> B["隔离翻译与取证 (Worker / acgcore / inspect)"]
  B --> C["无状态 guard 裁决 (allow / pending / reject)"]
  C --> D["独立信任源确认 (5174 / Tauri 独立源)"]
  C --> E["Cordis 内核挂载 (15 runtime / 16 editor)"]
  E --> F["同构演出与存档 (PixiJS 8 / Web / Tauri 2)"]
  D --> C
```

## 快速开始

环境基线：**Node.js 24.x**、`pnpm`、**Rust 1.82+**（需先执行 `rustup target add wasm32-unknown-unknown` 以离线编译 `acgcore`）。

```bash
pnpm install --frozen-lockfile
pnpm run dev
```

启动后即可通过双源开发服务访问外壳界面 `http://localhost:5173` 与独立信任页 `http://localhost:5174`。其他开发、宿主、构建与验证入口见下表：

| 运行或构建模式 | 执行命令 | 说明与文档入口 |
| :--- | :--- | :--- |
| 创作模式预览（含 `Author`） | `pnpm run dev:editor` | 用积木或 IR JSON 编辑剧情，实时预览当前节点，也可从剧图或章节入口试玩。见[安装与运行](docs-site/guide/install.md) |
| Tauri 2 桌面/移动端宿主 | `pnpm tauri dev` | 启动原生调试宿主（开放 9437 调试通道），见[双端支持矩阵](docs-site/guide/platforms.md) |
| 生产网页构建（拆分独立源） | `pnpm run build:web` | 生成相对基址产物与 CSP 清单，见[安装与运行](docs-site/guide/install.md) |
| 发布构建与安全标记扫描 | `pnpm run build:release` | 配合 `pnpm run scan:release -- dist/` 检查发布产物，见[排错手册](docs-site/guide/troubleshooting.md) |
| 类型检查与契约单元测试 | `pnpm run test:node` | 配合 `pnpm run typecheck`、`test:web` 与 `test:tauri` / `test:tauri:linux` 验证分层与双端宿主契约，见[源码指南](repo-docs/README.md) |
| 静态文档站开发与构建 | `pnpm --dir docs-site run docs:dev` | 本地 `5175` 预览表层文档站，见[文档站维护说明](docs-site/README.md) |

## 选型前常见问题

### 只做网页端开发也需要安装 Rust 工具链吗？

需要。构建配置会在本地通过内置插件离线编译 `acgcore` 到 `wasm32-unknown-unknown`，供浏览器端隔离翻译 Worker 使用，不依赖远端编译服务。

### 第三方包能动态新增大插件或绕过信任弹窗吗？

不能。大插件名单在构建期写入 `rpm.json` 且启动时逐字节校验入口哈希；外部代码与未签名单元必须经 `judge` 三态裁决与独立源信任页授权，超时或异常一律逆序回滚。

### 为什么 runtime 有 15 个插件，而 editor 有 16 个？

架构设计共 16 个大插件并已全部建立 `contract.ts` 与源码实现：其中 `Author` 仅进 `editor` 目标形成 `16` 个根插件，`runtime` 目标包含其余 `15` 个运行期根插件（含 Phase 5 已全部落地的 `Online`）。

### 仓库里是否附带现成游戏剧本、音画素材或旧版迁移脚本？

不附带。仓库仅保留框架代码与原创最小测试示例，旧版数据目录保留原处且不自动迁移，外部输入源的版权与合规责任由使用者自行承担。

## 文档导读路径

文档体系采用「面向用户的表层文档站（`docs-site/`） + 独立底层协议与契约规范站（[`weftale-spec`](https://docs.cbnv.me/weftale-spec/)） + 面向源码实现的工程导读（`repo-docs/`）」分工：

| 你的目标 | 表层文档与外部规范入口 | 工程指南 / 源码入口（`repo-docs/`） |
| :--- | :--- | :--- |
| 配置环境、启动 Web / Tauri 与排查构建异常 | [起步与运行指南](docs-site/guide/index.md) · [双端支持矩阵](docs-site/guide/platforms.md) · [排错手册](docs-site/guide/troubleshooting.md) | [文档站维护说明](docs-site/README.md) |
| 了解资源包分层、扩展能力、安全机制与常见概念 | [核心概念总览](docs-site/concepts/index.md) · [资源包与扩展单元](docs-site/concepts/packs-and-extensions.md) · [安全与签名信任](docs-site/concepts/safety-and-trust.md) | [工程术语表](repo-docs/glossary.md) |
| 查阅底层通用协议、IR Schema、黄金测试向量与架构决策 | [`weftale-spec` 规范文档站](https://docs.cbnv.me/weftale-spec/) | — |
| 追踪单次启动校验、期限控制与控制面交接 | [`weftale-spec` 启动与装载规范](https://docs.cbnv.me/weftale-spec/) | [源码导读总览](repo-docs/README.md) · [单次运行走查](repo-docs/walkthroughs/one-real-run.md) |
| 定位核心目录文件、RPM 冻结、装载准入与分层守卫 | [功能实现状态](docs-site/project/status.md) · [文档站首页](docs-site/index.md) | [全仓代码地图](repo-docs/code-map.md) · [RPM 与期限](repo-docs/modules/rpm-and-boot.md) · [装载与准入](repo-docs/modules/loader-and-guard.md) |
| 查阅版本记录、参与贡献与源码证据 | [版本变更记录](docs-site/project/changelog.md) · [关于与参与贡献](docs-site/project/about.md) | [源码证据台账](repo-docs/references/source-evidence.md) · [同步记录](repo-docs/change-log.md) |

## 许可协议与第三方致谢

**文档的独立授权：** 由 CyberNova 原创并享有相应许可权、纳入官方文档站的文档内容，在保留原有效许可的同时，另行依据 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 授权，通过 [统一文档站](https://docs.cbnv.me/weftale/) 集中发布。此项非排他性授权不扩展至软件代码、第三方材料或单独授权资产，不撤销或限制既有许可；授权范围与贡献要求见 [ASSETS_LICENSES.md](ASSETS_LICENSES.md) 和 [CONTRIBUTING.md](CONTRIBUTING.md)。

- 框架代码与 Weftale 原创标识按 **[GNU Affero General Public License v3.0](LICENSE)** 分发；完整许可明细与安全漏洞披露约定见[许可协议](docs-site/project/license.md)、[贡献规范](CONTRIBUTING.md)与[安全政策](SECURITY.md)。
- [运行时第三方许可](public/licenses/runtime-dependencies.txt) 汇集随运行端、编辑器、信任页分发的版权与许可原文。
- 底层生态与前端组件致谢：[Cordis](https://github.com/cordisjs/cordis)、[Tauri](https://tauri.app/)、[PixiJS](https://pixijs.com/)、`@noble/ed25519`、`@noble/post-quantum`、`miniz_oxide`、`Anime.js` 及随站分发的开源字体（IBM Plex Sans、JetBrains Mono）。
- 本项目为独立开源框架，与任何商业视觉小说或游戏作品无从属关系。

- **附加条款与资产规则**：本项目依据 GNU AGPLv3 第 7 条适用 [`LICENSE-ADDITIONAL_TERMS-zh-CN.md`](LICENSE-ADDITIONAL_TERMS-zh-CN.md)（英文参考译文：[`LICENSE-ADDITIONAL_TERMS-en.md`](LICENSE-ADDITIONAL_TERMS-en.md)，以简体中文完整版正文为准），对来源陈述、修改标识、禁止冒充、扩展模块有条件附加许可及项目标识边界作出补充说明；工程落地参考见 [`IMPLEMENTATION-GUIDE.zh-en.md`](IMPLEMENTATION-GUIDE.zh-en.md)，人员署名、AI 辅助工具、上游/第三方代码及独立美术字体与标识资产综合清单见 [`ASSETS_LICENSES.md`](ASSETS_LICENSES.md)。附加要求与第 9.5–9.6 款附加许可豁免均分别核实相应版权持有人有效授权，未取得该等授权的第三方或上游材料仍受其原有有效许可约束。
