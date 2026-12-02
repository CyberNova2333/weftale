# Kernel 接口

当前契约为 `kernel@1`，声明见 [contract.ts](contract.ts)，入口类型见 [index.ts](index.ts)。本页描述已有实现；完整阶段验收仍未完成。

## 服务、机制插槽与实现位

| 名称 | 类别 | policy | 当前行为 |
| --- | --- | --- | --- |
| `kernel:loader` | 服务 | `closed` | 查询单元与挂起列表，核对插槽登记的写入方；不提供装载入口 |
| `caps:*` | 按单元注入的能力服务 | `closed` | 只在该单元的隔离作用域提供已批准且可用的能力 |
| `guard:report` | 服务 | `closed` | `entries()` 返回判定报告；只在 Kernel 自身的隔离作用域可见 |
| `kernel:unit-files` | 服务 | `closed` | `read(unitId, path)` 只读访问已装载数据包与资源包的文件，每次读取复核 sha256；`files(unitId)` 列出其内容文件路径；代码单元的文件与清单不经此暴露 |
| 无 | 机制插槽 | — | Kernel 不提供改写准入判定或装载管线的钩子 |
| `kernel:pack-reader@1` | 实现位 | `public` | `multi`，按包形态分派；内置 `directory`、`zip`、`builtin` |

包读取实现位的 `onUnload` 为 `vacant`：第三方形态撤销后，该形态不再可用；三个内置条目不随扩展卸载。新增实现通过 Cordis 的服务代理调用 `register`，在单元清单的 `registers` 中声明同一插槽与实现名，卸载时由其作用域自动撤销。重名登记被拒绝。

槽位声明保存为独立的只读快照，授权回调使用运行期私有字段；普通属性赋值不能改变被核验的槽位身份或替换内部授权回调。`registerBuiltin` 只供所属根插件直接初始化，经服务代理调用会被拒绝。这些约束不改变同 realm 隔离的现有限制。

`kernel:loader` 的方法：

| 方法 | 返回值与作用 |
| --- | --- |
| `units()` | `UnitInfo[]`，每项包含 `id`、`version`、`name`、`publisher`、`kind`、`signed`，以及清单已声明的 `flagNamespaces`／`persistence`；返回只读副本 |
| `pending()` | 正在准入或等待裁决的稳定 ID 列表 |
| `authorize(caller, request)` | 核对调用方归属与清单声明；不通过时抛出 `SlotError` |

`authorize` 由插槽内部使用，不构成用户授权入口。代用户选择实现（实现位的 `select`、界面实现位的 `choose`／`restore`，TBD 6 第 ① 级）只属控制面：根上下文（外壳与 boot）与框架本体可以，单元经服务代理调用一律拒绝，清单也无从声明。声明登记与写边核对是框架的流程约束；同一 JavaScript realm 内无法全面阻止任意扩展绕过 Cordis 约定访问服务或创建子树。

代码单元的 `apply` 拿到的是按清单裁剪过的上下文（设计文稿附录 D Q75）：

- `intercept(名)` 的名字须在 `writes.intercepts` 内；
- isolate 域内 `provide(名)` 的名字须在 `writes.isolateProvides` 内；
- isolate 域之外的 `provide` 一律报错。单元不能在公共命名空间新增服务，对外提供的东西只经实现位或 registry。

未声明的调用抛出 `SlotError`。这两类调用与插槽登记、hook 一起记为已发生的写边；装载后核验时，声明了却没有发生同样判为不符，并卸载单元。子插件，以及经 `isolate`、`intercept` 派生出的上下文，都继承这层裁剪；经 `ctx.root` 等途径绕开的调用不在此列。

## 通知

| 名称 | 载荷 | 触发时机 |
| --- | --- | --- |
| `kernel:on-unit-loaded` | `UnitInfo` | 单元完成当前装载流程 |
| `kernel:on-unit-rejected` | `{ id, code }` | 单元被拒绝，或装载后核验失败；无法识别 ID 时为 `"(未识别)"` |
| `kernel:on-unit-unloaded` | 同 `kernel:on-unit-loaded` | 单元已卸载（含装载后核验失败后的卸载） |

这些通知通过 Cordis 广播，回调返回值不参与装载判定。

`flagNamespaces` 是包持有的旗标命名空间列表；格式不合法、重复声明或与已装载／正在装载的单元冲突会被拒绝。
`core`／`sui` 保留给框架。声明随单元卸载释放；卸载不删除已保存的旗标或归属登记。

## 外壳控制面

boot 经 `KernelConfig.onControl` 接收 `KernelControl`，该对象不注册为扩展服务。配置中的 `rpm`、`channel`、`host`、`trust`、`signingList` 与根入口引用由 boot 提供。

`host` 是 boot 选择的内置后端，仅提供实现位选择的基线能力档。实际执行后端由每次 `load` 开始时经 Cordis 读取 `host:backend@1` 的当前条目确定，不固定使用启动时的后端。

| 方法 | 参数与结果 |
| --- | --- |
| `load(ref)` | `ref` 为 `{ form, source }`；返回各单元的 `LoadOutcome[]`，分发包内各单元分别判定 |
| `unload(id)` | 撤销该单元的作用域；ID 不存在时直接完成。该单元正在装载（判定、等待裁决、执行入口或挂载期间）时，本次装载在下一个检查点撤销，以 `LOADER_UNLOADED` 结束、不发 `kernel:on-unit-loaded`（附录 D Q76） |
| `registrySources(registry, entryId)` | 写过该 registry 条目的全部包（名称与版本，按叠加顺序）；只给控制面，单元经 registry 服务看不到来源（附录 D Q53） |
| `implSource(slot, name)` | 某实现位上某个实现由哪个已装载单元登记（按实际发生的写边）；框架本体登记的为 `undefined`。只给控制面，供设置界面显示「登记单元」（附录 D Q86） |
| `updateSigningList(input)` | 交给信任绑定核验官方清单；接受返回 `true`，序号不大于当前清单返回 `false`，格式、签名或存储异常则拒绝 Promise |
| `units()`、`pending()` | 与上述服务相同的查询 |
| `report()` | 返回 `{ unitId, code, at }` 列表，`at` 为 UTC 毫秒，不包含信任参照值 |
| `observations()` | 返回直接挂在根上的未知子树记录，以及启动层转入的 CSP 动态代码拦截记录；只是观测结果，不代表已阻止此行为 |

成功结果为 `{ status: 'loaded', id, kind, notices }`；拒绝结果为 `{ status: 'rejected', id?, code }`。同一 ID 已装载或正在判定时，拒绝码为 `LOADER_VERSION_UNSATISFIED`。待用户裁决不是最终结果：`load` 保持等待，收到答复后重读信任快照并重新判定。

根结构不符时，启动抛出带 `code`、`rootId` 的 `StartupRejected`。一般单元错误通过 `LoadOutcome` 和报告返回。原因码与通用说明集中在 [codes.ts](../../shared/codes.ts)。

根插件与单元作用域按 `fiber.ctx.fiber` 记录身份，与 Cordis 的生命周期事件保持一致；`plugin()` 返回的可等待包装对象只用于等待。合法作用域的创建与卸载不记为外来子树；等待依赖的单元激活后仍执行装载后核验，核验监听随作用域卸载撤销。

## 包来源与核验

读取契约见 [packs/reader.ts](packs/reader.ts)：

| 形态 | `source` 的形状 |
| --- | --- |
| `builtin` | `{ files: Record<相对路径, Uint8Array> }` |
| `directory` | `list()` 返回 `{ path, size, modifiedAt?, owner? }[]`；`read(path)` 返回文件字节 |
| `zip` | `{ size, read(offset, length) }` 随机读取接口；只接受 store／deflate，拒绝分卷、ZIP64、加密、路径穿越、重名项和越界内容 |

三种形态都返回 `PackReader`，提供 `form`、`files()`、`read(path)` 以及可选的 `sourceInfo()`。目录文件的所有者与修改时间逐文件记录；外部归档的来源信息单独传递，不冒充内部条目信息。修改时间使用 UTC 毫秒；宿主无法查得的信息缺省，不猜测写入方。

包的清单类型和机械校验见 [manifest.ts](manifest.ts)，核验实现见 [inspect.ts](inspect.ts)。代码单元只许单文件入口（设计文稿附录 D Q76）：`code/` 下只能有清单 `entry` 指向的一个打包后的 ESM 文件，多出文件或入口不在文件表内即 `LOADER_MANIFEST_INVALID`；两端宿主都只暂存入口，包内模块之间的相对 import 不提供。归档 hash 取全部文件（含清单和签名文件）的相对路径与 SHA-256 表，经 JCS 后再计算 SHA-256；文件时间和重打包方式不参与该 hash。

清单解析与归档 hash 使用同一次读取的清单字节，签名文件也只读取一次。文件表和预算事实使用实际读取长度。通过核验的读取器在每次交付字节前复制并与私有哈希快照比对；核验后内容变化时，签名单元以 `GUARD_SIGNATURE_INVALID` 拒绝，未签名单元以 `LOADER_MANIFEST_INVALID` 拒绝。后续执行拿到的字节不再与来源缓冲区共用可变存储。

## 信任与能力

信任绑定类型见 [trust-types.ts](../../shared/trust-types.ts)。装载器只能取得待判单元相关快照、官方名单视图以及裁决结果，不读取整份个人信任库。

有效根签名且序号递增的官方清单自动接受并持久化；重启重新验签。撤销只拒绝新装载，已装载单元继续运行；更高序号的清单可以恢复密钥。清单过期时沿用名单并返回提示。个人批准仍须信任页内的用户操作。

能力按单元清单与宿主可用性判定。必需能力缺失则拒绝；可选能力缺失产生降级提示；获准能力仅在该单元作用域提供。两个内置宿主支持隔离专用的 `caps:raw-bytes` 与 `caps:fs-read`：只允许框架代隔离 codec 读取用户本次选择的输入，不向 Worker 提供能力对象；普通插件不可取得它们。`caps:net-fetch` 当前不可用。

一次装载的来源读取、准入与裁决等待期间允许用户切换宿主，但本次准入、重新判定、能力创建和模块执行固定使用开始时选定的同一后端；分发包各单元也沿用该选择。切换和后端卸载只改变后续装载，已有单元不迁移。选择与通知见 [Platform 接口](../platform/README.md)。

## 验证与当前限制

隔离执行基础见 [src/shared/isolated-realm.ts](../../shared/isolated-realm.ts)（与 Translate 的归档解压共用）与 `isolated-codec.ts`。清单 `registers` 落点为 `translate:codec@1` 的插件判为隔离运行：入口字节只作 Worker 源码，主 realm 不执行；该登记项须声明 `formats`，装载器以该单元身份登记代理条目（[codec-proxy.ts](codec-proxy.ts)），已获准的能力只随条目记录、不提供能力对象，运行时清单声明与导出的 `formats` 不一致即以 `invalid` 失败（附录 D Q52）。后者在 Worker 中装载 ESM，核对 `formats`，创建本地 `read(path)` 桥并调用 `decode(bytes, options)`；主线程按调用时的获准目录快照检查路径、实际长度和累计输入预算（翻译器同时至多 64 个读请求，每次读取至少按 4 KiB 计入输入预算，零字节文件也不能无限次读取），并检查输出包类别、文件路径、复制来源及累计输出预算。主页面只向 Worker 传消息与字节，不传读取闭包；取消后关闭隔离环境，不回传迟到结果。大缓冲区在消息跳转之间转移所有权，来源适配器交付的缓冲区先复制，不被转移。

`codec-output.ts` 把 Worker 返回的产物整理为标准目录文件表：`copyFrom` 经同一获准读取通道取得原始字节并计入输入预算；按实际字节生成 SHA-256，覆盖翻译器自报的 `files`，最后生成 `pack.json`。清单和数据条目复用装载器的机械校验，拒绝混入代码入口、能力或写边；最终清单字节也计入累计输出预算。产物还要作为单元装载，每个包按单元包预算（TBD 15）设限：单个文件不超过 256 MiB、文件数不超过 100,000、总量不超过 1 GiB。这三项与累计输出预算在 Worker 交出结果之前先核对一次（附录 D Q79），超出即报错、结果不转交主页面，说法与这里的复核相同；Worker 发来的拦截消息只认固定原因，不显示翻译器给的说明。翻译器在自己 Worker 内已经分配的内存不受框架限制（浏览器不提供单个 Worker 的内存上限），属已知限制。取消后不继续读取下一份复制来源，不返回半成品。返回的内存文件可交给普通装载入口，仍要重新核验并按未签名单元取得批准，不伪造签名或绕过 guard。

执行器已接入装载代理与 Translate 服务；输入适配器由框架在能力批准后绑定。默认离线模式经当前宿主写出器持久化；内置外壳也可选择只在当前会话内保留的内存产物，仍以普通目录来源进入 inspect、guard 与未签名包批准流程。Translate 的 ZIP 解压使用 Rust 同源编译的 WASM，并在独立隔离环境运行；缺少 Rust 解码能力时不能用 JS 代替二进制解析。输入输出预算不等于浏览器进程内存硬限额，取消不会强制中止来源适配器已经发出的外部读取。

在线生命周期只经内置控制面 `KernelControl.openOnlineSession({ jobId, codecName, codec, outputBytes })` 管理，不作为扩展服务开放。
Kernel 比对当前 codec 实现条目与代理引用，在实际登记单元的活动作用域下建立子作用域；不相信代理自报的身份，也不把 codec 的信任授予产物。
会话参数在入口固定，输出按完整来源累计计量，并核对首次目录枚举与 inspect 实际文件表的路径、大小一致性。同一来源重复加载不重复扣额，
单包卸载不返还额度。Translate 在复制前另按实际字节封存整个作业的所有产物，因此不把一般目录来源的自报大小当作内存已封存的证明。

会话关闭先中止作业、取消自己的待装载票据并阻止迟到结果进入准入，再逆序卸载仍属于它的实际单元记录；相同 ID 的外部重装不被旧票据误卸。
内存由 boot 等待 `closed` 后通知 Translate 释放，Kernel 不持有 Translate 的释放闭包。codec 卸载通过子作用域执行同一清理；
等待中的信任决定可以晚到，但已关闭会话不会再装载。对应回归见 `test/contract/translate-online.test.ts`。

共用契约用例覆盖四类单元装卸载、准入与拒绝、权限作用域、签名与清单更新、三种包形态及核验后文件变化，见 [test/contract](../../../test/contract)。网页和原生运行方法见 [项目 README](../../../README.md)。

- **弃用实现位 N-1 兼容审计（§14.7 V3、TBD 20）**：[contract-decl.ts](../../shared/contract-decl.ts) 的 `ImplSlotDecl` 与 [rpm.ts](../../shared/rpm.ts) 的 `RpmSlot` 支持 `deprecated: true`、`replacedBy` 与 `deprecatedSince`，在构建期经 `validateContractDecl` 与跨根 `validateDeprecatedSlotTargets` 核验替代目标存在且非自身或同为弃用后并入 `manifestHash`。N-1 兼容窗口内，单元仍可正常向弃用实现位注册并参与控制面选择；装载器放行后写入一条不计入准入拒绝的 `AUDIT_DEPRECATED_SLOT` 审计记录（含 `target`、`action` 及可选 `replacedBy` / `deprecatedSince`）并输出迁移动态告警。
- **网页独立源发布护栏（TBD 16）**：网页 release 构建通过 `parseWebOrigins`（`build/web-origins.ts`）拒绝任何回环或本地开发主机地址（`localhost`、`*.localhost`、`127.*`、`::1`、`0.0.0.0`、`::` 及 IPv4 映射回环地址）进入发布产物，不把具体部署域名写死在源码中。

数据包已接入内容 registry，资源包经 `kernel:unit-files` 提供已核验的读取能力，Asset 维护来源栈；内置信任页已接入批准／拒绝界面。正式根公钥与签名清单由开发者生成并入库。完整阶段出口及各平台覆盖仍以项目 README 的实际证据为准，不以单项通过代替全部验收。
