# Author（创作与后台）

依据设计文稿 §18 Author、§32.1–§32.3 与附录 D Q38／Q49／Q54。契约见 [contract.ts](contract.ts)，契约版本 `author@1`。
本插件只进 editor 构建目标的 RPM（`pnpm run build:editor` → `dist-editor/`）；游戏运行时产物 `dist/` 不含它及其任何服务、插槽或协议元数据。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `editor:doc` | 服务 | `closed` | 扩展可调用标记为 `public` 的查询方法。内置编辑器通过 `AuthorControl` 编辑草稿和正式输出。 |
| `ops:console` | 服务 | `closed`（调用 `closed`；只读/校验方法 `public`；远端查询与发布 `closed`） | 开放 REST/JSON v1 运营协议、6 类 Online-v1 配置生成/强校验/导出与受控远端发布；管理操作仅内置工作台经 `AuthorControl.ops` 访问。 |
| `telemetry:sink` | 服务 | `closed`（调用 `closed`；状态与审阅日志 `public`；事件上报 `trusted`；开关/清空/导出/选实现 `closed`） | 仅编辑器开启、默认关闭（`enabled: false`）、每次变更写审阅日志、严格零 PII 白名单与 7 天 TTL 自动清理的匿名埋点接口。 |
| `editor:resolve-node` | 机制插槽 | `trusted` | Mod 可调整积木标题与已有参数的提示文字。 |
| `editor:on-doc-change` | 通知 | — | `{ graphId }`：每次修改成功后发出 |
| `editor:view@1` | 实现位（single） | `public`、`onUnload: vacant`、`selectPolicy: never` | 编辑器扩展视图插槽，卸载后空缺。 |
| `telemetry:sink-impl@1` | 实现位（single） | `public`、`onUnload: vacant`、`selectPolicy: never` | 第三方匿名埋点接收实现 `{ label?, emit(event), flush?() }`，遵循「注册＋用户显式选择」，仅接收冻结脱敏事件。 |

## 机制插槽 vs 实现位对照表（§32.1）

| 类别 | 名称 | 保护档位 | 形态 / 约束 | 职责与扩展边界 |
| --- | --- | --- | --- | --- |
| 对外服务 | `editor:doc` | 写边 `closed`；读方法 `public`、编辑与导出方法 `closed` | 读：`snapshot` / `validate` / `saveDraft` / `inspectBlockPalette` / `checkIrCompatibility` / `projectSnapshot` / `listGraphs` / `listChapters`；写：`load` / `setEntry` / `putNode` / `removeNode` / `addEdge` / `removeEdge` / `exportFormal` / `exportDatapack` | 扩展可只读查询草稿、项目结构与模板；草稿变更与数据包导出仅内置编辑器经 `AuthorControl` 执行。 |
| 对外服务 | `ops:console` | 写边 `closed`；读方法 `public`、管理方法 `closed` | 读：`protocol` / `status` / `validatePayload` / `exportPayload` / `defaultPayload`；管理：`fetchStatus` / `fetchAudit` / `publishHotfix` / `publishSchedule` / `publishAnnouncements` / `publishMail` / `publishGachaPools` / `publishPaymentProducts` | 所有违例（含 `HOTFIX_FORBIDDEN_TARGET` 与敏感凭据字段）在本机触网与导出前阻断；远端请求仅经受控 `OpsTransport` 发出，凭据零入主页面 JS。 |
| 对外服务 | `telemetry:sink` | 写边 `closed`；`status` / `auditLog` `public`；`record` `trusted`；`setEnabled` / `clear` / `exportSanitized` / `selectSink` `closed` | 默认 `enabled: false`；`adv.author.telemetry` IndexedDB 保留 7 天自动清理 | 扩展无法静默开启埋点；获准扩展仅可调用 `record` 提交原始指标，经严格白名单剥离正文、路径、节点 ID 与凭据后再落盘与转发。 |
| 机制插槽 | `editor:resolve-node` | `trusted` | `before` / `after` / `replace`（唯一替换） | 仅允许受信编辑器 Mod 改写积木展示标题与已有参数提示文字，输入冻结且不回写草稿。 |
| 通知型 | `editor:on-doc-change` | 只读订阅 | `{ graphId }` | 剧图草稿修改成功后广播通知。 |
| 实现位 | `editor:view@1` | `public` | `single`、`onUnload: vacant`、`selectPolicy: never` | 预留扩展编辑器视图实现位，扩展不得代用户自动选择。 |
| 实现位 | `telemetry:sink-impl@1` | `public` | `single`、`onUnload: vacant`、`selectPolicy: never` | 用户在工作台显式选用后接收已脱敏冻结事件；异步或同步抛错严格隔离；卸载即空缺，原选择随持久化保存并在重载后恢复。 |

## editor:doc

- `load(草稿)` 接受未完成的 JSON 对象。缺少 `ir` 可以继续编辑，显式声明版本时先检查兼容性。格式不受支持或主版本过高会抛出 `GUARD_IR_UNSUPPORTED`，保留当前草稿，也不发出变更通知。
- 扩展可以用 `snapshot()` 取副本，用 `checkIrCompatibility(ir)` 检查剧本版本（如 `1.1`）或包清单版本范围（如 `^1`），用 `projectSnapshot()`、`listGraphs()` 与 `listChapters()` 只读查看当前多图多章节项目结构，并调用 `validate()` 与 `saveDraft()`。`inspectBlockPalette()` 返回内置积木与当前已登记扩展指令的独立模板副本。
- 编辑操作 `setEntry`、`putNode`、`removeNode`、`addEdge`、`removeEdge` 都不校验，草稿可以暂时不完整（删除仍被引用的节点也允许）；只拒绝非 JSON 数据等形状错误。
- `validate()`：由调用方显式发起，按 IR v1 返回 `{ ok }` 或 `{ ok: false, code, detail }`；编辑操作本身不触发。
- `saveDraft()` 原样输出草稿文本；`exportFormal()` 先校验，不通过即报错，通过才输出规范化文本。二者是不同的行为。

## 导出剧情数据包

在「导出剧情数据包」填写包 ID、版本、名称、发布者、章节 ID 和标题，选择章节入口图。章节从该图的入口节点开始；在积木区域选中节点并点击「设为剧图入口」可以更改起点。剧图中用 `core:set` 写入的旗标需要填写其命名空间。

内置工作台调用 `exportDatapack(options, format)`。ZIP 和目录包含相同的 `pack.json`、章节和剧图。导出校验当前图的版本、入口和分支；跨到包外的图会报出连线位置。引用的音画资源和扩展命令仍由相应的已装载包提供。

网页导出 ZIP 后点击文件名下载。网页目录存放在本站的浏览器私有存储，可在同源游戏的「离线导入」中选择；缺少目录写入能力时可以使用 ZIP。原生端将两种产物存入应用数据目录的 `packs/`，在已保存的包中按原有信任流程装载。每次写出生成独立产物，失败后可继续编辑、重试或读取旧包。

## 扩展命令与积木说明

每次预览或试玩，编辑器在新的 Cordis 上下文中按当前信任记录复核扩展，读取并校验入口字节，再执行模块的 `apply`。首批支持命令集和节点钩子。包须声明 `persistence: "none"`；另外请求宿主能力、其他插槽或服务写入的包会在编辑器显示原因。依赖在临时环境缺失、信任需要重新确认或装载失败时，本次临时登记会撤销。包仍使用框架对受信代码的执行模型。

节点钩子的输入含 `graph`、`node`、从零开始的 `index`、`op`、`args`、当前 `title` 和 `parameterHints`。每层收到冻结的快照，同步返回对象即可。下面的回调可登记在 `editor:resolve-node` 的 `after` 阶段。

```js
view => view.op === 'sample:route'
  ? { title: '按路线转场', parameterHints: { edge: '填写当前节点的连线名称' } }
  : view
```

`before` 按装载顺序依次处理输入，`replace` 只允许一个，`after` 再依次处理结果。框架只合并标题和已有参数的提示。钩子抛错或文字格式有误时，积木使用默认说明，播放提示会标明节点和指令位置。退出或停用扩展会释放临时作用域。

## 媒体资源工作区（图片与音频）

在当前编辑会话选择多张 PNG 图片和多段标准音频（WAV／OGG／MP3／M4A／FLAC／WebM），查看尺寸或时长与采样率、移除或编辑包内路径（禁止 `assets/sui/`、语言表路径与不区分大小写的重名，重命名不可更改扩展名）。选定图片后点「设为当前节点开场背景」或填写角色 ID 与站位点「添加立绘」；选定音频后点「设为节点背景音乐」「添加音效」，或选定台词后点「设为台词语音」。

节点预览与完整试玩通过临时的 Asset 来源读取工作区全部图片与音频，其他路径沿用编辑器已装载资源。导出时填写资源包的 ID、名称、版本和发布者，按 `resourcepack` 清单与逐文件 SHA-256 输出 ZIP 或宿主目录，剧情包记录对应虚拟路径。下次编辑时可点「选择资源包 ZIP」「选择资源包目录」或「浏览已保存的包」预览并读回已有媒体资源包继续增改并换格式导出；工作区已有资源时须点「替换当前资源」才会整体替换，取消、损坏包、非媒体包或读取中断均保留原工作区、源包与剧情草稿。

## 多语言文本工作区

给每句台词或选项起一个文本键，例如 `demo:greeting`。在「译文语言」填写 `zh` 或 `en` 等标签，逐条保存。选择「已保存的译文」可读回、修改或移除该条。选定当前节点的目标后点「将文本键用于此处」，即可在积木和剧本代码中看到同一处引用。

切换「播放语言」会在节点预览与完整试玩中重绘当前文字。完整试玩使用开始时的语言表，修改译文后重新开始试玩即可看到新版。译文保存在当前编辑会话，关闭前可导出独立的 ZIP 或目录资源包。清单为每个 `assets/<命名空间>/lang/<语言标签>.json` 登记摘要。游戏装载剧情数据包和语言资源包后，按玩家的语言逐级查表。例如 `en-GB` 缺少某个键会再查 `en`。都缺少时显示该键并继续播放。

下次编辑时，点「选择语言包 ZIP」「选择语言包目录」或「浏览已保存的包」，打开此工作区导出的语言包。预览会列出包名、版本、语言和文本键数。同一文本键有多个译文时只计一次。点「读入语言包」后即可选择一条译文继续编辑。工作区已有译文时，点「替换当前译文」才会替换整组译文。取消或读取失败会保留当前编辑内容。包 ID、名称、版本和发布者会随译文一起读回；可修改后另行导出，剧情图和源包保持原值。

## 「我的积木」扩展工坊

从「我的积木」抽屉打开工坊，填写包信息、命名空间与命令名。用动作组合台词、旗标、连线跳转或剧情结束，文字和连线可以取自剧情参数。沿连线跳转或结束应放在动作列表的末尾。可切到「编辑命令源码」修改模板声明与动作语句。合法输入会更新积木，未完成的源码会指出错误并暂停生成。点「读回积木源码」可恢复上次同步成功的内容。

勾选「生成配套节点提示」可以填写积木标题和各参数的提示。点「生成待签单元」，命令插件用于编辑器和玩家游戏，ID 以 `.hints` 结尾的配套 Mod 只在编辑器安装。每个单元分别提供一个 ESM 入口和一份待签清单。

工坊导出的清单可在持钥人的机器上签署。用 `node tools/root-keys.mjs publisher-keygen --private <仓库外路径>` 生成日常 ML-DSA-65 密钥，命令只显示公钥。要生成离线托底密钥，显式加 `--alg slh-dsa-sha2-192s`。设置 `ADV_ROOT_KEY_PASSPHRASE` 可加密保存私钥。运行 `node tools/root-keys.mjs sign-pack --private <私钥路径> --manifest pack.json --out signature.json`，再将生成的签名文件导入工坊。工具按私钥确定算法，并对清单的规范化 UTF-8 字节签名。改动清单后需重新签名。已有 Ed25519 签名包仍可读取，调试渠道可显式生成未签名测试包。

## 运营后台（`ops:console`）

`ops:console` 提供仅随 `dist-editor/` 分发的运营配置工作台，定义于 [../../shared/ops-protocol.ts](../../shared/ops-protocol.ts) 与 [ops.ts](ops.ts)：

1. **离线 Online-v1 配置生成、强校验与导出**：支持热更新清单（`hotfix-manifest` → `/v1/hotfix/manifest`）、活动日程（`liveops-schedule` → `/v1/liveops/schedule`）、运营公告（`liveops-announcements` → `/v1/liveops/announcements`）、运营邮件（`liveops-mail` → `/v1/liveops/mail`）、扭蛋卡池（`gacha-pools` → `/v1/gacha/pools`）与商城商品目录（`payment-products` → `/v1/payment/products`）六类标准配置；导出文本前强制执行对应 Online-v1 规则校验与 `HOTFIX_FORBIDDEN_TARGET` 保护，并拒绝混入密码、令牌、秘钥等敏感字段。
2. **受控远端发布与凭据隔离**：远端通信须经启动层或受控测试环境注入的 `OpsTransport`（仅接收 `https://` 或调试模式下本机回环 `http://` 基础地址）；所有 `/v1/ops/*` 请求强制附 `X-Api-Version: 1`，写请求额外自动生成 `Idempotency-Key` 且禁自动重试，`GET` 请求在 429／5xx／超时下按 `Retry-After` 或指数退避重试；主页面与编辑器工作区不收集、不存储、不发送账号或运营凭据。

### 集中错误码表（`OPS_ERROR_REGISTRY`）

| 错误码 | 默认 HTTP 状态 | 可否自动重试 | 说明 |
| --- | --- | --- | --- |
| `OPS_PAYLOAD_INVALID` | 422 | 否 | 运营配置字段、概率权重、时间窗或敏感键检查未通过 |
| `OPS_TRANSPORT_UNCONFIGURED` | 0 | 否 | 未配置受控 `OpsTransport` 适配器（离线导出照常可用） |
| `OPS_TRANSPORT_FORBIDDEN` | 403 | 否 | 传输适配器配置非法、协议受限或远端拒绝权限 |
| `OPS_UNAUTHORIZED` | 401 | 否 | 运营后端返回未认证或授权失效 |
| `OPS_RATE_LIMIT_EXCEEDED` | 429 | 仅 `GET` | 触发后端限流，按 `Retry-After` 退避 |
| `OPS_PROTOCOL_VERSION_UNSUPPORTED` | 426 | 否 | 响应头 `X-Api-Version` 主版本不等于 `1` |
| `OPS_ENDPOINT_INVALID` | 0 | 否 | 端点地址非安全协议、跨源或含内嵌凭据 |
| `OPS_SERVER_ERROR` | 500 | 仅 `GET` | 后端暂不可用或网络异常 |
| `OPS_TIMEOUT` | 504 | 仅 `GET` | 请求超时 |
| `HOTFIX_FORBIDDEN_TARGET` | 403 | 否 | 热更新目标触及大插件、RPM、内置包或保留路径（绝不触网） |
| `HOTFIX_MANIFEST_INVALID` | 422 | 否 | 热更新清单结构、摘要或格式字段非法 |

### `/v1/ops/*` 开放 REST/JSON v1 端点规范（§32.3）

#### `ops.status`

- 端点 ID：`ops.status`
- 路径与方法：`GET /v1/ops/status`
- 所属大插件：Author / `ops:console`
- 用途：查询受控运营后端的只读健康状态与最近发布版本概要
- 请求参数：无请求体；请求头必带 `X-Api-Version: 1`、`Accept: application/json`
- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `healthy` | `boolean` | 服务可用状态 |
  | `protocolVersion` | `number` | 当前兼容协议主版本（`1`） |
  | `releaseId` | `string?` | 当前线上热更新版本标识 |
  | `updatedAt` | `number?` | 最近变更时间戳（UTC 毫秒） |

- 错误码：`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_RATE_LIMIT_EXCEEDED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/ops/status HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const remote = await authorControl.ops.fetchStatus()
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n，遇 `429` 遵循 `Retry-After`

#### `ops.audit.list`

- 端点 ID：`ops.audit.list`
- 路径与方法：`GET /v1/ops/audit`
- 所属大插件：Author / `ops:console`
- 用途：分页读取运营后端已脱敏的变更审阅日志
- 请求参数：

  | 字段 | 类型 | 必填 | 默认 | 说明 |
  | --- | --- | --- | --- | --- |
  | `cursor` | `string` | 否 | — | 分页游标（URL 查询参数） |
  | `limit` | `number` | 否 | — | 单页条数上限（URL 查询参数） |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `items` | `Array<object>` | 审阅日志条目列表（不含凭据） |
  | `nextCursor` | `string?` | 下一页游标，空表示末尾 |

- 错误码：`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_RATE_LIMIT_EXCEEDED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  GET /v1/ops/audit?limit=20 HTTP/1.1
  Host: api.example.invalid
  Accept: application/json
  X-Api-Version: 1
  ```

  TypeScript：
  ```ts
  const page = await authorControl.ops.fetchAudit({ limit: 20 })
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：幂等，可自动重试最多 2 次；指数退避 300ms × 2^n，遇 `429` 遵循 `Retry-After`

#### `ops.hotfix.publish`

- 端点 ID：`ops.hotfix.publish`
- 路径与方法：`POST /v1/ops/hotfix/manifest`
- 所属大插件：Author / `ops:console`
- 用途：发布经 `HOTFIX_FORBIDDEN_TARGET` 与结构强校验后的 Online-v1 热更新清单
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `HotfixManifest`：

  | 字段 | 类型 | 必填 | 说明 |
  | --- | --- | --- | --- |
  | `format` | `1` | 是 | 清单格式版本，固定 `1` |
  | `releaseId` | `string` | 是 | 发布批次标识（`1..128`） |
  | `publishedAt` | `number` | 是 | 发布时间戳（UTC 毫秒） |
  | `packages` | `Array<HotfixPackageEntry>` | 是 | 仅允许 `datapack` / `resourcepack` / `plugin` / `mod` / `bundle`；严禁大插件／RPM |

- 响应结构：

  | 字段 | 类型 | 说明 |
  | --- | --- | --- |
  | `receiptId` | `string?` | 服务端发布回执 ID |
  | `revision` | `string?` | 发布版本号 |

- 错误码：`HOTFIX_FORBIDDEN_TARGET`、`HOTFIX_MANIFEST_INVALID`、`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/hotfix/manifest HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000001

  {"format":1,"releaseId":"rel-2026-12-01","publishedAt":1796131200000,"packages":[{"id":"demo.story.patch","version":"1.0.1","name":"示例剧情增补包","kind":"datapack","format":"zip","url":"https://cdn.example.invalid/hotfix/demo.story.patch-1.0.1.zip","sha256":"sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","required":false}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishHotfix(authorControl.ops.defaultPayload('hotfix-manifest'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：通过 `Idempotency-Key` 保证服务端幂等；客户端**禁止自动重试**

#### `ops.liveops.schedule.publish`

- 端点 ID：`ops.liveops.schedule.publish`
- 路径与方法：`POST /v1/ops/liveops/schedule`
- 所属大插件：Author / `ops:console`
- 用途：发布符合 `GET /v1/liveops/schedule` 契约的活动日程配置
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `{ events: Array<{ id, title, startAt, endAt, kind?, summary?, bannerUrl?, unitId?, tags? }> }`（`endAt > startAt`）
- 响应结构：`{ receiptId?: string, revision?: string }`
- 错误码：`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/liveops/schedule HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000002

  {"events":[{"id":"event.winter.prologue","title":"示例季节活动","startAt":1796131200000,"endAt":1797340800000}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishSchedule(authorControl.ops.defaultPayload('liveops-schedule'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`；客户端**禁止自动重试**

#### `ops.liveops.announcements.publish`

- 端点 ID：`ops.liveops.announcements.publish`
- 路径与方法：`POST /v1/ops/liveops/announcements`
- 所属大插件：Author / `ops:console`
- 用途：发布符合 `GET /v1/liveops/announcements` 契约的运营公告配置
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `{ announcements: Array<{ id, title, body, publishedAt, pinned?, category?, url? }> }`
- 响应结构：`{ receiptId?: string, revision?: string }`
- 错误码：`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/liveops/announcements HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000003

  {"announcements":[{"id":"notice.maintenance.01","title":"示例维护公告","body":"示例正文","publishedAt":1796131200000,"pinned":true}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishAnnouncements(authorControl.ops.defaultPayload('liveops-announcements'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`；客户端**禁止自动重试**

#### `ops.liveops.mail.publish`

- 端点 ID：`ops.liveops.mail.publish`
- 路径与方法：`POST /v1/ops/liveops/mail`
- 所属大插件：Author / `ops:console`
- 用途：发布玩家邮件发放模板与附件定义（`amount > 0`、`expiresAt > sentAt`）
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `{ mails: Array<{ mailId, title, body, sender?, sentAt, expiresAt?, attachments }> }`
- 响应结构：`{ receiptId?: string, revision?: string }`
- 错误码：`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/liveops/mail HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000004

  {"mails":[{"mailId":"mail.welcome.01","title":"示例开服纪念礼","body":"感谢参与测试","sentAt":1796131200000,"attachments":[{"itemId":"item.gem.free","kind":"currency","amount":300}]}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishMail(authorControl.ops.defaultPayload('liveops-mail'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`；客户端**禁止自动重试**

#### `ops.gacha.pools.publish`

- 端点 ID：`ops.gacha.pools.publish`
- 路径与方法：`POST /v1/ops/gacha/pools`
- 所属大插件：Author / `ops:console`
- 用途：发布符合 `GET /v1/gacha/pools` 契约的卡池概率与保底/天井配置（强制概率总和等于 `1`、`maxPity >= 1`）
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `{ pools: Array<Omit<GachaPoolEntry, 'active'>> }`
- 响应结构：`{ receiptId?: string, revision?: string }`
- 错误码：`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/gacha/pools HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000005

  {"pools":[{"poolId":"pool.featured.01","title":"示例限定招募卡池","kind":"limited","startAt":1796131200000,"endAt":1797340800000,"currencyId":"gem","singleCost":25,"tenCost":250,"pityCount":0,"maxPity":100,"sparkPt":0,"rates":[{"rarity":"SSR","rate":0.03},{"rarity":"SR","rate":0.17},{"rarity":"R","rate":0.8}],"exchangeItems":[]}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishGachaPools(authorControl.ops.defaultPayload('gacha-pools'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`；客户端**禁止自动重试**

#### `ops.payment.products.publish`

- 端点 ID：`ops.payment.products.publish`
- 路径与方法：`POST /v1/ops/payment/products`
- 所属大插件：Author / `ops:console`
- 用途：发布符合 `GET /v1/payment/products` 契约的商城商品目录（严禁出现任何支付私钥或回调秘钥字段）
- 请求参数：请求头必带 `X-Api-Version: 1`、`Idempotency-Key`；请求体为 `{ products: Array<PaymentProduct> }`
- 响应结构：`{ receiptId?: string, revision?: string }`
- 错误码：`OPS_PAYLOAD_INVALID`、`OPS_TRANSPORT_UNCONFIGURED`、`OPS_UNAUTHORIZED`、`OPS_PROTOCOL_VERSION_UNSUPPORTED`、`OPS_TIMEOUT`、`OPS_SERVER_ERROR`
- 完整调用示例：

  HTTP：
  ```http
  POST /v1/ops/payment/products HTTP/1.1
  Host: api.example.invalid
  Content-Type: application/json
  Accept: application/json
  X-Api-Version: 1
  Idempotency-Key: ops-00000000000000000000000000000006

  {"products":[{"productId":"sku.starter.bundle","title":"示例入门礼包","priceMinor":600,"currency":"CNY","displayPrice":"6.00 CNY","grantItemId":"gem_paid","grantAmount":60}]}
  ```

  TypeScript：
  ```ts
  const receipt = await authorControl.ops.publishPaymentProducts(authorControl.ops.defaultPayload('payment-products'))
  ```

- 版本与兼容：v1 引入；兼容范围 `^1`
- 幂等与重试：携带 `Idempotency-Key`；客户端**禁止自动重试**

## 匿名埋点与分析（`telemetry:sink` 与 `telemetry:sink-impl@1`）

`telemetry:sink` 定义于 [telemetry.ts](telemetry.ts)，仅进入编辑器产物 `dist-editor/`：

- **默认关闭**：初始状态为 `enabled: false`；关闭期间所有 `record()` 返回 `{ accepted: false, reason: 'disabled' }`，既不写入本机也不转发任何接收实现。
- **审阅留痕**：只有内置工作台经 `AuthorControl.telemetry` 可以修改开关、清空事件、切换接收实现或导出脱敏 JSON；每次操作均写入带 UTC 时间戳与动作标签的 `auditLog`（扩展单元无权调用管理方法）。
- **零 PII 白名单与 7 天 TTL**：`record()` 只接受有限白名单分类（`editor` / `preview` / `playtest` / `export` / `import` / `workshop` / `ops` / `plugin`）、动作码、布尔/大写状态码、时长分桶与至多 8 项纯数值/布尔指标，严格剔除任何剧本正文、路径、节点 ID、图 ID、用户名与凭据；事件存于专属 IndexedDB `adv.author.telemetry` 并在读取、写入与导出时自动删除超过 7 天的记录。
- **显式选择接收实现**：第三方插件向 `telemetry:sink-impl@1` 登记 `{ label?, emit(event), flush?() }` 不会自动生效（`selectPolicy: 'never'`），须由用户在工作台显式选用；接收实现只收到深冻结的脱敏事件，同步或异步抛错会被隔离，卸载后实现位空缺（`vacant`），重载同名扩展后自动恢复用户原选择。

## 皮肤资源包工作区（`skin-pack.ts`）

皮肤资源包工作区由 [skin-pack.ts](skin-pack.ts) 与 [png.ts](png.ts) 提供纯核心逻辑，仅通过 `AuthorControl.createSkinWorkspace()` 与 `AuthorControl.readSkinBundle(ref, signal?)` 暴露给内置创作工作台（不经公开扩展服务 `editor:doc` 暴露），只进入编辑器产物 `dist-editor/`，`dist/` 游戏运行时零夹带：

- **标准双子单元 `bundle` 分发与读回**：导出标准 `kind: "bundle"` ZIP 或目录，按 `units: ['units/assets', 'units/data']` 顺序先后列出 `resourcepack`（含 `tokens.json`、`slices.json`、`controls.json` 与 `assets/<ns>/skin/*.png`）和 `datapack`（`data/ui/skins/<ns>/<skinKey>.json` `{ value: SkinEntry }`）；主包 `id` 上限 `120` 字符，为 `${id}.assets` 与 `${id}.data` 预留后缀空间，可由未改动的正式运行时 `KernelControl.load()` 一次装载。`readSkinBundle()` 严格核验双子单元清单、SHA-256 摘要、路径规则与 `AbortSignal`，支持跨格式读回预览与替换确认。
- **规则与安全隔离（Q85 / Q87 / Q90）**：拒绝 `core` / `sui` 保留命名空间与 `assets/sui/` 安全界面路径；同一皮肤名禁止同时配置九宫格切片与控件 `fill` 底图（Q85）；`isListSkinTarget()` 对列表项与地图热区拒绝 `position` 定位（Q87）；被规则引用的贴图在解除引用前禁止删除；工作台在同源隔离 `<iframe>` 内独立挂载 `createSkinEngine` 实时预览（支持深浅主题、横竖屏定位切换与内置样式对比），折叠或停用即销毁预览实例，主页面 DOM 与安全关键界面保持零样式写入。

## 多图多章节项目工作区与整项目 bundle（`project-pack.ts`）

多图多章节项目工作区定义于 [project-pack.ts](project-pack.ts)，仅通过 `AuthorControl.createProjectWorkspace()` 与 `AuthorControl.readProjectBundle(ref, signal?)` 暴露给内置创作工作台（不经 `editor:doc` 写方法暴露，只进 `dist-editor/`、`dist/` 零夹带）：

- **多图多章节编排与静态校验**：管理多张剧图与章节序列（`chapters` 的 `after`/`before` 相对排序与缺失锚点／成环校验、`requires` 章节解锁条件、`entry` 入口图引用核验与跨图 `next` 目标连线校验）及项目声明的 `flagNamespaces`。
- **资产与已签名命令插件聚合导出**：按 `units/assets` → `units/plugins/<id>` → `units/data` 紧凑次序生成标准 `kind: "bundle"` ZIP 或目录包（主包 ID 上限 `112` 字符以预留子单元后缀空间），汇聚媒体资源（PNG／音频）、多语言文本表与可选控件级皮肤（`ui:skins`），并支持附带已通过 `verifyWorkshopSignature` 验签的扩展命令小插件；明确拒绝附带任何写边或 `editor:resolve-node` 钩子的 `mod` 单元。导出结果可在未改动正式运行时经 `KernelControl.load()` 一次装载。
- **整项目跨会话读回与全项目试玩**：`readProjectBundle()` 使用独立哈希快照、安全路径规则与 `AbortSignal` 校验整包清单、子单元摘要与可选签名插件，支持还原多图草稿、章节、旗标命名空间与资产继续编辑；内置工作台（`src/shell/editor-project.ts`）支持工作区一键切换、`editor:doc` 只读查询与汇总全项目图、章节与命名空间的全项目同构试玩。

## 现状

- `editor:doc`、`ops:console` 与 `telemetry:sink` 均已实现并接入内置创作工作台，严格只进 `editor` 构建目标（`dist-editor/`），`dist/` 游戏运行时不含 Author 及其服务与协议。
- 启动编辑器后可在「积木」「并排」「代码」之间切换。三种视图共用当前会话的草稿。代码使用剧本 IR JSON，编辑时保留光标与原有文本格式；积木写入后代码会重新缩进。
- 在节点中可插入对话、选项、流程、状态与舞台音频指令，拖动或用按钮调整顺序，编辑嵌套条件，创建节点及出边。「我的积木」读取 `script:command-set@1` 已登记的指令，也可输入正在编写的扩展指令名。
- 输入完整且版本受支持的 JSON 后，积木即时更新。代码未写完或版本不受支持时，积木暂停修改；可继续输入，或点「读回当前草稿」恢复最近一次成功同步的内容。
- 「节点预览」随当前节点的积木或有效代码更新。可以点对话或选择分支。离开当前节点时停下。其他节点可继续留空。切换节点、折起工作台或离开编辑器会停止旧声音和演出。
- 「完整试玩」可从当前剧图入口或已装载的章节开始。启动前核对版本、图结构、分支目标和所选章节的后续入口。可直接按提示的图、节点或指令修正草稿。每次试玩使用新的临时旗标、已读记录和音轨。独立草稿可以试写与图 ID 同命名空间的旗标，已装包的图按包声明检查。退出后可继续编辑原稿。
- 两种播放都复用内置剧情指令、对话、选项和舞台，并可读取工作区及已装载包的多张图片与多段音频（背景、立绘、BGM、音效、语音）。已获准且启用的 `script:command-set@1` 命令集可在两种播放中使用。
- 编辑器内置「皮肤资源包工作区（控件级换皮）」，支持设计变量、PNG 贴图、九宫格切片与控件级样式编辑、同源隔离 `<iframe>` 实时预览以及标准 `bundle`（ZIP / 目录）导出与读回续改。
- 编辑器内置「整项目工作区与打包导出」（`src/shell/editor-project.ts`）与 `editor:doc` 只读项目查询（`projectSnapshot` / `listGraphs` / `listChapters`），支持多图多章节编排、工坊一键附带已签名命令插件、`bundle`（ZIP / 目录）导出读回及全项目同构试玩。
- 编辑器内置「运营后台（Online-v1 配置与发布）」与「匿名埋点与分析（默认关闭）」面板；`editor:view@1` 保持登记且默认空缺。
