# 七步单元装载管线与三态 guard 裁决

**为什么拆成「取证」和「裁决」两半**：如果同一个函数既负责解压文件、又边读边写权限状态，一旦半途出错就很难保证不留脏状态或绕过授权。内核把外部单元（数据包、资源包、插件、Mod 与分发包）的装载拆成先只读取证、再交由无状态纯函数判定、最后按最小裁剪权限挂载的三段边界。

## 装载七步流水线

在 `src/core/kernel/loader.ts` 中，`load` 按固定七步驱动一次扩展单元装载，且仅对 `boot` 与内置外壳开放挂载入口（`kernel:loader` 对外服务只提供只读查询与写边授权）：

```text
包来源（PackReader）
  └─> ① parseManifest (pack.json 形状校验)
        └─> ② 版本与目标兼容检查 (format=1 / ir / targets)
              └─> ③ inspect (逐文件 SHA-256、Ed25519 验签、archiveHash、dataWrites 取证)
                    └─> ④ judge (无状态纯函数裁决)
                          ├─> reject  ──> 记录 guard:report，广播 kernel:on-unit-rejected
                          ├─> pending ──> 挂起并交由独立信任页请用户裁决，重读信任快照后再判
                          └─> allow   ──> ⑤ 建作用域并注入已批 caps:*
                                            └─> ⑥ 挂载裁剪后的 Cordis ctx
                                                  └─> ⑦ 装载后核验（异常即卸载）
```

### 清单形状与内容约束（`manifest.ts` + `inspect.ts`）

- **顶层目录白名单**：`parseManifest` 强制要求 `format: 1`；除 `bundle`（分发包，且禁止嵌套 `bundle`）外，单元包根目录仅允许 `pack.json`、`signature.json` 与 `CONTENT_ROOTS`（`data/`、`assets/`、`code/`）。
- **代码单元持久化强制声明**：`plugin` 与 `mod` 必须在清单中显式声明 `persistence`（`'none' | 'closed' | 'public'`）；缺失时由后续判定以 `GUARD_PERSISTENCE_UNDECLARED` 拒绝，防止插件静默写入无法清理或边界不明的持久数据。
- **翻译编解码强制隔离位**：登记到 `translate:codec@1`（`CODEC_SLOT`）的实现位必须声明非空且去重的 `formats` 数组，且装载器必须将其放入隔离域运行（`isolated: true`）。

### 无状态纯函数裁决（`src/core/kernel/guard/judge.ts`）

`judge(input: GuardInput)` 不持有内部状态，也不直接读取持久化存储；每次判定由装载器注入以下四类完整输入后产出 `Verdict`：

| 输入对象 / 场景 | 裁决分支 | 关键行为与约束 |
| --- | --- | --- |
| 清单、签名与策略均合法的已信任包 | `allow` | 产出已授权的 `grantedCaps` 与提醒 `notices`，进入第 ⑤ 步建域挂载 |
| 未签名包、未知发布者或首次请求敏感能力 | `pending` | 携带 `PendingCode[]` 与 `PendingRequest` 挂起；用户在独立信任页确认后，装载器重读 `TrustSnapshot` 并重跑 `judge` |
| 签名篡改、文件哈希不符、写边越权或策略冲突 | `reject` | 返回明确 `RejectCode`（如 `GUARD_SIGNATURE_INVALID`、`GUARD_BUDGET_EXCEEDED`），写入 `guard:report` 审计 |
| 任何参照缺失或意外状态 | `reject` | 统一遵循 `fail-closed`，返回 `GUARD_INDETERMINATE`（绝不降级放行） |

## 边界限制与卸载清理

- **默认预算上限**：`DEFAULT_BUDGET` 限定单包默认归档体积不超过 1 GiB、文件数不超过 `LISTING_LIMIT`、单文件不超过 256 MiB、解压膨胀比不超过 100；单元可在 `pack.json` 声明更小预算，但不可超出默认上限。
- **双读一致性保护**：数据包与资源包只读打开时，已核验的 `dataReader` 在每次按文件读取时复核 SHA-256；卸载单元时，装载器会逐个从已挂层的 `Registry` 移除其写入条目，保证运行时不残留悬空数据。

## 关键源码与验证入口

- 清单形状校验：`src/core/kernel/manifest.ts`（`parseManifest`、`UnitManifest`、`CONTENT_ROOTS`、`CODEC_SLOT`）
- 签名与归档取证：`src/core/kernel/inspect.ts`（`inspect`、`InspectedUnit`、`InspectResult`）
- 纯函数裁决引擎：`src/core/kernel/guard/judge.ts`（`judge`、`DEFAULT_BUDGET`、`GuardInput`、`Verdict`）
- 装载生命周期编排：`src/core/kernel/loader.ts`（`LoaderConfig`、`LoadOutcome`、`ReportEntry`）
- 自动化验证：`pnpm run test:node -- layering`、`pnpm run test:node -- rpm` 以及 `test/unit/registry-combine.test.ts`、`test/unit/signing-build.test.ts`、`test/unit/rule-pipeline.test.ts`

## 继续阅读

- 查看双端宿主与信任页如何在物理源上把扩展与信任存储隔开：[分层守卫、双端宿主与独立信任通道](./host-and-trust.md)
- 对照整体目录定位核心代码与单元测试：[全仓代码地图与覆盖范围](../code-map.md)

证据状态：除特别标注外，本页基于当前源码已确认。
