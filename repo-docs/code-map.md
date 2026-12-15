# Weftale 代码地图

请先阅读[一次真实启动主流程](walkthroughs/one-real-run.md)建立端到端行为模型，再结合下表按职责快速定位源码、契约与自动化验证位置。

| 路径 | 职责 | 关键代码 | 与主流程的关系 |
| --- | --- | --- | --- |
| `build/offline-plugin.ts`、`build/offline-worker.js`、`src/host/web/offline.ts` | 生成两源的版本目录、原子缓存发布文件并核对可用版本 | `prepareOfflineWorker` | 外壳就绪后后台准备，断网重开时提供配套文件 |
| `build/pages-ui.mjs`、`build/pages-stage.mjs`、`build/pages-compose.mjs` | 共用文档主题、品牌与显示设置，按公开提交确定性组装主站首页（合并运行时／编辑器入口与扩展商店入口）、两类初始化页、离线首页与对应源码信息页 | `renderHomePage / renderBootstrapPage / renderOfflinePage / renderSourcePage` | `.github/workflows/preview-pages.yml` 与 `test/unit/pages-stage.test.ts` 调用 |
| `build/pages-preview.py`、`.github/workflows/preview-pages.yml` | 手动更新双源预览，固定日期与构建产物、协调独立信任仓从公开提交直接确定性构建并切换主站、执行公网三引擎验收 | `inspect / promote_trust / verify_trust / verify_final` | `test/host/pages-preview-test.py`、`test/research/pages-live/verify.py`；操作见[发布运维](../build/pages-publication.md) |
| `keys/registry-root.json`、`build/signing-list.ts`、`build/rpm-plugin.ts` | 嵌入官方扩展商店 `Root v1` 离线根锚点与客户端签名清单信任根，供构建期校验并注入独立信任通道 | `EMBEDDED_REGISTRY_ROOT / ROOT_LIST` | `src/boot/trust.ts` 与 `test/contract/signing-list.test.ts` |
| `spec/weftale-spec/`、`spec/weftale-spec.lock.json`、`tools/sync-spec.mjs`、`build/distribution-profile.ts`、`build/json-schema-lite.ts`、`build/distribute.mjs` | 固定锁定 `weftale-spec` 的 Schema、一致性向量与求值器，在构建期校验证件并按发行配置静态裁剪可选根插件、内置包与前端模块 | `verifySpecSnapshot / validateDistributionProfile / loadDistributionProfile / filterBuiltinPacks` | `vite.config.ts`、`build/rpm-plugin.ts` 与 `test/unit/spec-conformance.test.ts` |
| `src/boot/` | 外壳挂载、唯一宿主环境判定、60 秒总时限与信任页入口 | `src/boot/main.ts` | 应用主入口与事务回滚统筹 |
| `build/framework-version.ts`、`src/shared/framework-version.ts`、`src/host/shared/registry-context.ts` | 核对应用发行版本并建立不可由扩展替换的 Registry 环境与 PQ 验签绑定 | `readFrameworkVersion / createRegistryHostContext` | boot 消费虚拟构建版本；原生握手核对同一发行版本 |
| `src/boot/managed-load.ts`、`src/boot/registry-coordinator.ts`、`src/shared/managed-load.ts`、`src/shared/registry-types.ts`、`src/core/kernel/loader.ts` | 私有一次性许可、完整 ZIP 事实、受管执行边界复核与扩展商店 P3 安装协调（`handleInstallUrl` / `installFromIntent` / `restoreInstalledGraph` / 吊销巡检 / Web Locks） | `createManagedLoadAuthority / createRegistryCoordinator / loadManaged` | 保留普通与离线手动导入入口；`BootResult.registry` 与 `frame.registry` 不暴露给 `shell`、`globalThis` 或 Cordis 根上下文 |
| `src/shared/`、`build/web-origins.ts` | 提供跨层共享的 RPM 结构（含弃用实现位元数据）、JCS+SHA-256、契约兼容、安全路径校验与网页 release 回环源拒收 | `src/shared/rpm.ts`、`parseWebOrigins`、`validateDeprecatedSlotTargets` | 构建期（含 `build/rpm-plugin.ts`）与运行期共用纯工具 |
| `src/core/` | 内核七步装载/三态裁决与 16 个已实现大插件契约实现 | `src/core/kernel/loader.ts` | 受控挂载在 Cordis 根上下文的核心与业务插件 |
| `src/core/online/`、`src/shared/online-*.ts`、`src/shared/hotfix-guard.ts`、`src-tauri/src/online_vault.rs`、`src/trust/online-vault.ts`、`src/shell/{online-hub-modal,gacha-modal,payment-modal}.ts` | Online 根插件（`online@1`）开放 REST/JSON v1 协议（36 端点／32 错误码）、`net:transport@1`／`gacha:rng@1`／`payment:provider@1` 受管实现位切换、`online:resolve-endpoint` 与 `gacha:resolve-pool` 机制插槽、宿主持有凭据保险库（`account:auth`）与 17 条 `Callers::TrustFrame` 限定 `host.online.*` 路由（含受限代理 `host.online.authed` 与支付专属隔离通道 `host.online.payment.{request,callback.start,callback.poll}`）、分发热更新／远程签名清单同步／禁改大插件与 RPM 双重硬守卫（`update:hotfix`、`update:on-progress`、Rust `host.online.download.*`）、活动日程公告与邮箱（`liveops:schedule`、`liveops:mail`、`liveops:on-event`）、社交好友与公开名片／助战（`social:friends`、`social:profile`、`social:on-update`）、扭蛋与支付（`gacha:pools`、`gacha:draw`、`gacha:on-result`、`payment:catalog`、`payment:orders`、`payment:on-order`）及顶栏「在线中心」「扭蛋」「商城」弹窗 | `NetTransportSlot`、`GachaRngSlot`、`PaymentProviderSlot`、`createIsolatedOnlineVault`、`createHotfixManager`、`createLiveopsManager`、`createSocialManager`、`createGachaManager`、`createPaymentManager`、`parseHotfixManifest`、`assertHotfixArchiveSafe`、`online_vault::{download_start,authed_request,payment_request,payment_callback_start,payment_callback_poll}` | `test/contract/online-protocol.test.ts`、`online-account.test.ts`、`online-hotfix.test.ts`、`online-liveops-social.test.ts` 与 `online-gacha-payment.test.ts` 验收协议版本协商、错误码、令牌／支付秘钥零泄漏、登录引继实名、远程签名清单同步、热更新及硬约束、活动／邮箱／社交、扭蛋（含离线模拟与 `gacha:resolve-pool`）与 Rust 回环／独立信任源 HMAC-SHA256 支付回调核验、`host.online.authed` 拒收 `/v1/payment/`、Guard 只读边界与外壳联调 |
| `src/shell/host-backend.ts`、`src/core/platform/host-backend.ts`、`src/shared/host-types.ts` | 宿主后端 `host:backend@1` 的「用户显式选择 ＞ 能力档位匹配 ＞ 内置默认」解析、卸载回落与严格 IndexedDB 持久化及独立设置「宿主与平台」切换 | `createHostBackendPreference`、`HostBackendSlot`、`isHostBackendName` | `test/contract/host-backend-persistence.test.ts` 与 `test/contract/host-switch.test.ts` 验证权限拦截、重启恢复与装载固定 |
| `src/shell/story-keyboard.ts`、`src/shared/story-keys.ts`、`src/shell/input-scheme.ts`、`src/core/platform/input-scheme.ts` | 独立设置整组校验并保存剧情键位与第三方输入方案偏好（`input:scheme@1`），Platform 按「注册＋用户选择」分派 | `createStoryKeyboard`、`createInputSchemePreference`、`InputSchemeSlot`、`createSchemeInputRoute` | `test/contract/story-keyboard.test.ts` 与 `test/contract/input-scheme.test.ts` 从设置页切换、重启恢复并进入剧情验证 |
| `src/shell/gamepad.ts`、`src/shell/touch-gestures.ts`、`src/shell/two-finger-tap.ts`、`src/shared/input-route.ts`、`src/core/platform/` | 外壳采样标准手柄并识别剧情层六项多指手势（双指轻点返回、双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP），路由与第三方 `input:scheme@1` 只读判定动作 | `input:route.resolve`、`bindStoryTouchGestures`、`bindTwoFingerTap` | 内置渲染器与外壳按焦点和层级消费输入；`test/contract/multi-touch-gestures.test.ts` 与 `test/contract/two-finger-tap.test.ts` 验收手势阈值、捏合保护与隔离边界 |
| `src/core/platform/performance.ts`、`src/core/stage/director.ts` | Platform 观测首帧后的帧间隔，Stage 按当前档位执行镜头震动 | `perf:tier.current()`、`applyCamera` | `test/contract/performance-tier.test.ts` 对照两档的剧情、战斗与存读档结果 |
| `src/core/platform/index.ts`、`src/core/stage/motion.ts` | Platform 读取系统减少动态效果偏好，内置舞台逐帧决定是否绘制震动偏移 | `a11y:reduced-motion.current()`、`animateCamera` | `test/contract/reduced-motion.test.ts` 在震动途中切换偏好并核对实际镜头位置 |
| `src/core/save/`、`src/core/growth/`、`src/shell/{playback,settings-screen,inheritance-modal}.ts` | 存档 20 手动槽／10 轮转本地自动槽（`auto-01`–`auto-10`）／6 轮转快速槽（`quick-01`–`quick-06`）、`SaveAutoQuickControl`、IndexedDB `DB_VERSION = 5`、云同步／默认导出局部隔离、周目规则预检、养成依赖与新槽事务及剧情工具栏「快存」「快读」/`F5`/`F9` | `src/core/save/{slots,manager,storage,cloud-sync,inheritance,index}.ts`、`src/core/growth/inheritance.ts`、`SaveAutoQuickControl` | `test/contract/save-inheritance.test.ts`、`test/contract/save-auto-quick.test.ts` 与 `test/ui/save-auto-quick.test.ts` 覆盖自动／快速轮转、离线隔离、快读确认恢复与周目边界 |
| `src/core/collection/{data,logic,screen,index}.ts`、`src/shared/skin-names.ts`、`src/shell/collection.css` | Collection（`collection@1`）图鉴／任务／商店、静态任务奖励（`rewards?` 校验、自身与跨任务旗标互斥、6 步领取预检与 `questMutating` 非持久重入保护）及 `collection.quests.rewards` 列表皮肤登记 | `QuestRewardItem`、`validateQuestRewards`、`questTrackingProblem`、`collection.quests.rewards` | `test/contract/collection.test.ts` 与 `test/ui/collection-screen.test.ts` 覆盖静态奖励校验、预检原子性、重入锁定、分离刷新提示与 列表项与地图热区皮肤约束 |
| `src-tauri/` | Tauri 2 桌面与 Android 原生外壳、静态路由表与文件守卫 | `src-tauri/tauri.conf.json` | 原生宿主能力提供方 |
| `test/unit/` | 约束 60 秒期限回滚、RPM 摘要与四层依赖边界的单元测试 | `test/unit/layering.test.ts` | Vitest Node 侧机械防退化守卫 |

## `src/boot/`

从外壳挂载开始接管启动校验、宿主一次性判定、60 秒 `BootRun` 期限以及独立源信任页面初始化。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| `src/boot/main.ts` | 串联 RPM 检验、宿主建立、Kernel 挂载、内置包装载与首帧后非阻塞 `boot:settled` 调度 | `bootSteps / selectHost / setState / afterFirstFrame` | 前端应用入口 HTML |
| `src/shell/editor-player.ts`、`src/shell/editor-program.ts`、`src/boot/editor-playback.ts` | 节点预览、完整试玩的入口校验及临时播放环境 | `createEditorPlayer / playtestProgram / editorPlayback` | `test/contract/editor-playback.test.ts` |
| `src/core/author/language-pack.ts`、`src/shell/editor-languages.ts`、`src/shell/editor-language-import.ts`、`src/boot/editor-playback.ts` | 按文本键编辑译文，在台词或选项上切换语言，导出语言包，或预览并读回工作区导出的 ZIP 和目录 | `createLanguageWorkspace / readLanguagePack / createLanguagePanel / editorPlayback` | `test/contract/editor-languages.test.ts` |
| `src/core/author/image-pack.ts`、`src/core/author/media-pack.ts`、`src/shell/editor-images.ts`、`src/shell/editor-media-import.ts`、`src/boot/editor-assets.ts` | 校验多张 PNG 图片与音频资源、绑定背景/立绘/BGM/音效/语音到剧本节点、为临时播放提供多资源快照，并支持媒体 `resourcepack` 导出与读回续改 | `prepareImage / createMediaWorkspace / readMediaPack / createImagePanel / openEditorAssets` | `test/contract/editor-images.test.ts`、`test/contract/editor-media.test.ts` |
| `src/core/author/skin-pack.ts`、`src/core/author/png.ts`、`src/shell/editor-skins.ts`、`src/shell/editor-skin-import.ts` | 可视化编辑控件级换皮所需设计变量（`tokens`）、PNG 贴图、九宫格与控件样式定位（九宫格与底图互斥，列表项与地图热区禁定位），在同源隔离 `<iframe>` 内挂载 `createSkinEngine` 实时预览，并导出/读回含 `units/assets` 与 `units/data` 的标准 `bundle` | `createSkinWorkspace / readSkinBundle / checkSkinMeta / createSkinPanel / createSkinImport` | `test/unit/skin-pack.test.ts`、`test/contract/editor-skins.test.ts` |
| `src/core/author/workshop-source.ts`、`src/core/author/workshop.ts`、`src/shell/editor-workshop.ts` | 将命令积木与受控 ESM 相互转换，生成命令插件和可选的编辑器提示 Mod。按当前清单核验作者签名后写出各单元 | `readCommandSource / prepareWorkshop / createWorkshopPanel` | `test/contract/editor-workshop.test.ts` |
| `src/core/author/datapack.ts`、`src/shell/editor-export.ts`、`src/shared/zip.ts` | 从当前草稿生成单图单章节数据包，导出 ZIP 或提交到宿主目录 | `exportDatapack / createDatapackPanel / writeZip` | `test/contract/editor-datapack.test.ts` |
| `src/core/author/project-pack.ts`、`src/shell/editor-project.ts` | 管理多图多章节项目、跨图与章节拓扑校验、可选附带已签名命令插件（拒收 Mod）及 `units/assets`→`units/plugins`→`units/data` 整项目 `bundle` 导出读回与全项目同构试玩 | `createProjectWorkspace / readProjectBundle / createProjectPanel` | `test/unit/project-pack.test.ts`、`test/contract/editor-project.test.ts`、`test/ui/editor-project.test.ts` |
| `src/core/kernel/loader.ts`、`src/core/author/node-view.ts` | 从已获准的单元重新装载命令与节点钩子，将钩子输出限定为积木标题和参数提示 | `Loader.openEditor / resolveBlock` | 编辑器临时播放、`test/contract/editor-playback.test.ts` |
| `src/core/author/doc.ts`、`src/core/author/blocks.ts`、`src/shell/editor-draft.ts`、`src/shell/editor-block-placement.ts` | 提供分类积木模板、鼠标／触控／键盘插槽放置与递归条件编辑；有效放置后经控制面同步原 IR，保留未完成代码与取消边界 | `EditorDoc / inspectBlockPalette / createEditorDraftPanel / createBlockPlacement` | `test/contract/editor-workbench.test.ts`、`test/contract/editor-playback.test.ts`、`test/ui/editor-block-layout.test.ts` |
| `src/shared/ops-protocol.ts`、`src/core/author/ops.ts`、`src/shell/editor-ops.ts` | 仅进编辑器构建的运营后台服务与开放 v1 `/v1/ops/*` 协议，负责 6 类 Online-v1 配置生成、强校验、离线导出与受控适配器发布 | `validateOpsPayload / exportOpsPayloadJson / createOpsConsole / createOpsPanel` | `src/core/author/index.ts`、`test/contract/editor-ops.test.ts` |
| `src/core/author/telemetry.ts`、`src/shell/editor-telemetry.ts` | 默认关闭、审阅留痕、零 PII 白名单脱敏与 7 天 TTL 的匿名埋点服务，以及显式选用的 `telemetry:sink-impl@1` 管理 | `createTelemetryManager / sanitizeTelemetryInput / createTelemetryPanel` | `src/core/author/index.ts`、`test/contract/editor-telemetry.test.ts` |
| `src/boot/deadline.ts` | 维护启动总时限与后进先出逆序清理栈 | `BOOT_DEADLINE_MS / withDeadline / BootRun` | `src/boot/main.ts`、`test/unit/boot-deadline.test.ts` |
| `src/boot/trust.ts` | 独立信任源入口，按宿主选择存储、Registry Vault 并挂载授权与商店 UI | `hasTauri / createRegistryVault / serveTrustPage / startTrustUi` | 独立信任页入口 HTML |
| `src/trust/registry/`、`src/trust/registry-vault.ts`、`src/trust/ui/registry-dialog.ts` | 商店 P3 协议核（PQ 双签、JCS/CAS、DAG 求解、权限 Diff、自包含 ZIP 事实）与 SUI 授权对话框 | `createRegistryVault / registryConfirmDialog / extractAndVerifyZipFacts` | `src/boot/trust.ts`、`src/trust/page.ts` |
| `src/host/web/registry-store.ts`、`src/host/tauri/registry-store.ts` | 浏览器 IndexedDB（`adv-registry-v1`）与 Tauri IPC 商店存储及元数据/归档桥接 | `indexedDbRegistryStorage / tauriRegistryHost` | `src/boot/trust.ts`、`src/boot/registry-coordinator.ts` |
| `src/host/tauri/ipc.ts` | 原生宿主判定与 IPC 桥接（同时识别 `__TAURI_INTERNALS__` 与 `__ADV_HOST_INVOKE__`） | `hasTauri / tauriInvoke` | `src/boot/main.ts`、`src/boot/trust.ts` |

相关专题：[构建期 RPM 与 60 秒启动期限](modules/rpm-and-boot.md)、[分层守卫、双端宿主与独立信任通道](modules/host-and-trust.md)。

## `src/shared/`

存放零宿主耦合、零业务插件耦合的基础契约校验、哈希计算、规范化（JCS）、字节编码与状态码定义，与构建脚本 `build/rpm-plugin.ts`（`loadContracts`、`rpmBody`、`finishRpm`）及 `build/scan-release.mjs` 协同冻结清单基线。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| `src/shared/rpm.ts` | RPM 形状防篡改校验与 JCS+SHA-256 哈希同算实现 | `isRpmShape / computeManifestHash / hashedRpmFields` | `build/rpm-plugin.ts`、`src/boot/main.ts` |
| `src/shared/build-profile.ts` | 构建期发行能力冻结对应的纯函数 Guard 准入规则（禁 Mod、禁皮肤写入、拒收历史 Ed25519 签名） | `createProfileGuardRules / ProfileGuardOptions` | `src/boot/main.ts`、`test/unit/distribution-pruning.test.ts` |
| `src/shared/slots.ts`、`src/core/kernel/{loader,guard/proxy}.ts` | 标准槽位先校验再按实际插入记账；清理按请求与条目身份配对，覆盖异常和同步卸载 | `ImplSlot.register / MechanismSlot.hook / WriteAuthorizer` | `test/contract/slot-write-accounting.test.ts`、`test/contract/deprecated-slot.test.ts` |

相关验证：`test/unit/rpm.test.ts`、`test/unit/layering.test.ts`。

## `src/core/`

承担除内置宿主以外的全部扩展单元与根结构安全准入，将「只读取证」与「无状态三态裁决」严格隔离；其余 15 个业务大插件同样位于 `src/core/*/contract.ts` 并彼此禁止直接导入，仅通过容器交互。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| `src/core/kernel/index.ts` | Kernel 根插件入口，校验其余根插件并对外注册受控服务（支持注入扩展 `guardRules`） | `KernelControl / RootModuleRef / KernelConfig` | `src/boot/main.ts` |
| `src/core/kernel/manifest.ts` | 对 `pack.json` 进行形状、持久化级别、可选 `invokes` 与特定实现位格式校检 | `parseManifest / CONTENT_ROOTS / CODEC_SLOT` | `src/core/kernel/inspect.ts` |
| `src/core/kernel/inspect.ts` | 读取 ZIP/目录内容、逐文件校验哈希与发布者签名并提取事实 | `inspect / InspectedUnit` | `src/core/kernel/loader.ts` |
| `src/core/kernel/guard/policy-tree.ts` | 策略节点树匹配求值与不可变 `UnitPolicyGrant` 编译 | `compileUnitGrant / evaluatePermissionTree` | `src/core/kernel/guard/judge.ts`、`src/core/kernel/guard/proxy.ts` |
| `src/core/kernel/guard/rules.ts` | 拆分 `GuardRule[]` 可组合规则管线，消除硬编码列表并支持拓展规则 | `BUILTIN_GUARD_RULES / createGuardPipeline` | `src/core/kernel/guard/judge.ts` |
| `src/core/kernel/guard/judge.ts` | 无状态 `fail-closed` 判定纯函数，输出三态 `Verdict` 与 `UnitPolicyGrant` | `evaluateGuard / judge / DEFAULT_BUDGET / Verdict` | `src/core/kernel/loader.ts`、`src/core/kernel/index.ts` |
| `src/core/kernel/guard/proxy.ts` | 统一 Cordis 内核级 AOP 代理拦截层与 `ask-on-use` 混合异步提权 | `KernelGuard / createGuardedUnitState` | `src/core/kernel/loader.ts` |
| `src/core/kernel/loader.ts` | 编排七步单元装载、作用域注入、数据挂载、非拒绝弃用实现位审计（`AUDIT_DEPRECATED_SLOT`）与卸载回滚 | `LoaderConfig / LoadOutcome / ReportEntry` | Kernel 内部、外壳有限控制面与 `test/contract/deprecated-slot.test.ts` |
| `src/core/asset/{variant-rules,pipeline,index}.ts` | 校验自动变体旁文件，在解析阶段冻结规则与环境，维护候选依赖及缓存失效 | `parseVariantRules / matchingVariants / AssetPipeline` | `test/unit/asset-variants.test.ts`、`test/contract/asset-variants.test.ts` |
| `src/core/translate/{memory,jobs,index}.ts`、`src/core/kernel/loader.ts`、`src/shell/translate.ts` | 在选定 codec 的实际作用域下管理内存产物会话，经普通目录读取与准入逐包装卸；关闭后释放来源 | `TranslateControl / PreparedOnlineTranslation / KernelOnlineSession / createMemoryOutput` | `src/boot/main.ts` 协调封闭控制面；`test/contract/translate-online.test.ts` 与 `test/ui/translate-board.test.ts` |
| `src/core/battle/pack/{strike,defaults}.ts` | 每击在目标机制前重定向失效目标并清旧格；有效目标显式格、多格覆盖和 Mod 子集原点保持 | `targetStep / defaultTargeting` | `test/contract/battle-targeting-current.test.ts`、`test/contract/battle-damage.test.ts` |
| `src/core/*/contract.ts` | 声明 16 个已实现大插件（`runtime` 15、`editor` 16）的服务方法、阶段策略与插槽 | 各根插件契约导出 | `build/rpm-plugin.ts` 与 `Kernel` |

相关专题：[七步单元装载管线与三态 guard 裁决](modules/loader-and-guard.md)；相关验证：`pnpm run test:node -- rpm`、`pnpm run test:node -- layering`。

## `src-tauri/`

提供桌面与 Android 原生外壳、自定义协议源隔离、文件守卫与静态原生路由表。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| `src-tauri/tauri.conf.json` | 声明原生应用标识、标题与调试端口等宿主配置 | `io.weftale.app` / `Weftale` | Tauri 2 构建与运行宿主 |
| `src-tauri/src/registry_store.rs`、`src-tauri/src/routes.rs`、`src-tauri/src/debug.rs` | 提供限定 `Callers::TrustFrame` 的 7 条 `host.registry.*` 原生路由（CAS 状态、白名单元数据抓取、限流允许重定向校验下载、区分缺失与符号链接的只读分块、GC 与深链激活）及 `debug-channel` 下测试用回环/根覆盖路由 | `registry_store / debug::registry_root / routes::table / routes::dispatch` | 独立信任页经 `advipc` 调用 |
| `src-tauri/gen/android/app/src/main/java/io/weftale/app/`、`src-tauri/src/android.rs` | Android 页面重建时重新接入来源桥和返回键，后台窗口由系统释放后可回到原任务 | `MainActivity.onWebViewCreate`、`HostBridge`、`create_main_window` | Android 主窗口 |

相关验证：已提交的历史记录包含 Windows WebView2、Android 14（API 34）模拟器、macOS 15.8.3（WKWebView）及 Linux WebKitGTK 原生宿主契约与冒烟测试，具体批次、跳过与失败项见[指南同步记录](change-log.md)。这些记录不代表本次文档复核重新执行了原生验收。Linux 入口为 `pnpm run test:tauri:linux*`，驱动位于 `test/host/linux-webdriver.mjs`（含 `--mode registry` 扩展商店端到端模式）。

## `test/unit/`

通过静态导入扫描与内存单元契约，守卫分层解耦边界、RPM 摘要一致性及超时清理等核心不变式。

| 重要代码 | 功能 | 关键符号 | 调用方 / 使用方 |
| --- | --- | --- | --- |
| `test/unit/layering.test.ts` | 静态扫描源码禁止跨根插件互导、禁止核心层直接引用宿主或 `cordis` 运行时 | 五项分层依赖断言 | `pnpm run test:node` |
| `test/unit/spec-conformance.test.ts`、`test/unit/distribution-pruning.test.ts` | 校验 `weftale-spec` 快照完整性、8 组 Schema 与 87 份向量及 `standalone-closed` 真实 Vite 静态裁剪 | `verifySpecSnapshot / loadDistributionProfile / createProfileGuardRules` | `pnpm run spec:check` 与 `pnpm run test:node` |
| `test/unit/rpm.test.ts`、`test/unit/web-origins.test.ts` | 验证 `runtime`/`editor` 目标插件集差异、前后端哈希等价性、弃用实现位约束与网页发布回环源拒收 | `loadContracts / computeManifestHash / parseWebOrigins` | `pnpm run test:node` |
| `test/unit/boot-deadline.test.ts` | 覆盖按时返回、异常逆序回滚与超时后滞后协程拦截 | `withDeadline / BOOT_DEADLINE_MS` | `pnpm run test:node` |
| `test/unit/guard-policy-tree.test.ts` | 验证策略树匹配、可拓展 `GuardRule` 管线与细粒度契约/RPM 校验 | `evaluateGuard / validateContractDecl / isRpmShape` | `pnpm exec vitest run --project node` |
| `test/contract/guard-proxy-runtime.test.ts` | 验证真实 Cordis 内核下的 Guard Proxy 同步拦截与 `ask-on-use` 混合提权 | `KernelGuard / applyApproval / querySnapshot` | `pnpm exec vitest run --project node` |
| `test/contract/registry-p3.test.ts`、`test/ui/registry-dialog.test.ts` | 覆盖双签安装闭包、Web Locks 互斥、`trusted-realm` 独立勾选与 Diff、故障逆序回滚、断网恢复、运行期吊销隔离、级联卸载与三类非特权安装入口及 SUI 对话框 | `createRegistryCoordinator / createRegistryVault / registryConfirmDialog` | `pnpm exec vitest run --project node` / `--project web` |
| `test/host/linux-webdriver.mjs`、`test/host/linux-registry-e2e.mjs` | 驱动真实 Linux Tauri WebKitGTK 原生宿主执行冒烟隔离检查（57 项）与 `--mode registry` 4 阶段端到端测试（`weftale://install` 302 下载、断网恢复、在线吊销 seq=2 卸载、`trusted-realm` 门禁与隔离重启） | `runRegistryE2e / WebDriverClient` | `pnpm run test:tauri:linux:smoke` / `node test/host/linux-webdriver.mjs --mode registry` |

## 覆盖范围

本代码地图覆盖 `build/`、`src/boot/`、`src/shared/`、`src/core/kernel/`、`src/host/`、`src/trust/` 及 `test/unit/` 中的启动主链与核心准入模块，并标明其余 15 个已落地业务根插件（`asset`、`audio`、`author`、`battle`、`collection`、`explore`、`extra`、`growth`、`online`、`platform`、`save`、`scriptplay`、`stage`、`text`、`translate`）的所在位置。其余业务大插件的细节契约、剧本 IR 格式与底层协议规范见独立契约规范站（`https://docs.cbnv.me/weftale-spec/`），使用指引与功能状态见表层文档站（`docs-site/`）；构建生成目录（`dist/`、`dist-editor/`）、依赖安装目录（`node_modules/`）与文档站（`docs-site/`）不在第一方内核代码地图展开。

证据状态：除特别标注外，本页基于当前源码已确认。
