# Asset（资源管线）

依据设计文稿 §19 与附录 D Q35／Q45／Q50。契约见 [contract.ts](contract.ts)，契约版本 `asset@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `asset:acquire(vpath, { as, variant?, priority?, cache? })` | 服务 | `trusted` | 取句柄 `{ vpath, as, value }`（冻结）；`bytes` 每个句柄一份独立副本，`json` 深冻结；调用方 effect 结束时自动释放 |
| `asset:release(handle)` | 服务 | `trusted` | 释放；重复释放无效果 |
| `asset:exists(vpath)` | 服务 | `trusted` | 当前是否有来源提供该路径 |
| `asset:list(prefix)` | 服务 | `trusted` | 前缀下可取到的路径，去重、按字典序；前缀须以 `assets/` 开头 |
| `asset:fingerprint(vpath)` | 服务 | `trusted` | 生效来源文件内容的 sha256 |
| `asset:invalidate(target)` | 服务 | `trusted` | 让一个路径或以 `/` 结尾的前缀下已缓存的内容失效 |
| `asset:resolve-path` | 机制插槽 | `trusted` | ① 段：输入路径查询（含来源栈只读视图），输出候选来源 |
| `asset:resolve-source-order` | 机制插槽 | `trusted` | ① 段：输入候选来源，输出排好序的候选来源 |
| `asset:resolve-decoding` | 机制插槽 | `trusted` | ④ 段：输入路径、形态与来源，输出解码器条目名（S2：与解码器实现位同一审计强度） |
| `asset:on-invalidate` | 通知 | — | 载荷 `{ vpaths }`：资源包卸载、新包遮住已有路径、显式失效 |
| `asset:resolver@1` | 实现位（single） | `public` | 默认条目 `exact`（精确路径匹配） |
| `asset:fetcher@1` | 实现位（multi） | `public` | 按 scheme 分派；内置 `pack`，经 `kernel:unit-files` 读取并由 Kernel 逐次复核 sha256 |
| `asset:budget-policy@1` | 实现位（single） | `public` | Phase 1 空缺 |
| `asset:decoder@1` | 实现位（multi） | `trusted` | 按格式分派；内置 `bytes`／`text`／`json` |
| `asset:cache-policy@1` | 实现位（single） | `public` | Phase 1 空缺：引用计数归零即回收 |
| `asset:variant-producer@1` | 实现位（multi） | `trusted` | Phase 1 空缺 |

## 包内逻辑地址重定向

依据 §18 Platform 的六点契约（doc-v1.41.0）：

- ① 段先经 `asset:resolve-path`、`asset:resolve-source-order` 得出候选来源，再对每个 `pack` 候选经 `platform:host.resolveAssetUrl` 重定向；Platform 排在 Asset 之后装载，故调用时再经 Cordis 取服务。
- 目标可以是本次解析快照中任一已装载资源包的文件；包不在快照、版本不符、路径不合法或文件不存在即以 `redirect-invalid` 报错。
- 取用、存在查询与指纹用同一重定向；枚举仍列实际包内路径。缓存键使用实际目标，来源包或目标包卸载都令相关逻辑路径失效。
- 收到 `platform:on-asset-url-change` 即清空缓存并对已缓存路径发 `asset:on-invalidate`；读取期间发生相关失效，本次结果以 `invalidated` 拒绝交付。

## 来源栈

- 只有资源包进入来源栈（§19.10）；随 `kernel:on-unit-loaded`／`kernel:on-unit-unloaded` 压入与移除，后挂者优先。
- 内置资源包在根插件之后最先装载，位于最底（A2）。
- 来源栈只在 ① 段构造（A3）；② 段之后只用 ① 段交出的候选来源序列。
- 缓存键 = 来源包稳定 ID + 版本 + 路径 + 解码器条目名与版本（§19.6）。

## 现状

- Phase 1 最小版（Q35）已实现：`bytes`／`text`／`json`、精确路径匹配、`pack` 获取器；契约用例在 Node 与系统 Edge 中通过。
- 传 `variant` 即报错（尚无变体候选）；`priority`／`cache` 接收但暂不生效。
- `texture`／`stream`／`font` 形态、变体、预算与常驻缓存属后续阶段。
