# Asset（资源管线）

依据设计文稿 §19 与附录 D Q35／Q45／Q50／Q56／Q57／Q66（doc-v1.55.1）。契约见 [contract.ts](contract.ts)，契约版本 `asset@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `asset:acquire(vpath, { as, variant?, priority?, cache? })` | 服务 | `trusted` | 取句柄 `{ vpath, as, value }`（冻结）；调用方 effect 结束时自动释放。交付形态见下表 |
| `asset:release(handle)` | 服务 | `trusted` | 释放；重复释放无效果；`texture` 的副本随即 `close()` |
| `asset:exists(vpath)` | 服务 | `trusted` | 当前是否有来源提供该路径 |
| `asset:list(prefix)` | 服务 | `trusted` | 前缀下可取到的路径，去重、按字典序；前缀须以 `assets/` 开头 |
| `asset:fingerprint(vpath)` | 服务 | `trusted` | 生效来源文件内容的 sha256 |
| `asset:invalidate(target)` | 服务 | `trusted` | 让一个路径或以 `/` 结尾的前缀下已缓存的内容失效 |
| `asset:resolve-path` | 机制插槽 | `trusted` | ① 段：输入路径查询（含变体与来源栈只读视图），输出候选来源 |
| `asset:resolve-source-order` | 机制插槽 | `trusted` | ① 段：输入候选来源，输出排好序的候选来源 |
| `asset:resolve-decoding` | 机制插槽 | `trusted` | ④ 段：输入路径、形态、变体与来源，输出解码器条目名或 `{ producer }`（S2：与解码器、生成器实现位同一审计强度） |
| `asset:on-invalidate` | 通知 | — | 载荷 `{ vpaths }`：资源包卸载、新包遮住已有路径（含带来某个变体文件）、显式失效 |
| `asset:resolver@1` | 实现位（single） | `public` | 默认条目 `exact`：精确路径匹配，字符串变体的文件排在原文件之前 |
| `asset:fetcher@1` | 实现位（multi） | `public` | 按 scheme 分派；内置 `pack`，经 `kernel:unit-files` 读取并由 Kernel 逐次复核 sha256 |
| `asset:budget-policy@1` | 实现位（single） | `public` | 默认条目 `builtin`：单文件 ≤ 256 MiB、解码后单个资源 ≤ 512 MiB |
| `asset:decoder@1` | 实现位（multi） | `trusted` | 按格式分派；内置 `bytes`／`text`／`json`／`image`／`font`／`audio` |
| `asset:cache-policy@1` | 实现位（single） | `public` | 默认条目 `builtin`：引用归零后按最近最少使用保留，单条超过 512 MiB 不保留，空闲总量 ≤ 512 MiB |
| `asset:variant-producer@1` | 实现位（multi） | `trusted` | 内置 `hca-pcm` 与 `font-subset` |

条目形状（Q57）：

| 实现位 | 形状 |
| --- | --- |
| `asset:resolver@1` | `{ resolve({ vpath, as, variant, layers }) → 候选来源[], list(prefix, layers) → string[] }` |
| `asset:fetcher@1` | `{ fetch(来源) → Promise<Uint8Array> }` |
| `asset:decoder@1` | `{ version, decode(bytes, { vpath, as }) → 值｜Promise<值> }` |
| `asset:budget-policy@1` | `{ check({ vpath, stage: 'file'｜'decoded', size }) → 超限原因｜undefined }` |
| `asset:cache-policy@1` | `{ retain({ key, vpath, size }) → boolean, evict(空闲表) → 要丢弃的键[] }`，空闲表由旧到新 |
| `asset:variant-producer@1` | `{ version, produce({ vpath, as, variant, bytes }, { meta, decode, signal }) → Promise<值> }` |

## 交付形态

| `as` | 默认解码 | 句柄里的值 | 副本 |
| --- | --- | --- | --- |
| `bytes` | `bytes` | `ArrayBuffer` | 每个句柄一份 |
| `text` | `text` | `string` | — |
| `json` | `json` | 深冻结的对象 | 共享（已冻结） |
| `texture` | `image`（浏览器解码） | `ImageBitmap` | 每个句柄一份 `createImageBitmap(主份)`，释放即 `close()`；主份随缓存条目回收 `close()` |
| `stream` | `audio`（`decodeAudioData`）；`.hca` → `hca-pcm` | `{ sampleRate, channels: Float32Array[], loop? }`，`loop` 为采样位置 `{ start, end }`（`end` 不含） | 每个句柄一份 |
| `font` | `font`；带 `{ subset }` → `font-subset` | 已 `load()`、未装入文档的 `FontFace`，`family` 为 `asset-<字体字节 sha256 前 12 位>` | 每个句柄重新解码一份 |

- `decodeAudioData` 会重采样到上下文采样率；内置 `audio` 取 48 kHz，播放时由 Web Audio 再按设备采样率换算。
- 解码体积（预算与缓存用）：纹理 宽 × 高 × 4，PCM 各声道字节之和，字节按长度，其余按文件字节。
- 字体生成器须经 `ctx.decode('font', 字节)` 交付结果，管线据此为每个句柄重新解码。

## 变体

- 字符串变体 `v`：同目录、在扩展名前插 `@v` 的文件（`a.png` → `a@2x.png`），当前来源栈里没有就回退原文件；新装载的包带来该变体文件时，相关路径即失效。
- `{ subset: "<字符>" }`：只用于 `font`；字符去重、按码位排序后取摘要进缓存键。
- 变体名不能为空、不能含 `/`，插入后须仍是合法 VPath。
- 显式字符串与字体子集始终优先；省略 `variant` 时，可由逻辑原路径的 `<VPath>.variants.json` 选择自动变体。这个文件与解码元数据 `.meta.json` 分开，不改变解码器或生成器。

自动规则示例（逻辑路径 `assets/demo/image/scene.png`，旁文件为 `scene.png.variants.json`）：

```json
{
  "format": 1,
  "rules": [
    { "as": "texture", "when": { "language": "zh-CN", "tier": "low" }, "variants": ["zh-CN-low", "zh-CN"] },
    { "as": "texture", "when": { "tier": "low" }, "variants": ["low"] }
  ]
}
```

- 顶层只接受 `format: 1` 和 `rules`；每条只接受必填的 `as`、非空 `variants` 和可选 `when`。`as` 使用已有六种交付形态；`when` 只含 `language` 与 `tier`，两条件同时满足才匹配。语言仅忽略 ASCII 大小写并精确比较，不另做语言回退；性能只取 `unknown`、`low`、`standard`。
- 规则 JSON 最多 64 KiB，最多 64 条规则，每条最多 16 个变体名。按 UTF-8 字节限制，先检查再解析；未知字段、错误类型、非法 UTF-8 或变体路径都明确失败。
- 旁文件按来源栈只选最后挂载的一份，整份覆盖，不跨包合并。按匹配规则顺序展开并去重名称；每个变体路径内部后挂优先，全部变体之后才是原文件。没有旁文件或 `rules: []` 时选原文件。只有缺候选才回落，完整性、规则格式、预算或解码错误不会改读较低优先文件。
- 自动环境通过 Cordis 读取 `i18n:runtime.language()`，语言运行时未就绪时取宿主语言，均不可得时取 `und`；性能来自 `perf:tier.current()`，不可得时取 `unknown`。语言软订阅不形成 Asset 与 Text 的硬依赖环。已有句柄保持原值，收到失效通知后按原约定重新取用；不增加性能轮询或全场景刷新。
- `exists`、`list`、`fingerprint` 保持原始查询用途，`list` 仍列实际文件；它们不读取自动规则，只有 `acquire` 使用完整消费选项。

## 包内逻辑地址重定向

依据 §18 Platform 的六点契约（doc-v1.41.0）：

- ① 段先经 `asset:resolve-path`、`asset:resolve-source-order` 得出候选来源，再对每个 `pack` 候选经 `platform:host.resolveAssetUrl` 重定向；Platform 排在 Asset 之后装载，故调用时再经 Cordis 取服务。
- 目标可以是本次解析快照中任一已装载资源包的文件；包不在快照、版本不符、路径不合法或文件不存在即以 `redirect-invalid` 报错。
- 取用、存在查询与指纹用同一重定向；枚举仍列实际包内路径。缓存键使用实际目标，来源包或目标包卸载都令相关逻辑路径失效。
- 收到 `platform:on-asset-url-change` 即清空缓存并对已缓存路径发 `asset:on-invalidate`；读取期间发生相关失效，本次结果以 `invalidated` 拒绝交付。

## 来源栈与缓存键

- 只有资源包进入来源栈（§19.10）；随 `kernel:on-unit-loaded`／`kernel:on-unit-unloaded` 压入与移除，后挂者优先。
- 内置资源包在根插件之后最先装载，位于最底（A2）。
- 来源栈只在 ① 段构造（A3）；自动规则读取和摘要也在本段准备，等待期间来源代次或环境变化就重新计划。同一来源、同一代次的在途规则读取与格式／摘要准备会合并；完成或代次变化即移除准备索引，最终选择快照随既有资源缓存保存，不长期另建元数据缓存。② 段之后只用本次选择快照，相关变化使旧异步结果以 `invalidated` 失败，不能回看来源栈。
- 自动缓存身份另含规则来源与字节摘要、规范化语言、性能档位、候选顺序及最终选择的 JCS + SHA-256 摘要。显式变体和无规则取用保留原键。失效依赖包含缺失的规则旁文件和全部候选路径，后来新增规则或更高优先级候选也会驱逐旧回落缓存；实际来源、原来源与规则包卸载均触发相关逻辑路径失效。
- 缓存键 = 来源包稳定 ID + 版本 + 实际路径 + VPath + 变体 + 形态 + 解码器（或生成器）条目名与版本（§19.6）；产出条目的解码器或生成器、或生成器经 `decode` 用过的解码器被替换，缓存条目即视为过期。

## 现状

- 已实现：六种交付形态、字符串变体与 `{ subset }`、预算与缓存的 `builtin` 条目、变体生成器接入点（经 `asset:resolve-decoding`，`meta()` 读同包 `<源文件路径>.meta.json`）。契约用例在 Node 与系统 Edge 中通过；`texture`／`font`／`stream` 的浏览器解码用例只在网页端跑。
- 整体替换核验：`test/contract/asset-replacement.test.ts` 枚举内置资源包的全部实际资产路径，逐路径检查替换内容、指纹、枚举与卸载回落；Node、系统 Edge、Windows WebView2 157 与 MuMu Android 15／WebView 110 均通过。该用例只用 `bytes` 与指纹，不把平台解码差异混入来源栈判定。
- `hca-pcm`（Q56／Q57／Q66）：在隔离环境的常驻会话（沙箱 iframe + Worker，`isolated.ts`／`media-worker.js`）里用 acgcore 整段解码 HCA v1.3–v3.0（`ciph` 0／1／56），去掉编码器前置静音与末尾填充，循环点按「块号 × 1024 − 前置静音 ＋ r01／(1024 − r02)」换算为样本位置；类型 56 的密钥取自同包 `<源文件路径>.meta.json` 的 `hcaKey`（16 位十六进制），缺失即明确报错。会话空闲 60 秒即销毁，下次取用再起；没有隔离环境的宿主报 `unavailable`。一个会话同时在 Worker 里的请求至多 16 个、在主页面排队的至多 64 个，再多即拒绝；取消的请求通知 Worker 丢弃，未开始的不再做、已完成的不再回传（设计文稿附录 D Q82）。
  解码分两步（复核审计报告 P1-03）：先只交文件头读出声道数与样本数，按 `asset:budget-policy@1` 判定解码后大小，超出即报 `budget`、不解码；解码时把批准的字节数交给 acgcore，在分配之前再核对一次。头部的块数、样本数与循环点一律按溢出检查运算，样本数超出 u32、循环末尾填充超过一块即拒绝；裁剪前后静音原地进行，各声道直接从 WASM 内存切出。
  验证：acgcore 单元测试（DCT-IV 与定义式一致、CRC、密码表为置换、合成静音文件的裁剪与循环点）；网页端契约用例经隔离会话解码合成文件；另在本机用一份真实的类型 56 加密 BGM（不入库）与 ffmpeg 9.0.2 的 HCA 解码器逐样本比对，749 万个样本最大误差 1.5×10⁻⁷。
- `font-subset`（Q57）：在同一个常驻会话里用 acgcore 生成子集字体，再交 `font` 解码器做成 `FontFace`。只接受 sfnt 封装的 TrueType（`glyf`）与 OpenType（`CFF `）单字体，WOFF／WOFF2／TTC／`CFF2` 报不支持；保留原字形编号，用不到的字形清空（复合字形的部件一并保留），重建 `cmap` 只含保留的字符，分别搬运 `CFF ` 私有 DICT 与 LocalSubrs（消除多 FD 紧邻排布时的重复搬运），按保留字形对全局与局部子程序做保守可达性裁剪（未用 FD 整池剔除、已用池中未达条目替换为 1 字节 `return`，遇动态运算保守保留全池），去掉失效的 `DSIG`。
  验证：acgcore 单元测试（非 CID 的 CFF、多 FD 紧邻 CID 子程序裁剪、动态算术保守回落、合成的带复合字形的 TrueType、cmap 往返及 16.5 MB CJK CID 字体 22 字真实子集 1,095,908 字节核验）；网页端契约用例中仓库自带的两款字体（含 CID 字体）的子集经浏览器校验载入，收录的字符与原字体同宽、没收录的交回退字体；另在本机用一款系统 TrueType 字体（不入库）核对，复合字形与原字体逐像素一致。
  已知：CJK 的 CID 字体在保留原 `gid`、空壳 `CharStrings`、`GSUB`/`hmtx`/`vmtx` 等其余表的约束下，22 字子集实测约 1.10 MB（1,095,908 字节；较未裁剪前 7.9 MB 与原字体 16.5 MB 大幅缩减）。
- `priority`／`cache` 接收但暂不生效（Q57）。
