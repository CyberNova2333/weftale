# Weftale 源码阅读指南

用户打开外壳后，框架必须确认当前运行的根插件清单与构建期冻结结果完全一致，并且把外部扩展和用户信任存储彻底隔离开，才能安全交出可操作界面。本指南采用标准工程文档结构，围绕「一次真实启动与扩展准入校验」解释启动期限、构建清单校验、七步装载管线、双端宿主隔离与分层守卫之间的协作关系。

## 阅读路径

| 读者目标 | 从这里开始 | 读完后获得什么 |
| --- | --- | --- |
| 理解一次真实启动闭环 | [主流程与拒绝边界](walkthroughs/one-real-run.md) | 能完整串起输入、宿主选择、校验交接与超时逆序回滚 |
| 掌握构建清单与 60 秒期限 | [构建期 RPM 与 60 秒启动期限](modules/rpm-and-boot.md) | 理解 `runtime`（15 插件）与 `editor`（16 插件）差异及 `BootRun` 撤销保证 |
| 弄懂扩展包如何过安检 | [七步单元装载管线与三态 guard 裁决](modules/loader-and-guard.md) | 掌握取证与纯函数 `judge` 分离、四类单元约束与 `fail-closed` 准则 |
| 看清双端与同源隔离 | [分层守卫、双端宿主与独立信任通道](modules/host-and-trust.md) | 了解 `5173`/`5174` 双源模型、固定的 Registry 宿主身份与机械导入守卫 |
| 更新与恢复网页预览站 | [双源体验发布运维](../build/pages-publication.md) | 理解手动入口、对应源码先行、独立信任部署与待发布恢复 |
| 按职责定位文件与验证 | [按职责找代码](code-map.md) | 快速找到启动、清单、内核、宿主与测试目录下的责任入口 |
| 统一核心术语口径 | [术语表](glossary.md) | 查清 RPM、`manifestHash`、Policy、`UnitKind` 等项目专属含义 |
| 审核解释依据与覆盖边界 | [源码证据与两遍调查](references/source-evidence.md) | 区分已核实代码证据、范围边界与未执行项 |
| 复核文档质量与剩余风险 | [读者模拟与剩余风险](references/quality-review.md) | 确认读者关键问题已闭合，明确未覆盖的原生真机范围 |
| 查看同步锚点与演进 | [指南变更记录](change-log.md) | 核对每次源码同步锚点与对应的校验结果 |

## 覆盖范围

本指南覆盖公开源码中的核心运行底座与安全准入链：构建期 RPM 扫描、`src/boot/` 启动控制与 60 秒期限事务、`src/core/kernel/` 清单校验/取证/三态裁决/装载编排、`src/host/` 与 `src/trust/` 的双端与双源隔离边界，以及 `test/unit/` 对应的机械结构与契约测试。其余业务大插件接口与底层协议规范由独立契约规范站（[`weftale-spec`](https://docs.cbnv.me/weftale-spec/)）维护，安装运行、概念浅解与 FAQ 请结合[表层文档站](../docs-site/index.md)阅读；不收录任何仅限本机保留的设计原文、内部规则索引、未发布草稿或私有端点信息。

## 运行与验证入口

Weftale 使用独立的应用标识（`io.weftale.app`）与网页存储命名空间。以下命令均在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm run dev
pnpm run typecheck
pnpm run test:node -- test/unit/boot-deadline.test.ts test/unit/rpm.test.ts test/unit/layering.test.ts
```

需要同时运行浏览端契约测试或 Tauri 宿主契约测试时，使用 `pnpm run test:web`、`pnpm run test:tauri`（Windows／Android CDP）与 `pnpm run test:tauri:linux`（Linux WebKitGTK WebDriver）；文档站的本地预览与静态构建命令见根入口 README 或官方文档站起步章节。

证据状态：除特别标注外，本页基于当前源码已确认。
