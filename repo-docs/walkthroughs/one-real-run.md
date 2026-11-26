# Weftale：一次真实主流程

用户打开外壳后，框架必须确认实际加载的根插件与构建期清单完全一致，并在独立源完成信任通道初始化后，才能交出可操作界面。本页跟踪一次从应用入口到界面就绪的完整运行，说明各阶段交接以及出错时如何逆序退场。

下面的分支表依据源码逻辑整理，代表一次启动在不同边界条件下的确定行为：

| 输入或状态 | 动作与结果 |
| --- | --- |
| 网页已准备好，关闭所有窗口后断网重开 | 读取配套的外壳、内置故事和独立信任页，再照常核验。需用的本机包可从「离线导入」重新装载 |
| 玩家在设置中更改剧情键盘 | 四个动作一起保存，可先交换再保存。重开应用会读回本机键位，读档不会替换它们。Esc 仍是系统返回 |
| 玩家在设置中切换宿主后端（`host:backend@1`） | 可显式选用「跟随自动」「内置宿主」或已装载第三方后端并由外壳经严格事务本机持久保存；不开放数据包自动声明；已选第三方后端卸载时回落内置并标「已卸载」（不被其他带能力档后端顶替），再装自动恢复；切换只影响后续新装载与新作业，已有单元不迁移 |
| 玩家在设置中配置下载线路、登录账号、热更新或打开顶栏「在线中心」「扭蛋」「商城」（`online@1`） | 线路与 `net:transport@1`、`gacha:rng@1`、`payment:provider@1` 偏好由外壳经严格 IndexedDB 事务持久保存（新注册实现不自动抢占 `builtin`）；账号登录、刷新、退出、引继与实名请求经 `boot` 建立的单次 `MessageChannel` 交由宿主持有的凭据保险库执行（Tauri 走 `Callers::TrustFrame` 限定 `host.online.*` Rust 路由与 `online-vault.json`，网页端走独立信任源 IndexedDB），主壳与扩展只收到白名单清洗后的摘要。热更新（`update:hotfix`）走清单与归档双重硬守卫严禁触及大插件、RPM、内置包或安全关键界面，流式下载（Tauri 经 `host.online.download.*` 暂存 `packs-staging/` 验 SHA-256 后原子发布至 `packs/`）完成后统一交由内核标准管线装载；远程签名清单同步交由独立信任页做根签名验证与单调 `seq` 原子写入。活动日程与公告（`liveops:schedule`）与公开卡池／商品目录（`gacha:pools`、`payment:products`）经公开非鉴权通道获取；邮箱、社交与真实扭蛋（`/v1/liveops/`、`/v1/social/`、`/v1/gacha/`）经受限鉴权代理（`host.online.authed`／独立信任源，显式拒绝 `/v1/payment/`）执行，扭蛋离线模拟走 `gacha:rng@1` 零触网；支付订单、余额与核验走专属隔离路由 `host.online.payment.{request,callback.start,callback.poll}`（Rust `127.0.0.1:0` 回环监听 + 随机防重放口令 + RFC 2104 HMAC-SHA256 或网页 `trust-origin-redirect` + WebCrypto HMAC-SHA256，绝不透传高敏秘钥，外部 `payment:provider@1` 不回落内置），以上在线回报均绝不改动单机 `Save` 存档 |
| 玩家在设置中切换第三方输入方案（`input:scheme@1`） | 插件登记的新方案不会自动替换内置方案，需手动选用并由外壳以严格事务持久保存；切回内置或卸载该插件后立即回落内置并恢复玩家剧情键盘，插件重装后自动恢复。系统 Esc、显式返回按钮、编辑区、非剧情界面与独立信任页始终受保护 |
| 玩家在剧情中使用标准手柄 | 上下方向键循环选择可用分支，确认键先展全文、再推进。返回键依次处理顶层弹窗、抽屉和剧情。独立信任页出现时暂停手柄输入，关掉后须松开再按 |
| 玩家在剧情中使用多指手势 | 双指轻点（400ms、8px 容差）按顶层弹窗→抽屉→剧情顺序返回；双指上滑历史、双指下滑／三指轻点隐藏恢复对话框、双指右滑切换 AUTO、双指长按（≥ 400ms）切换快进仅在纯剧情台词态生效，均经 `input:route` 与 `input:scheme@1` 只读分派（无坐标）；捏合缩放、祖先滚动、四指与中途切层均拒收且不误触单击，独立信任页与编辑区完全隔离 |
| RPM、入口哈希和内置包全部核验通过 | 外壳进入 ready，控制面正式移交 |
| `manifestHash` 与构建常量不一致 | 在启动期限内直接拒绝启动，不进入可用态 |
| 网页构建缺少独立信任页来源配置 | 启动层立即拒绝并提示检查网页构建入口配置 |
| 任一异步初始化步骤超过 60 秒 | 按 `BootRun` 逆序清理已建资源并拒绝启动；超时后才到达的撤销项就地执行 |

## Step 1: 先挂外壳，再校清单

外壳最先挂载到页面上，因此即使后续任何校验失败，用户界面也能稳定展示明确的原因码。启动过程读取内嵌于构建产物的根插件名单（RPM），用纯数据结构校验器逐字段检查形状、核验构建渠道，并对除 `manifestHash` 外的主体计算 JCS + SHA-256，要求与 `rpm.manifestHash` 完全一致后再核对 Kernel 入口字节。

对应实现（`src/boot/main.ts`、`src/shared/rpm.ts`），定位 `bootSteps`、`isRpmShape`、`computeManifestHash`、`BootRefused`；机制拆解见[构建期 RPM 与 60 秒启动期限](../modules/rpm-and-boot.md)。

## Step 2: 单点选择宿主并建立独立信任通道

应用是否在 Tauri 原生宿主中运行，只在启动层做一次判定。在网页环境下，必须预先配置独立的信任页来源（开发模式默认壳 `5173`、信任页 `5174`）；在 Tauri 环境下，通过宿主握手核对构建标识与清单摘要。建立独立源信任通道后立刻登记 `frame.dispose` 撤销回调，随后读取已签名发布者列表——绝不能在读取失败时用空名单降级继续。

网页宿主在启动时检查站点私有目录、文件写入方法和 Web Locks。若文件句柄只能读取，翻译作业会提示「当前宿主不支持写出产物」。已提交的产物仍可列出和读取。Tauri 写出则通过原生文件接口完成。

Android 系统重建页面后，新 WebView 会重新握手并接收物理返回键。后台页面已经释放时，回到原任务会重新进入外壳主页，玩家可从存读档面板读取上一次保存的进度。

信任页的就绪握手有独立的 10 秒期限；内置安全字体在页面加载完成后异步校验，全部通过前批准与撤销按钮维持锁定，拒绝与关闭操作保持可用。

对应实现（`src/boot/main.ts`、`src/boot/trust.ts`），定位 `selectHost`、`frame.dispose`、`trust.signingList` 与 `serveTrustPage`；物理隔离细节见[分层守卫、双端宿主与独立信任通道](../modules/host-and-trust.md)。

## Step 3: 交给 Kernel 核验其余根插件并挂载

启动层创建唯一的 Cordis 根上下文，并将宿主后端、信任绑定和根模块引用递交给 Kernel。Kernel 使用无状态纯函数 `judge` 对清单中的其余根插件逐一核验契约兼容与入口字节哈希（`runtime` 含 15 个根插件，`editor` 额外含 `author` 共 16 个），通过后逐个挂载并以 `ctx.provide` 暴露受 Policy 约束的服务。核心层插件彼此禁止静态互导，只通过容器交互。

编辑器目标在启动层取得 `AuthorControl`，内置包装载后打开「剧情编辑器」。在「并排」视图里插入一条台词，输入正文，右侧 IR JSON 会随之更新；在代码中改写正文，积木也会显示新文本。代码未写完或版本过高时，积木保留最近同步的结果。继续编辑代码，或点「读回当前草稿」恢复。扩展可通过 `editor:doc` 查询草稿和积木模板。

对应实现（`src/core/kernel/index.ts`、`src/core/kernel/guard/judge.ts`），定位 `judge`、`RootModuleRef`、`ctx.provide`；裁决与取证规则见[七步单元装载管线与三态 guard 裁决](../modules/loader-and-guard.md)。

## Step 4: 装载内置包并移交外壳控制面

全部根插件就绪后，系统对随产物分发的内置包同样执行装载控制流程（逐一验证清单与归档哈希）；任一内置包未能加载都会触发整条启动回滚。全部内置包就绪后，内核向内置外壳移交有限控制面（包含经私有钩子注入给内置外壳的 `SaveGcControl`、`SaveCloudControl` 与 `OnlineControl`）并切换为 `ready` 状态；随后 `afterFirstFrame()` 在首帧渲染完成后异步发出 `boot:settled`（设置 `dataset.advBootSettled = 'true'` 并触发 `shell.settle()`），按 BS2 先异步执行一次 `cloud.syncNow()` 再承接 `gc.scan()` 孤儿清理检查，并在玩家已配置在线线路时异步同步远程签名清单、检查热更新清单（只展示摘要、不静默下载大包）与静默刷新公开活动日程（仅当已登录时补充同步未读邮件数；离线或未配置线路时保持零网络请求），绝不阻塞启动首帧。此后如果选中了云传输实现，保存、删槽或恢复联网也会触发同步。网络请求在本地存档事务之外等待，玩家可以继续读写槽位。

收到 `boot:settled` 后，Platform 从前台页面取一批动画帧来判定本次运行的画质。切到后台会丢弃未采完的样本。低档播放镜头震动时，画面停在当前镜头，剧本仍在原定时刻继续。玩家在系统中开启「减少动态效果」时，内置剧情和战斗舞台从下一绘制帧起抑制镜头抖动，剧本等待和战斗结算照常。判定线和返回值见 [Platform 接口说明](../../src/core/platform/README.md)中的「舞台画质档位」。

进入短篇后，点击台词或按空格推进，点击选项或按回车确认。播放栏的「返回」与 Esc 共用剧情返回规则。打开存档再打开新周目预览，此时返回只关预览，原存档窗口继续显示。

自带短篇装载后，玩家可在存读档页选择已有槽位并打开「新周目」，从另一空槽回到首章。预览会读取原槽，确认后才创建目标槽和相应的同步记录。第三方存档插件的中断恢复契约与数据包规则示例见 [Save 接口说明](../../src/core/save/README.md#从存档开始新周目)。


对应实现（`src/boot/main.ts`、`src/core/kernel/loader.ts`、`src/core/save/index.ts`），定位 `control.loadBuiltin`、`shell.attach`、`setState`、`afterFirstFrame`、`SaveGcControl`、`SaveCloudControl`。

## Step 5: 失败或超时按逆序撤销全部资源

整条启动链共享 `BOOT_DEADLINE_MS`（60,000 毫秒）总预算，由 `withDeadline` 封装为 `BootRun` 事务。无论某一步抛出异常还是定时器到期，已登记的信任通道、定时器与上下文都会严格按后进先出顺序撤销；若某异步协程在超时后才继续执行到登记点，新登记的撤销回调立即就地执行并在 `run.live()` 阻断后续逻辑。

对应实现（`src/boot/deadline.ts`），定位 `BootRun.add`、`BootRun.live`、`BootRun.abort`、`withDeadline`。

## 验证这条行为模型

```sh
pnpm run test:node -- test/unit/boot-deadline.test.ts test/unit/rpm.test.ts test/unit/layering.test.ts
```

以上 Node 侧单元与结构测试可直接验证期限逆序撤销、RPM 双端同算哈希、双构建目标差异以及核心层静态隔离边界。实际双端集成与页面交互需另行执行 `pnpm run test:web` 与 `pnpm run test:tauri`。

理解单次启动主链后，可按职责前往[全仓代码地图](../code-map.md)定位各模块目录，或查看[源码调查与边界证据](../references/source-evidence.md)核对调查依据。

证据状态：除特别标注外，本页基于当前源码已确认。
