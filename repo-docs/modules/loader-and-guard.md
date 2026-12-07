# 七步单元装载管线与细粒度 Guard 守卫架构

**为什么拆成「取证」「纯函数策略树裁决」与「Cordis AOP 代理拦截」三层**：如果同一个函数既负责解压文件、又边读边改写权限状态，或依靠定时轮询拦阻写边，不仅难以防止同步篡改，还会引入性能与竞态问题。内核把外部单元（数据包、资源包、插件、Mod 与分发包）的准入拆为「只读取证 → 规则管线与策略树纯函数判定 → 基于 `UnitPolicyGrant` 的 Cordis 内核级 Proxy 拦截与混合按需提权」三个职责边界。

## 商店受管 ZIP 的独立执行入口

`KernelControl.loadManaged(bytes, permit)` 只交给受信启动调用方。它在首次异步等待前检查压缩 ZIP 的 256 MiB 上限、拒绝共享内存并复制字节，然后使用内置 ZIP 读取器核对完整归档和全部子单元。事实包含 ZIP 的摘要与长度，以及每个单元的目录、身份、版本、类型、归档摘要和签名身份；不接受扩展读包器自报的结果。普通 `load`、内置包和在线翻译会话沿用各自原有规则。

`src/boot/managed-load.ts` 用私有 WeakMap 签发一次性许可。许可固定预期事实与原始复核函数；失败也不能复用。装载器在用户裁决之后、读取入口之后、数据挂层、模块导入、首次激活及返回成功前复核。Tauri 的同步检查放在模块暂存完成与实际导入之间，检查失败会等待原生撤销暂存。已派发的动态导入不能承诺被抢占。

P2 接受数据包、资源包和受信 realm 的插件／Mod，并固定使用 boot 最初选择的后端。切换后的第三方后端、隔离 codec、延迟首次激活和编辑器复制受管单元会明确拒绝；已结束的装载许可也不能用于依赖恢复后的再次激活。`LOADER_MANAGED_DENIED` 表示许可、事实或复核失效，`LOADER_MANAGED_UNSUPPORTED` 表示当前路径不支持，ZIP 超限沿用 `GUARD_BUDGET_EXCEEDED`。

调用方仍须持有真实执行互斥并等待完整装载和清理。此入口不创建用户批准，也不实现完整安装图事务、跨上下文锁、运行态停用或任意代码副作用回滚。独立 Registry 状态控制器在商店仓库维护，尚未接入主框架的生产信任页和原生存储。

## 装载七步流水线

在 `src/core/kernel/loader.ts` 中，`load` 按固定七步驱动一次扩展单元装载，且仅对 `boot` 与内置外壳开放挂载入口（`kernel:loader` 对外服务只提供只读查询与写边授权）：

```text
包来源（PackReader）
  └─> ① parseManifest (pack.json 形状校验，支持可选 writes.invokes)
        └─> ② 版本与目标兼容检查 (format=1 / ir / targets)
              └─> ③ inspect (逐文件 SHA-256、按封装算法验签、archiveHash、dataWrites 取证)
                    └─> ④ evaluateGuard (Rule Pipeline + PolicyTree 纯函数裁决，生成 UnitPolicyGrant)
                          ├─> reject  ──> 记录 guard:report，广播 kernel:on-unit-rejected
                          ├─> pending ──> 挂起并交由独立信任页请用户裁决，重读信任快照后再判
                          └─> allow   ──> ⑤ 建作用域并注入已批 caps:*
                                            └─> ⑥ KernelGuard 挂载统一 Cordis 代理上下文 (`src/core/kernel/guard/proxy.ts`)
                                                  └─> ⑦ 装载后核验（异常即卸载）
```

### 清单形状与内容约束（`manifest.ts` + `inspect.ts`）

- **顶层目录白名单**：`parseManifest` 强制要求 `format: 1`；除 `bundle`（分发包，且禁止嵌套 `bundle`）外，单元包根目录仅允许 `pack.json`、`signature.json` 与 `CONTENT_ROOTS`（`data/`、`assets/`、`code/`）。
- **代码单元持久化强制声明**：`plugin` 与 `mod` 必须在清单中显式声明 `persistence`（`'none' | 'closed' | 'public'`）；缺失时由后续判定以 `GUARD_PERSISTENCE_UNDECLARED` 拒绝，防止插件静默写入无法清理或边界不明的持久数据。
- **可选运行调用预声明（`writes.invokes`）**：除写边 `hooks` / `intercepts` / `isolateProvides` 外，代码单元可在 `writes.invokes` 中声明拟调用的受控服务或方法（格式 `<service>` 或 `<service>#<method>`），以在装载 Phase A 一次性完成 `trusted` 方法授权；仅包含 `invokes` 不改变 `plugin` 分类。
- **翻译编解码强制隔离位**：登记到 `translate:codec@1`（`CODEC_SLOT`）的实现位必须声明非空且去重的 `formats` 数组，且装载器必须将其放入隔离域运行（`isolated: true`）。

### 可组合规则管线与策略节点树（`src/core/kernel/guard/rules.ts`、`src/core/kernel/guard/policy-tree.ts`、`src/core/kernel/guard/judge.ts`）

`evaluateGuard(input, options)` 与兼容入口 `judge(input)` 均为纯函数，不持有或缓存跨次状态，直接将单体检查拆解为有序 `GuardRule[]` 管线（`BUILTIN_GUARD_RULES` + 可选外部注入 `LoaderConfig.guardRules`）：

- **契约与 RPM 驱动元数据**：解码路径约束（`decodePath`）、隔离独占约束（`isolatedOnly` / `exclusiveUnit`）、机制阶段策略（`phasePolicies` 区分 `before` / `after` / `replace`）、服务写边策略（`writePolicies` 区分 `intercept` / `isolate-provide`）、服务方法策略（`methods[]` 区分 `read` / `write` / `admin` 与 `ask-on-use`）以及注册表覆盖/保护前缀策略（`overridePolicy` / `protectedNamespaces`）直接由 `ContractDecl` 与 RPM 驱动（对未附带扩展字段的旧式精简夹具 RPM 保留只读默认回退）。
- **LuckPerms 风格策略节点树（Subject × Action × Resource × Condition）**：`compileUnitGrant()` 在 Phase A 放行时将主体身份（`unsigned` / `community-signed` / `personal-trusted` / `official`）与各资源动作规则编译为不可变 `UnitPolicyGrant`，支持通配符匹配、更高精确度优先与同精确度下 `deny > escalate > allow` 收敛。

| 输入对象 / 场景 | 裁决分支 | 关键行为与约束 |
| --- | --- | --- |
| 清单、签名与策略均合法的已信任包 | `allow` | 输出 `Verdict` 与不可变 `UnitPolicyGrant`，进入第 ⑤ 步建域挂载 |
| 未签名包、未知发布者、密钥冲突或声明请求 `trusted` 目标 | `pending` | 携带 `PendingCode[]` 与 `PendingRequest` 挂起；用户在独立信任页确认后，装载器重读 `TrustSnapshot` 并重跑 `evaluateGuard` |
| 签名篡改、文件哈希不符、写边越权或策略冲突 | `reject` | 返回明确 `RejectCode`（如 `GUARD_SIGNATURE_INVALID`、`GUARD_BUDGET_EXCEEDED`），写入 `guard:report` 审计 |
| 任何参照缺失或意外状态 | `reject` | 统一遵循 `fail-closed`，返回 `GUARD_INDETERMINATE`（绝不降级放行） |

### 统一 Cordis AOP 代理拦截与混合按需提权（`src/core/kernel/guard/proxy.ts`）

`KernelGuard` 统一了旧版 `trimContext` 与 `WriteAuthorizer` 逻辑，在方法调用瞬间直接依据 `UnitPolicyGrant` 做同步策略判定（零轮询）：

- **全局与派生上下文双通道拦截**：通过根上下文 `internal/get` 瀑布钩子、全局 `internal/listener` 拦截器与扩展单元上下文包装层（拦截 `get`、`intercept`、`provide`、`emit`、`fiber`、`registry` 与不可配置元属性读取，将预授 `caps:*` 作用域与加壳作用域拆分隔离，并经 `KernelGuard` 私有 `#byContext` / `#byFiber` WeakMap 与 `resolveStateForContext` 映射至派生上下文及子 Fiber），同时约束实现位、机制插槽各阶段（如 `@before` 放行而未声明 `@replace` 抛出 `SlotError`）、服务控制符号描述符、`registry` 运行期直写以及带策略声明的服务方法（含 `callableService` 与构造拦截）。
- **混合模式按需异步提权（Hybrid Option 2）**：同步 API 永不阻塞或使用 `queueMicrotask` 延迟；**只有契约中显式声明 `async: true` 的方法允许设为 `'ask-on-use'`**（非 `async: true` 方法或服务级 `invokePolicy` 设为 `'ask-on-use'` 在 `validateContractDecl()` 阶段即被拒绝）。运行期首次调用时，Guard Proxy 悬停返回的 `Promise`、在同单元同动作节点上去重合并并发请求，经独立信任页 `trust.decide()` 请求用户确认（`request.consent.runtime = true`）；确认期间若单元被 `unload()`，兑现时安全中止且不触发真实执行；获批后将节点合并写入信任存储 `approvedActions` 并在内存升级生效，重装同 `archiveHash` 不再重复弹窗。
- **细粒度审计留痕**：对 `trusted` 的 `hook` / `intercept` / isolate 域内 `provide` 与运行期按需提权生效，统一在 `guard:report` 写入携带 `target` 与规范化 `action` 节点的 `AUDIT_TRUSTED_WRITE_ON` / `AUDIT_TRUSTED_WRITE_OFF` 记录。

### 发布密钥与旧根迁移

工坊默认接受 ML-DSA-65 新签名，也接受显式选择的 SLH-DSA-SHA2-192s 托底签名。旧包可继续通过 Ed25519 验签。持钥人使用 Node 26 的 `tools/root-keys.mjs` 在仓库外保管私钥，扩展发布步骤见 `src/core/author/README.md`。

根轮换前请将最新已发布且验签通过的清单作为本地基线。运行 `node tools/root-keys.mjs prepare-rotation --private <新私钥路径> --days <有效天数> --out <新的暂存目录>`。工具保留发布者与撤销记录、递增序号，并输出新根、旧根和新签名清单。持钥人核对指纹后，将三个公开文件一同放入下一版本的 `keys/` 并重新构建；旧版客户端仍绑定原根。升级后的客户端只用上一个根核对已持久化的历史快照，在线更新必须通过新根验签。若本机快照序号已追平或超过轮换基线，客户端报错，须先核实最新有效清单再交付更高序号版本。

## 标准槽位的实际登记与审计

共享 `ImplSlot.register` 与 `MechanismSlot.hook` 先检查声明、权限及调用实例，再检查占用和读取注册选项。清理句柄先进入真实 Cordis effect，随后插入条目，才记录 `performed`／`runtimeWritten` 并通知变更。因此重名、replace 已占用或插入前异常不会虚增装载后核验的实际动作。

内置授权器在 `authorize(caller, request, phase?)` 的 `check` 阶段只核验，在 `commit` 阶段记录实际插入。每次注册使用同一个冻结请求对象及同一授权器；记录绑定原装载实例，无法借同 ID 的后继实例重新使用。变更通知返回后再检查该实例是否已开始卸载。省略阶段的旧两参入口保留原单阶段行为；自定义授权器须显式处理阶段才能获得同样的记账语义。

trusted hook 的内部审计标识逐请求唯一，公开 `guard:report` 字段保持。ON 通知前登记本次状态，OFF 只摘本次记录；通知中同步卸载、通知抛错和重复清理都不能误摘同动作的另一条 hook。弃用实现位提示也只在实际登记后发出。条目已生效后又被撤销，可以留下真实的 ON／OFF 配对，不把它说成从未发生。

清理按条目身份移除，保证释放审计与移除通知均被尝试；清理的新异常不遮盖原注册失败。这里处理标准槽位及其生命周期，未把旧两参自定义写入、`intercept`／`guardedProvide` 或同 realm JavaScript 的所有副作用纳入通用事务。装载后核验仍检查本实例曾真实发生的动作，不改成当前驻留条目数量。

## 边界限制与卸载清理

- **默认预算上限**：`DEFAULT_BUDGET` 限定单包默认归档体积不超过 1 GiB、文件数不超过 `LISTING_LIMIT`、单文件不超过 256 MiB、解压膨胀比不超过 100；单元可在 `pack.json` 声明更小预算，但不可超出默认上限。
- **双读一致性保护**：数据包与资源包只读打开时，已核验的 `dataReader` 在每次按文件读取时复核 SHA-256。
- **受控方法按装载实例撤销**：显式卸载、装载失败清理或所属 Kernel 作用域开始回收时，先撤销原实例的受控方法调用许可。显式卸载继续执行既有的 `scope`、`Registry` 图层及审计摘除流程。已有方法策略的同步入口与构造调用抛出 `SlotError`；声明异步的方法返回拒绝的 `Promise`。公开方法、装载期批准和本次运行批准都遵循该边界，等待确认后仍检查原实例。同 ID 的新实例不会恢复旧引用，旧清理也不会撤销后继实例。普通依赖暂停时暂拒新调用，恢复后继续使用同一实例的既有批准。

撤销释放该实例的临时批准、等待记录与代理缓存，持久信任记录不变。此前已取得或登记的直接释放闭包继续执行；已经开始的操作沿用原完成或取消语义。清理回调重新调用受控方法仍属于新调用，因此需要预先保留释放句柄或直接 disposer。没有方法策略的旧服务维持原兼容行为。这些检查只维护既有受控入口，不改变同 realm 的信任边界。

## 本次翻译会话的准入与释放

`KernelControl.openOnlineSession` 只供启动层与内置外壳协调。Kernel 以实现位条目引用、已发生的注册记录和活跃单元作用域核对 codec 所有者，不采用 codec 自报的单元名。会话只接受数据包与资源包，经普通目录读取器、`inspect`、Guard 和信任流程；不会提升为内置包或沿用 codec 的批准。

装载票据在取证前登记，首次完整列表按实际文件声明计入累计原始字节，包含 `pack.json`；取证后还须核对文件表与计量快照一致。重复提交同一来源不重复计量，拒收或卸载后仍由会话保留的来源也不归还额度。关闭会话会中止等待中的取证和准入，按逆序卸载仍归该会话所有的具体记录，再通知 Translate 释放来源；后来使用同一 ID 装载的独立记录不受影响。

既有信任协议不提供取消对话框的方法。结束会话会阻止迟到批准触发装载，但已经打开的独立信任页可能仍显示请求；用户之后作出的批准仍可能写入信任存储。这与产物能否重新进入已关闭会话分别处理。相关契约见 `test/contract/translate-online.test.ts`，内存计量与复制隔离见 `test/unit/translate-memory.test.ts`。

## 关键源码与验证入口

- 清单形状校验：`src/core/kernel/manifest.ts`（`parseManifest`、`UnitManifest`、`Writes`、`CONTENT_ROOTS`、`CODEC_SLOT`）
- 签名与归档取证：`src/core/kernel/inspect.ts`（`inspect`、`InspectedUnit`、`InspectResult`）
- 策略节点树与规则管线：`src/core/kernel/guard/policy-tree.ts`（`compileUnitGrant`、`evaluatePermissionTree`、`formatActionNode`）与 `src/core/kernel/guard/rules.ts`（`BUILTIN_GUARD_RULES`、`createGuardPipeline`、`GuardRule`）
- 纯函数裁决入口：`src/core/kernel/guard/judge.ts`（`evaluateGuard`、`judge`、`DEFAULT_BUDGET`、`GuardInput`、`Verdict`）
- Cordis 内核代理拦截层：`src/core/kernel/guard/proxy.ts`（`KernelGuard`、`createGuardedUnitState`、`resolveStateForContext`）
- 装载生命周期编排：`src/core/kernel/loader.ts`（`LoaderConfig`、`LoadOutcome`、`ReportEntry`）
- 自动化验证：`test/contract/slot-write-accounting.test.ts`、`test/contract/deprecated-slot.test.ts`、`test/unit/guard-policy-tree.test.ts`、`test/contract/guard-lifecycle.test.ts`、`test/contract/guard-proxy-runtime.test.ts`、`test/contract/guard.test.ts`、`test/contract/manifest.test.ts`、`test/unit/rpm.test.ts`、`test/unit/layering.test.ts`

## 继续阅读

- 查看双端宿主与信任页如何在物理源上把扩展与信任存储隔开：[分层守卫、双端宿主与独立信任通道](./host-and-trust.md)
- 对照整体目录定位核心代码与单元测试：[全仓代码地图与覆盖范围](../code-map.md)

证据状态：除特别标注外，本页基于当前源码已确认。
