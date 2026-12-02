# Translate（翻译与适配）

依据设计文稿 §10、§18 Translate 与附录 D Q33／Q34／Q48／Q52。契约见 [contract.ts](contract.ts)，契约版本 `translate@1`。
框架自身不识别任何游戏格式：格式名、识别特征与映射全部来自 `translate:rules` 条目与 codec 单元；仓库内只有自造夹具（Q33）。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `translate:detect(input)` | 服务 | `trusted` | `input = { source: 目录来源, label? }` → `[{ rule, format, confidence }]`，置信度 = `detect.paths` 命中数 ÷ 总数，零命中不列出 |
| `translate:run(job)` | 服务 | `trusted` | `job = { input, rule, codec?, budget?, signal? }` → `{ job, packs: [{ id, kind, source }] }`；产物写出后不自动装载 |
| `translate:archive(input, options?)` | 服务 | `trusted` | 把 ZIP 展开为目录来源；返回 `{ source, close(), ended }` |
| `translate:rules` | 服务 + registry | 服务 `trusted`，条目缺省 `public` | 规则条目 `rule-1`：`{ format, entry, detect: { paths }, rule }`，`rule` 只接受 JSON |
| `translate:resolve-rule` | 机制插槽 | `trusted` | 输入 `{ rule, format, files }`，输出交给 codec 的规则 JSON；默认原样 |
| `translate:resolve-pipeline` | 机制插槽 | `trusted` | 输入 `{ format, candidates }`，输出所用 codec 实现名；默认取作业指定者，否则按装载顺序第一个 |
| `translate:on-progress` | 通知 | — | `{ job, stage, done, total }`，`stage` 取 `detect`／`decode`／`copy`／`emit` |
| `translate:on-failed` | 通知 | — | `{ job, reason, code?, message, usage, budget }`；超预算时 `code` 为 `TRANSLATE_BUDGET_EXCEEDED` |
| `translate:codec@1` | 实现位（multi） | `public` | 强制隔离运行：只能由装载器以代理条目登记（Kernel 的 `codec-proxy.ts`） |
| `translate:emitter@1` | 实现位（single） | `trusted` | 默认 `directory`：经 `host:backend@1` 的 `createPack()` 写标准目录树；内置 `memory` 只绑定在线会话，不能全局选中 |

## 作业

1. 识别核验：规则存在、入口在输入内。
2. 选翻译器：只在清单声明支持该格式的候选中选；翻译器须已获准 `caps:raw-bytes`（T3）与 `caps:fs-read`（T2）。
3. 隔离运行：主 realm 代该单元读取本次输入；墙钟、输入、输出预算默认 30 分钟／1 GiB／1 GiB，可调高到 240 分钟／8 GiB／8 GiB。
4. 逐包写出：单包提交，不含跨包事务；写出不授予信任，由用户逐个选择装载后走普通准入。

网页写出需要 `navigator.storage.getDirectory`、`navigator.locks.request` 和文件句柄的 `createWritable`。缺少写入方法时，翻译报告「当前宿主不支持写出产物」，已提交的网页产物仍可列出和读取。

## 当前会话内使用产物

外壳默认仍写出目录，可另选「当前会话内使用」。内存写出不调用宿主文件 API，返回普通 `DirectorySource`：
在封存前按实际原始字节累计计量，含 `pack.json`；存储输入副本，枚举与读取也交付副本。多个包共用本次作业的输出预算，
作业返回或卸载其中一个包都不减少保留量。只有结束整个会话后才释放这些字节。

这是 boot 与内置外壳的控制面，不增加扩展服务：

1. `TranslateConfig.onControl` 取得 `prepareOnline(job)`；准备阶段冻结输入目录、规则、codec 和预算，不启动 Worker。
2. boot 用准备结果的实现名与代理引用调用 `KernelControl.openOnlineSession`。Kernel 核对真实的 codec 登记和活动单元，
   在该单元下建立子作用域；代理自报的单元 ID 不作为所有权依据。
3. boot 先接好 `session.closed → prepared.release()`，再调用一次 `prepared.run(session.signal)`。
   Kernel 和 Translate 不交换装载或释放闭包。产物由用户逐个选择，经 `session.load(pack)` 走普通 inspect、guard 与信任批准，
   不继承 codec 的信任，也不转成内置包。
4. 显式结束、替换输入、整次重试、外壳销毁或 codec 卸载都会关闭会话。关闭先同步中止作业并阻止迟到装载，
   再逆序卸载仍属于它的实际装载记录，最后兑现 `closed`；相同 ID 后来从别处装载的单元不受影响。隐藏看板保留会话。

会话装载的输入应来自本次准备结果写出的封存内存来源。Kernel 仍会比对首次枚举与 inspect 实际读取所得的完整文件表，
拒绝伪报大小或两次枚举不一致的来源；一般 `DirectorySource` 的自报大小本身不是已封存的证明。
同一来源重复装载只计一次，拒绝或单包卸载也不返还会话额度。关闭后的来源拒绝新的枚举和读取。

## 归档解压

ZIP 由仓库内与游戏无关的 Rust crate [acgcore](../../../acgcore/src/lib.rs) 解析，只支持存储与 deflate，ZIP64、分卷与加密条目明确报不支持；
构建插件离线编译到 wasm32（需已安装 `wasm32-unknown-unknown` 目标），该 WASM 只在隔离环境的专用 Worker 中实例化，主页面 CSP 不放行 `wasm-unsafe-eval`。
主页面只按偏移读取归档字节并转交；会话超出墙钟预算或被取消即销毁隔离环境。单条目解压比上限 100 倍。
上限（设计文稿附录 D Q79、Q81）：中央目录 ≤ 64 MiB，超出即拒绝、不先读入；每次读取先按「读入字节（本地文件头与压缩数据）
与解出字节取大者」扣作业输入预算再读，单个条目解压后与压缩后都 ≤ 256 MiB（超限条目照常列出，读到时才拒绝）；
超出任一项即以错误结束会话、销毁隔离环境。读取逐个进行，同一时刻只有一个条目的字节在途；排队等待的读取至多 64 个，
超出即拒绝该次读取、会话照常；打开失败时等隔离环境撤完才报错。

## 现状

- 服务、规则、装载代理、隔离运行、写出与归档解压已实现；契约用例在 Node 与系统 Edge 中通过（隔离运行与解压只在浏览器中跑）。
- 外壳「离线翻译」看板已接入（设计稿 phase1/04、05 ST-32～ST-36）：选择或拖入目录／ZIP → 识别（置信度低于 100% 须再确认）→ 四个工序槽位 → 产物逐个装载；
  超预算显示三项对照与调高表单，写出失败可只重试写出（拒绝值带 `stage`、`retryEmit()`、`discard()`，Q53）。写出途中取消即停，不再写下一个包；写出与重试同时只有一个在进行，重试进行中再点一次即被拒绝。
- Tauri 窗口关闭原生拖放拦截（`dragDropEnabled: false`），拖入的内容按浏览器 File 对象读取，不出现本地路径。
- 在线产物的内存封存、真实 codec 所有权、普通准入、迟到裁决与同 ID 重装回归位于 `test/contract/translate-online.test.ts`；
  小预算累计计量和撤销边界位于 `test/unit/translate-memory.test.ts`。
