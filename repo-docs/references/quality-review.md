# Weftale 文档质量复核

这是工程文档包的自检记录，用于确认读者关键问题是否已用具体源码行为与边界条件闭合，以及哪些运行环境风险仍未在本轮重新验证。

## Reader Simulation

| 读者问题 | 本指南包给出的具体答案 |
| --- | --- |
| 从哪里进入，启动路径怎样走通？ | [一次真实主流程](../walkthroughs/one-real-run.md)给出输入表与 Step 1 到 Step 5 的清晰路径：外壳先挂、清单同算、单点选宿主、Kernel 校验装载、内置包过审交接控制面 |
| 难点和核心矛盾是什么？ | 必须在不执行未校验插件代码的前提下验证 RPM 一致性、隔离扩展与信任存储，并在 60 秒内保证任意半途失败都能逆序退场 |
| 整体分成哪些阶段与步骤？ | 分为五步（Step 1 外壳与清单核验 → Step 2 单点宿主与独立信任通道 → Step 3 Kernel 根插件挂载 → Step 4 内置包装载与 ready 移交 → Step 5 期限与逆序撤销），并在三篇专题中拆解机制 |
| 失败边界与拒绝策略在哪里？ | `judge` 采用 fail-closed（未知即 `GUARD_INDETERMINATE` 拒绝）、未签名转 `pending` 交独立源裁决、超时由 `BootRun` 逆序清理并在 `run.live()` 阻断滞后协程 |
| 怎样用命令验证而不是只看描述？ | 各专题与主流程末尾均给出 Node 单元验证入口（如 `pnpm run test:node -- rpm`、`boot-deadline`、`layering`），并明确标注静态查验、Node 单测与双端原生契约各自的证明范围 |

反证检查（Falsifying check）：如果构建期与运行期对 RPM 算出不同的 `manifestHash`、或者校验未通过时依然报告 `ready`、或者核心层插件绕过 `test/unit/layering.test.ts` 直接导入宿主实现，则本指南的行为描述必须推翻重写。

后续问题与剩余风险：
1. 除启动链与 Kernel 准入外，其余 15 个业务大插件的内部运行机制与通用接口契约由独立契约规范站（[`weftale-spec`](https://docs.cbnv.me/weftale-spec/)）维护，日常使用与概念浅解由[表层文档站](../../docs-site/index.md)维护，不在 `repo-docs/modules/` 重复铺陈。
2. 全文严格排除仅限本机保留的设计草稿、内部规则索引、私有服务端点与本机路径；当前已补齐 Linux WebKitGTK WebDriver 自动化与 Android 14（API 34）模拟器原生回归，具体批次、macOS 完整窗口契约中的失败项与尚待验证的 iOS 设备按提交锚点记在[指南同步记录](../change-log.md)。

需要追溯声明与源码的对应关系时，请查阅[源码证据与两遍调查](source-evidence.md)。

证据状态：除特别标注外，本页基于当前源码已确认。
