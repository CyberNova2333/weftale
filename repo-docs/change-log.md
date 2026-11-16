# 指南变更记录

| Timestamp | Request | Actions | Verification | Result |
| --- | --- | --- | --- | --- |
| 2026-11-17 00:46 Asia/Singapore | 重构 Guard 细粒度策略树、规则管线与 Cordis AOP 代理拦截 | 重构共享契约与 RPM（`guard-types.ts`、`contract-decl.ts`、`rpm.ts`、`rpm-plugin.ts`、`asset`/`platform`/`save`/`text`/`translate` 契约）；在 `src/core/kernel/guard/` 拆分为纯函数策略节点树（`policy-tree.ts`）、可组合规则管线（`rules.ts`）、统一裁决入口（`judge.ts`）及 `KernelGuard` AOP 代理与混合按需异步提权（`proxy.ts`）；整合 `loader.ts`、`trust/` 与 `test/`，并同步 `docs-site/`（含中英文）与 `repo-docs/` | `pnpm run typecheck` 通过；Node 测得 `test/unit` 与非 WASM 契约套件（`guard`、`guard-proxy-runtime`、`manifest`、`names`、`isolation`、`platform`）共 63 文件 451 通过／9 跳过；无头浏览器 `test/ui/trust-dialog.test.ts` 12/12 通过；`validate_repo_docs.py`（0 错误／0 警告）、132 页内容、1705 条站内链接与 VitePress 构建通过（其余 11 个导入 `asset/index.ts` -> `virtual:acgcore-wasm` 的契约套件因离线环境缺少 `adler2` 与 `wasm32` 目标未在本机重编执行） | 核心重构、单元测试、无头 UI 提权验证与文档体系已同步闭环 |
| 2026-11-15 20:54 Asia/Singapore | 重置并升级分层文档与 Standard 级工程文档体系 | 将 `repo-docs/` 从 Lite 升级为 Standard 模式：新增 `glossary.md` 与 `modules/{rpm-and-boot,loader-and-guard,host-and-trust}.md`，同步主流程、代码地图、双轮证据与质量复核并清理历史非公开编号；重构顶层中英文 README、文档站四阶段导航及首页路由，接入 `/repo-guide/` 包装页并校准插件计数、`pnpm` 与域名说明 | `validate_repo_docs.py`（Standard 模式，0 错误／0 警告）、130 页内容卫生检查与 1741 条站内链接检查全部通过、VitePress 静态构建通过，Node 定向单元测试 `boot-deadline`/`rpm`/`layering` 3 个文件 12 项通过；未重跑全套业务或双端原生契约测试 | Synced through 8b873eecf44eec29b9971823ea70d23019664a6a；已升级为完整 Standard 工程文档包，仅本地提交文档变更，未执行远端推送 |
| 2026-11-10 20:45 Asia/Singapore | 阶段范围与证据口径核对 | foreground patch：修正中英文入口、阶段总览、状态与 Phase 3 页面；活动日程归后续在线阶段，不再用会话持久化或已验收养成条目追加当前出口；原生宿主与物理设备区分 | 核对当前契约、Collection 领取与旗标源码，以及已有验收记录；120 页内容、1761 条链接和 Lite 指南（0 错误／0 警告）检查通过，独立文档构建通过。仅改说明，未重跑业务或原生契约，既有测试计数保持原批次归属 | Synced through d3719db693322fd96bddb0b0b16aaed396b6bfe9；本期 Battle 与 Growth 范围按已有证据标记，Phase 3 总体验收仍待汇总；未推送或部署 |
| 2026-11-10 20:37 Asia/Singapore | 伤害实现与公式记录同步 | foreground patch：同步中英文 Battle 接口、根入口、阶段状态与源码说明；修正旧的空策略和空伤害实现描述，保留 Lite 启动范围与旧全站基线 | 完整回归 1392 项通过、101 项按环境跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 499 项共用契约通过、4 项按条件跳过，包含全部 9 项伤害实现契约。类型检查、前端及两端原生构建通过；界面表现验证来自系统 Edge，Android 为模拟器。120 页内容、1761 条链接、VitePress 构建及 Lite 指南（0 错误／0 警告）检查通过 | Synced through 32d9edf85710dd800dd42638be56a6f66e8b7591；仅本批伤害交界已完成，Phase 3 保持实现中；本地提交，尚未推送 |
| 2026-11-10 17:38 Asia/Singapore | 主动技能等级与存档依赖交界同步 | foreground patch：更新 Battle／Growth／Save 的中英文说明、schema 2 兼容与旧档边界、技能快照和阶段验收；Lite 启动链范围不变，不推进旧全站基线 | 完整回归 1365 项通过、101 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 490 项共用契约通过、4 项条件跳过；每宿主三个实际重启阶段各通过觉醒与技能用例，共 6 项无跳过。类型检查、前端和两端原生构建通过；120 页内容、1757 条链接检查和独立文档构建通过，Lite 校验 0 错误／0 警告 | Synced through 05b9f9604088accd9bcdb007aaf7579ef13a16c3；主动技能交界与依赖保护本期已完成，Phase 3 保持实现中；本批尚未推送 |
| 2026-11-10 16:58 Asia/Singapore | 觉醒依赖存档与跨重启缺定义保护同步 | foreground patch：更新 Growth／Save 中英文契约、旧档保守规则、缺包另存行为、阶段与验收记录；Lite 启动链范围不变，不推进旧全站基线 | 完整回归 1337 项通过、94 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 的共用契约各 478 项通过、3 项跳过；两种宿主各完成保存、缺包另存、再次重启后装回恢复的三阶段测试。类型检查、前端与两端原生构建通过。 120 页内容与 1749 条链接检查、独立文档构建通过；Lite 校验 0 错误／0 警告 | Synced through 0c590d328f460102fb7b0e67a8b57139b81b0472；本期保护已完成，Phase 3 保持实现中；未推送或部署 |
| 2026-11-10 16:24 Asia/Singapore | Growth 觉醒、装备与技能强化实现及验收同步 | foreground patch：更新中英文入口、Growth 接口、插件导航、首次运行和阶段说明；记录跨重启缺定义保护方向及尚待审阅的设计；Lite 导读仍只覆盖启动链，不推进旧全站基线 | 类型检查、完整回归 1322 项通过／87 项跳过；Windows WebView2 158 与 MuMu Android 15／WebView 110 各 468 项通过／2 项跳过；前端与两端原生构建通过；页面键盘在系统 Edge 验证；120 页内容与 1747 条链接检查、文档构建通过；Lite 校验 0 错误／0 警告 | Synced through 3676830dd329c82cd9de1e9a6ae98cad66573607；三项功能已接入，跨重启缺定义保护未实现，Growth 与 Phase 3 保持实现中 |
| 2026-11-07 18:22 Asia/Shanghai | Growth 与 Battle 显式数值交界及双端验收同步 | foreground patch：更新中英文入口、Battle／Growth 接口、首次运行边界、插件导航、阶段状态和验证记录；明确显式映射、可选等级、开局快照与序列继承；Lite 导读仍只覆盖启动链，不推进旧全站基线 | 完整回归 1296 项通过／84 项跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 455 项通过／2 项跳过，含交界契约 7 项与真实 Save 往返；类型检查、前端与两端原生构建、67 页文档构建／内容与 849 条链接检查通过；Lite 校验仍缺 glossary.md 与 modules/ | Synced through b4a15828aaa5df1d80b89f6e6c2cedcd71771d2d；本期数值交界已完成，Growth、Battle 与 Phase 3 保持实现中；觉醒、装备、技能强化与持久续玩未闭合 |
| 2026-11-07 14:53 Asia/Shanghai | Battle 奖励领取、结算进度与双端验收同步 | foreground patch：更新中英文入口、Battle 接口、首次运行边界、插件导航、阶段状态及验证记录；明确显式旗标、幂等领取与序列中止不回滚；Lite 导读仍只覆盖启动链，旧全站基线不在当前历史中，不推进基线 | 完整回归 1277 项通过／83 项跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 448 项通过／2 项跳过，含奖励 5 项与真实 Save 往返；类型检查、前端与两端原生构建、67 页文档构建／内容与 847 条链接检查通过；Lite 校验仍缺 glossary.md 与 modules/ | Synced through 179713c8887416c4efeddcc4af5fb49a379614ce；Battle 本期奖励范围已完成，Battle 整体与 Phase 3 保持实现中；后续养成、活动日程、兑换与持久续玩未闭合 |
| 2026-11-07 11:45 Asia/Shanghai | Collection 图鉴、任务、购买与双端验收同步 | 新增 Collection 接口与购买事务说明，更新中英文入口、插件导航、阶段状态和验证记录；明确显式旗标归属与预检失败不交易；Lite 导读仍只覆盖启动链，不推进旧全站基线 | 完整回归 1266 项通过／82 项跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 443 项通过／2 项跳过；类型检查、两端构建、67 页文档构建／内容与 847 条链接检查通过；Lite 校验仍缺 glossary.md 与 modules/ | Synced through 69823a1db3aa3da1a5c27c6d6633d303c41ec4c3；Collection 本期图鉴、任务与购买已完成，Phase 3 保持实现中；奖励、后续养成与持久续玩未闭合 |
| 2026-11-07 01:20 Asia/Shanghai | GitHub Actions 文档持续构建入口 | foreground patch：新增 main 推送及手动文档构建工作流，保留路径过滤、锁定依赖和独立静态产物检查；不同步部署，不推进全站内容基线 | 全部工作流 actionlint、类型检查、完整回归 1252 项通过／81 项跳过及独立文档构建通过；Lite 校验仍有既存 glossary.md 与 modules/ 缺项 | Synced through dd29636d2867e2b940ef050df148c1d78d6fb2bf；仅同步文档构建入口，不改变项目阶段或部署状态 |
| 2026-11-07 01:00 Asia/Shanghai | Growth 本期范围、Battle 策略出口与双端验收同步 | 以当前 main 已登记的等级与强化范围和现有 Growth 实现为基线，新增等级／强化接口页，更新中英文入口、阶段状态与验证记录；补充浏览器测试端口覆盖说明；Lite 导读仍只覆盖启动链，不推进旧全站基线 | 完整回归 1252 项通过／81 项跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 438 项通过／2 项跳过；类型检查、两端构建、66 页文档构建／内容与 837 条链接检查通过；Lite 校验仍缺 glossary.md 与 modules/ | Synced through 39e5a6ca4ddef72829ebccd7e0623a6c8908f763；Growth 的等级与强化已完成，Growth 整体与 Phase 3 保持实现中；Collection、后续养成、奖励与持久续玩未闭合 |
| 2026-11-05 23:07 Asia/Shanghai | Explore 数据、界面与双端验收同步 | 新增 Explore 接口页，更新中英文入口、插件与阶段记录；明确地图和库存的会话边界。Lite 导读仍只覆盖启动链，旧全站基线在当前历史中不存在，未推进 | 完整回归 1228 项通过／80 项跳过；Windows WebView2 与 MuMu Android 15／WebView 110 各 432 项通过／2 项跳过；类型检查、两端构建、65 页文档构建／内容与 825 条链接检查通过；Lite 校验仍缺 glossary.md 与 modules/，未扩包 | Synced through cfad08aa600c3630e868b48b6e17f2e3ea864b02；Explore 本期地图、会话内道具与剧情导航已完成，Phase 3 保持实现中；Growth、Collection、奖励与持久续玩未闭合 |
| 2026-11-05 21:39 Asia/Shanghai | S5 完整范围分批交付与公开进度同步 | 完成 C2、场景属性与统计、AUTO、会话内序列；同步中英文入口、Battle 页面、阶段状态与更新记录；Lite 导读仍只覆盖启动链，不推进全站审核基线 | 完整回归 1204 项通过／80 项跳过；Windows WebView2 与 MuMu Android 原生契约各 424 项通过／2 项跳过；类型检查、两端原生构建、64 页文档构建／内容与 812 条链接检查通过 | Synced through edbafbd2679707475ae68417e8994a9db558d1c4；S5 已完成，Phase 3 保持实现中；奖励、持久续玩、Explore、Growth、Collection 未闭合 |
| 2026-11-05 14:17 Asia/Shanghai | Extra 受控生命周期纵切片与近期范围裁定 | 登记近期四项裁定；新增 Extra、gameplay:module@1 与 extra:modules，覆盖参数复制、挂载／退出、机制改写审计、异常及卸载清理；使用原创签名外部插件夹具并同步接口与阶段文档 | 完整回归 1173 项通过／80 项跳过；Windows WebView2 与 Android 原生契约各 420 项通过／2 项跳过，Extra 的 7 项均通过；类型检查、前端调试构建与两端原生构建通过 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；Extra 的受控生命周期已完成，Phase 3 保持实现中；S5 完整清单待补，Explore 具体字段与回退仍未登记，不猜实现 |
| 2026-11-04 22:46 Asia/Shanghai | Phase 2 Android 实际显示补验与阶段收口 | 改用既有标准单显示 AVD 复跑同一真实章节，核对实际显示器画面与图层；确认 CDP 省略 WebGL 层是采集边界，未改业务代码；同步阶段、平台矩阵与中英文记录 | 标准 Android 13 x86_64／WebView 109 的同套验收 409 项通过，三类错误为零；实际显示器截图可见背景与真实模型，本轮原生包和新建信任记录已定点清理 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；Phase 2 登记出口逐项闭合，状态改为已完成；私有模型热失效、实际听感、全部内容与其他原生平台不扩大为已验证 |
| 2026-11-04 22:04 Asia/Shanghai | Phase 2 完整真实章节的双原生出口复跑 | 使用真实 ZIP 输入、真实信任页、原生磁盘写出及两条分支核验章节；同步中英文入口、阶段页与 Stage 边界，私有内容和工具不进仓库；Lite 导读仍只覆盖启动链 | Windows WebView2 157 与 MuMu Android 15／WebView 110 各 409 项通过；每端 6 次真实批准、173 个产物文件读回、两条分支、5 个模型与 16 条语音路径均核验，非零 PCM 调度通过，页面错误、控制台错误与失败请求均为零；类型检查与独立文档构建通过 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；双语证据仍按既定范围来自两张前端语言表，不宣称章节文本双语；Android 的 CDP 与虚拟显示器截图呈黑帧，实际视觉证据未闭合，Phase 2 保持测试中 |
| 2026-11-04 16:15 Asia/Shanghai | Phase 2 image／l2d 立绘实现切换出口核验 | 清理临时检视与导入日志，使用真实核心、真实模型、内存批准夹具及内存包来源复跑网页与两种真实宿主；同步中英文入口、阶段页和 Stage 边界，不推进全站内容基线 | 清理后的系统 Edge、Windows WebView2 157、MuMu Android 15／WebView 110 各 86 项检查通过，三类错误均为零；类型检查、63 页文档构建、内容检查及 805 条链接检查通过。Lite 导读校验器仍缺 glossary.md 与 modules/，未为此扩包 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；仅闭合立绘双向切换出口，完整真实章节、真实信任页与原生磁盘出口未闭合，Phase 2 保持测试中；l2d 热失效不自动重取模型，不记为热替换完成 |
| 2026-11-04 Asia/Shanghai | Phase 2 内置资产整体替换出口核验 | 新增逐路径资源包替换契约，枚举内置资源包的全部实际资产，核对替换内容、指纹、枚举与卸载回落；Explore 的地图 ID 协议仍待定，未猜实现 | 完整回归 1160 项通过／79 项跳过；Windows WebView2 157 与 MuMu Android 15／WebView 110 原生契约各 413 项通过／2 项跳过，均含整体替换；类型检查通过 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；仅闭合内置资产整体替换这一项，Phase 2 其余出口不提升状态 |
| 2026-11-04 Asia/Shanghai | Battle S5 首批多格与场景修正及原生复跑 | 按已登记规范实现敌方多格、逐格防御、目标格选择、逐格伤害与 MP，以及规则表伤害／MP 修正；覆盖 together／split 两种结算场景，同步中英文进度和 Battle 接口文档 | 完整回归 1156 项通过／79 项跳过；Windows WebView2 157 与 MuMu Android 15／WebView 110 原生契约各 411 项通过／2 项跳过，均含 S5；类型检查、文档构建、63 页内容与 804 条链接检查通过，内容卫生检索零命中 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；仅同步当前工作树，完整场景清单仍未实现，不提升 Phase 3 状态；原生构建与页面运行按各自记录，不互相替代 |
| 2026-11-03 Asia/Shanghai | 补强外部作品专名禁用约定并完成历史清理 | 规范只记录通用禁止原则，不收录具体禁用词；历史文件、提交信息与旧路径已中性化，231 个提交按原作者、时间与父图重新签名，当前未提交工作已从仓库外备份恢复 | 当前树与 775 个路径、历史文件、提交信息和 reflog 检索均为零命中；231 个提交签名全部有效，新旧 HEAD 文件树一致；完整回归 1138 项通过／79 项跳过，类型检查、63 页内容、804 条链接与 Git 对象完整性检查通过 | Synced through 6be5056deca3e022a7cfd8f11ce221cc021f7e73；本地及远端 main 已更新，恢复备份已在后续请求中删除；平台生成的 PR 引用与缓存不属于主分支改写范围，不据此宣称其已清除 |
| 2026-11-03 Asia/Shanghai | 保留并完善文档站定制主题 | 经开发者明确选择，约定改为以 VitePress 默认主题为基座的项目定制；整理本地 Anime.js、字体与许可，昼夜开关改为项目内实现；动效移除全局运行时状态并补齐路由撤销；修复移动搜索遮挡与 768–1279px 导航溢出 | 类型检查、独立目录文档构建、63 页内容检查与 804 条链接检查通过；系统 Edge 11 组检查通过，覆盖 390／768／1024／1440px、深浅色、键盘、搜索、路由、减少动态效果、禁用 JavaScript 与 Anime.js 加载失败；页面错误、非预期控制台错误及资源失败均为 0。未运行业务回归、原生验收或部署 | Synced through b2841efff2872dae11b7a9c4c1198b1f3d4cd0d4；仅记录当前未提交工作树，不推进整站内容基线，不改变项目阶段 |
| 2026-11-02 Asia/Shanghai | 信任页启动时序与真实宿主回归 | 内置字体在页面加载完成后请求，握手可先完成；字体校验前批准与撤销继续锁定；补充 iframe 时序和写入锁定回归。原生复测发现快进夹具复用持久已读记录，已用每次装载独立的剧本 ID 修复，同一用例两遍播放仍共用 ID | 类型检查、完整回归 1138 项通过／79 项跳过；Windows 与 MuMu 原生契约各 409 项通过／2 项跳过，运行器与测试服务器均退出 0；两端各 3 次独立冷启动通过；MuMu 同来源定向复测 6 项通过，应用数据保留；前端、Windows 原生及 Android 打包通过 | Synced through 587e15a64d6bbde2d8ffbb529f627dfabc11506f；仅同步本轮工作树与测试修复，不提升整体阶段或整站审核基线。原生人为慢字体实验未实际拦截请求，未计为通过；字体等待、失败与写入锁定由浏览器回归覆盖 |
| 2026-11-02 Asia/Shanghai | 仓库迁移与历史边界整理 | 仓库链接及克隆目录示例统一为 weftale；更新私有 npm 包名与编辑器标题；主分支从框架工程起点保留 228 条提交，映射内容相同的文档基线和指南锚点 | 全部重建提交的文件树、作者、提交者、日期、原始正文及父图逐条一致，SSH 签名验证通过；类型检查、完整回归 1131 项通过、79 项跳过；63 页内容、804 条链接及 Lite 指南检查通过；独立暂存文档树构建通过；未执行部署 | Synced through 3432234b2021cea22451b3e07d42a15689f57f21；不推进整站审核范围。远端平台保留引用拒绝经 Git 删除，不能据主分支断开旧祖先宣称平台历史全部清除；本轮不包含既有未提交主题 |
| 2026-11-02 21:42 Asia/Shanghai | 品牌、命名与部署说明局部同步 | 统一 Weftale · 织叙及原创蓝色标识；技术前缀与应用身份中性化，旧数据保留且不自动迁移；CI 改为仅构建；修正原生测试等待窗口与跳过项统计；保留第三方许可、既有主题工作与全站内容基线 | 类型检查和完整回归 1131 项通过、79 项跳过；Windows 与 MuMu 原生契约分别 408 项通过、2 项跳过；前端及两端原生构建通过，APK 配置、包声明及 15 张图标已核验；内容、链接、CI、Lite 指南检查通过；暂存交付树独立文档构建及 Edge 75 项检查通过；未执行部署 | Synced through 7090e7af34b32db44ab770923a50ab47d2a8d8ee；仅同步本轮工作树范围，不推进整站内容基线或项目阶段。Windows 与 MuMu 均记录到信任页启动超时，后续恢复及契约成功，超时原因尚未闭环；既有未提交主题另有窄屏导航溢出，未夹带修正 |
| 2026-11-02 19:06 Asia/Shanghai | 提交前复核 | 历史回看测试同时等待滚动位置和按钮状态，修正事件时序竞态；运行时行为不变 | 两个工作进程的完整回归 1130 项通过、78 项跳过，类型检查与 Lite 指南校验通过；此前字体子集超时单独复跑通过 | Synced through 9e37c278c1f6526aba2f8397d35bb41b77243152；原生验收继续单独记录 |
| 2026-11-02 18:57 Asia/Shanghai | 项目研究触发进度摘要核对 | 修正根中文 README 的 Phase 3 与 Battle 摘要，补齐英文摘要；启动指南保持原范围，文档站内容基线不变 | 类型检查通过；Node 与系统 Edge 回归 1130 项通过、78 项跳过；Lite 指南结构校验通过；未重跑真实 Tauri 宿主、原生编译或真机验收 | Synced through 7b3c0a4524bb7b4b7f12b9d276b1545962734fb2；本次仅同步实现事实，不提升阶段验收状态 |
| 2026-10-29 19:08 Asia/Shanghai | widened docs sync：补齐中英文入口、中文源码指南和 Agent 路由 | 以一条主流程建立 Lite + 代码地图，保留既有丰富说明；文档站接入，根规则归一 | 两遍源码调查完成；文档校验及站点构建结果见下文 | Synced through 3f8b720c1d3ce1faab71f60498a77efe21d22550；此锚点只标识当前 Git HEAD，工作树未提交行为不声明已发布 |

## 验证范围

伤害实现提交前复核补入 after 原地改写用例，先复现冻结中间输出导致的只读属性错误，再修复为隔离的可修改副本；完整回归仍为 1392 项通过、101 项跳过，原生结果按该修复后的源码重新记录。修复前的本机验收与失败日志单独保留，不与最终结果混算。

本轮伤害管线的 Android 原生库编译通过；命令行打包受 Windows 符号链接权限限制，校验复制库的哈希后通过 Gradle 生成 APK，再安装至 MuMu 验收。未改变系统权限或关闭原先已运行的模拟器。两个重启用例未在本批另跑，不把此前的重启结果算成本批新证据。

2026-11-10 技能交界的 Android 构建先完成原生库编译，命令行打包因本机符号链接权限失败；随后校验复制的原生库哈希，经 Gradle 生成调试 APK 并安装到 MuMu 模拟器完成验收。该记录不等同于物理 Android 设备验收。实际重启用例在全套中按条件跳过，已另行关闭并重启应用进程完成三个阶段；其余条件跳过项没有记作通过。

文档结构校验通过（退出 0）；独立站点构建通过（退出 0），输出在仓库外，未替换业务预览产物。

启动期限和 RPM 测试可反证该模型；本轮只检查源码与测试，业务测试未执行。文档构建成功不能代替网页/Tauri 两端契约测试、编译或真机验证，因此这里不使用项目进度中的“已完成”状态。

## 统一维护复核（2026-10-29）

补齐中英 README 入口、贡献与安全说明；AGENTS 为规范正文，CLAUDE 为引用入口。补充钩子检查暂存内容、提交标题及推送新增历史，保留项目原有检查；安装步骤与边界见根 SECURITY 和 CONTRIBUTING。独立站点采用 VitePress 默认主题，源码链接在网页中保留为精确路径。

本地分支规范化了 6 条提交信息；重建对象均已验证 SSH 签名，文件树、署名、日期和父图保持对应。原引用有本机备份，远端与标签未改。

文档结构校验和站点构建均退出 0；共用护栏的 9 项隔离测试通过。业务测试、生产部署和远端发布未因此视为通过。大文件扫描边界见 SECURITY。

Synced through 3f8b720c1d3ce1faab71f60498a77efe21d22550；源码树与原锚点对应，未提交实现仍按工作树单列。

## 文档站恢复默认主题（2026-10-29）

按用户要求统一使用 VitePress 默认主题，移除额外配色、字体、圆角和入场动效。指南正文、源码定位及导航保留；文档依赖与业务依赖分开。新建站点从 MkDocs 迁移为 VitePress，既有两个 VitePress 站点使用原生主题入口。

## 界面与配套实现整理（2026-10-29）

统一内置皮肤、首页、设置、播放及信任界面的色彩和文字层级，接入 Anime.js 并保留离线字体许可。

验证：类型检查通过；完整回归在独立端口运行，1130 项通过、78 项跳过。此提交未修改 Rust，未运行原生真机验收。

Synced through 64eb5bd62dac39b31293f046d676e987b58c1460；本节对应随后提交的工作树。
