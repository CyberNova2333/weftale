import type { ApiCatalogSpec } from './api-types'

export const apiSpecZh: ApiCatalogSpec = {
  project: 'Weftale · 契约、插槽与核心组件参考',
  subtitle:
    '围绕「大插件构建期冻结（RPM 16 个全部落地）+ 四档运行期单元 + fail-closed guard 准入 + 隔离翻译 Worker」梳理全部公开契约与扩展接口。',
  environments: [
    { label: '浏览器外壳开发源', value: 'http://localhost:5173' },
    { label: '浏览器独立信任源', value: 'http://localhost:5174' },
    { label: 'Tauri 原生调试端', value: 'ws://127.0.0.1:9437' },
  ],
  searchPlaceholder: '搜索 RPM、插槽、pack.json、IR 指令或原因码…',
  emptyText: '没有找到匹配的 Weftale 组件、插槽或 Schema。',
  labels: {
    allGroups: '全部',
    canDo: '✅ 能做到',
    cannotDo: '⛔ 明确限制 / 拒绝条件',
    params: '关键字段、参数与契约约束',
    paramName: '字段 / 接口名',
    paramLocation: '归属',
    paramType: '类型',
    paramRequired: '要求',
    paramDesc: '说明与校验规则',
    responses: '输出 / 裁决与原因码',
    examples: '标准清单 / 调用示例',
    responseSample: '典型产物 / 裁决示例',
    copy: '复制',
    copied: '已复制',
    noParams: '该契约由启动期或装载器自动核验，无额外用户参数。',
    required: '必填 / 强约束',
    optional: '可选',
    deepDocs: '查看深入架构文档',
    totalItems: '项核心契约',
    envLabel: '双端运行源视图',
    mobilePicker: '选择契约或组件',
    defaultLabel: '默认',
    plainIndexToggle: '纯文本检索与打印索引（Ctrl+K 站内搜索定位）',
  },
  groups: [
    { id: 'rpm', title: 'RPM 根插件与能力' },
    { id: 'slots', title: '插槽、写边与翻译层' },
    { id: 'guard', title: 'pack.json 与 guard 准入' },
    { id: 'ir', title: '剧本 IR v1 与双端宿主' },
  ],
  items: [
    {
      id: 'rpm-root-plugins',
      group: 'rpm',
      kind: 'PLUGIN',
      title: '构建期冻结根插件名单 (RPM / rpm.json)',
      signature: 'defineContract({ id, ... }) -> rpm.json (runtime: 15 / editor: 16)',
      auth: 'JCS + SHA-256 60 秒启动核验',
      stability: '主干冻结核心',
      summary:
        '从 src/core/*/contract.ts 生成的不可变清单。runtime 目标（index.html）锁定 15 个根插件（含 online@1），editor 目标（editor.html）加入 author@1 构成全部 16 个。',
      relatedLink: '/architecture/rpm',
      relatedLabel: '查看 RPM 构建链路',
      capabilities: [
        '涵盖 kernel@1、platform@1、asset@1、scriptplay@1、stage@1、audio@1、text@1、save@1、translate@1、battle@1、explore@1、growth@1、collection@1、extra@1、online@1 与 editor 专属 author@1',
        '启动时以 no-store 拉取 rpm.json，在 60 秒总限期内先后校验 manifestHash、kernel entryHash 与各根插件字节完整性',
      ],
      limitations: [
        '第三方单元绝不可在运行期新增大插件或篡改 closed 契约；大插件之间严禁相互静态 import 或直接传递私有闭包',
        'release 渠道若出现 -dirty 工作区标志、调试残留标识或缺少根公钥，构建期直接报错中止',
      ],
      params: [
        {
          name: 'rootPlugins[]',
          location: 'field',
          type: '{ id, contract, entryHash }[]',
          required: true,
          description: '每个大插件必须提供字面量 defineContract；entryHash 为产物体 core/<id>.js 字节的 SHA-256。',
        },
        {
          name: 'buildChannel',
          location: 'config',
          type: '"release" | "debug"',
          required: true,
          description: '编译期注入常量；release 模式下未签名代码单元直接拒绝，未签名数据包也受到更严格裁决。',
        },
        {
          name: 'manifestHash',
          location: 'field',
          type: 'sha256:<64hex>',
          required: true,
          description: '除去 manifestHash 自身外其余字段经 RFC 8785 JCS 规范化后的 SHA-256 整体指纹。',
        },
      ],
      responses: [
        {
          status: '60s 启动核验通过',
          tone: 'ok',
          summary: '按 Kernel -> 其余根插件 -> builtinPacks 顺序完成装载并进入就绪态',
          example: `{
  "buildId": "2026.11.16-a1b2c3d",
  "buildChannel": "debug",
  "rootPlugins": [
    { "id": "kernel", "contract": "kernel@1", "entryHash": "sha256:..." },
    { "id": "platform", "contract": "platform@1", "entryHash": "sha256:..." }
  ],
  "slots": [{ "owner": "scriptplay", "id": "script:presentation@1", "policy": "public", "kind": "registry" }],
  "manifestHash": "sha256:..."
}`,
        },
        {
          status: 'GUARD_ROOT_ENTRY_MISMATCH / GUARD_RPM_HASH_MISMATCH',
          tone: 'err',
          summary: '入口字节篡改、清单漂移或超过 60 秒（GUARD_INDETERMINATE）立即逆序回滚并锁定拒绝态',
        },
      ],
      examples: [
        {
          label: '双目标开发启动',
          lang: 'sh',
          code: `# 15 根插件 runtime 目标（5173 外壳 + 5174 信任源）
pnpm run dev
# 16 根插件 editor 目标（含 Author）
pnpm run dev:editor`,
        },
      ],
    },
    {
      id: 'rpm-caps-model',
      group: 'rpm',
      kind: 'CONFIG',
      title: '宿主 Capability 权限与不移交契约 (caps:*)',
      signature: 'caps: [{ name: "caps:raw-bytes" | "caps:fs-read", optional?: boolean }]',
      auth: 'T2 / T3 宿主能力授权',
      stability: '双端基线',
      summary:
        '声明包体需要借用宿主执行的特权读取动作。框架在主 realm 代读并把受检字节移交给隔离体，绝不把底层句柄或 createCap 对象直接暴露给插件或 Mod。',
      relatedLink: '/architecture/platform',
      relatedLabel: '查看双端 Capability 矩阵',
      capabilities: [
        '当前 Web 与 Tauri 2 双端均开放 caps:raw-bytes（T3，读取外部输入源字节）与 caps:fs-read（T2，按需本地文件读）',
        '支持在 pack.json 中标记 optional: true，宿主不支持时仅发出降级提示而非直接拒载',
      ],
      limitations: [
        'caps:net-fetch（T2 网络抓取能力）当前未实现，对扩展不可用；Online 的账号与支付请求由隔离保险库和受控代理承接',
        '必需（非 optional）能力缺失直接返回 GUARD_CAP_UNAVAILABLE；且宿主永不向任何扩展代码交出原生能力句柄',
      ],
      params: [
        {
          name: 'name',
          location: 'field',
          type: 'string',
          required: true,
          description: '能力标识，例如 caps:raw-bytes、caps:fs-read。',
        },
        {
          name: 'optional',
          location: 'field',
          type: 'boolean',
          required: false,
          defaultValue: 'false',
          description: '设为 false 时缺失即触发 GUARD_CAP_UNAVAILABLE 拒载。',
        },
      ],
      responses: [
        {
          status: '主 realm 代理读取',
          tone: 'ok',
          summary: '宿主核对用户选择的输入路径、读取范围与预算后交付原始字节；包内文件的 SHA-256 校验另由装载管线处理',
        },
        {
          status: 'GUARD_CAP_UNAVAILABLE',
          tone: 'err',
          summary: '申请未实现能力（如 caps:net-fetch）或 T3 能力申请非隔离执行时直接拒绝',
        },
      ],
      examples: [
        {
          label: 'pack.json caps 示例',
          lang: 'json',
          code: `{
  "caps": [
    { "name": "caps:raw-bytes", "optional": false },
    { "name": "caps:fs-read", "optional": true }
  ]
}`,
        },
      ],
    },
    {
      id: 'slots-policy-writes',
      group: 'slots',
      kind: 'SLOT',
      title: '四类扩展位、Policy 分级与 Mod 写边',
      signature: 'writes: { hooks, intercepts, isolateProvides } · registers: [{ slot, name }]',
      auth: 'Kernel ctx 裁剪作用域',
      stability: '扩展核心机制',
      summary:
        '通过机制插槽、通知、实现位（multi/single registry）与数据 registry 统一管理全部外部扩展点；只要存在任意一条写边即判定为 Mod，写入效果须随卸载完整撤销。',
      relatedLink: '/concepts/slots',
      relatedLabel: '查看插槽与写边详解',
      capabilities: [
        '机制插槽 hooks 支持 before / after / replace 三种挂载相位；实现位按唯一 name 登记（如 script:presentation@1）',
        '卸载单元时内核依据登记记录与图层边界整体撤销钩子、配置覆盖与数据层',
      ],
      limitations: [
        '严禁任何第三方代码在公共命名空间自行挂载新服务；写边所作用的每个大插件均须列在 targets 兼容范围内',
        '清单声明 kind 必须与 writes 计算结果严格一致（无写边为 plugin，有写边为 mod），否则报 GUARD_CLASSIFICATION_MISMATCH',
      ],
      params: [
        {
          name: 'registers[].slot / name',
          location: 'slot',
          type: 'string / string',
          required: true,
          description: '必须命中 rpm.json 已登记的 registry 实现位；重名即报 GUARD_SLOT_NAME_TAKEN。',
        },
        {
          name: 'writes.hooks',
          location: 'field',
          type: '{ slot, phase }[]',
          required: false,
          description: 'phase 限定为 before、after 或 replace；目标需为 public 或受托授权的 trusted。',
        },
        {
          name: 'persistence',
          location: 'field',
          type: '"none" | "closed" | "public"',
          required: true,
          description: '代码单元必填字段，明确状态持久性等级；缺失触发 GUARD_PERSISTENCE_UNDECLARED。',
        },
      ],
      responses: [
        {
          status: '裁剪 ctx 挂载并登记写边',
          tone: 'ok',
          summary: '在装载第 ⑦ 步通过 #postCheck 验证声明写边真实发生后正式生效',
        },
        {
          status: 'GUARD_SLOT_UNDECLARED / LOADER_POST_CHECK_FAILED',
          tone: 'err',
          summary: '未在清单声明写边却私自修改，或 apply 后未见声明效果，直接卸载清理',
        },
      ],
      examples: [
        {
          label: 'Mod 写边声明',
          lang: 'json',
          code: `{
  "kind": "mod",
  "persistence": "none",
  "targets": ["scriptplay@1"],
  "registers": [{ "slot": "script:presentation@1", "name": "demo:flash" }],
  "writes": {
    "hooks": [{ "slot": "script:resolve-presentation", "phase": "before" }],
    "intercepts": [],
    "isolateProvides": []
  }
}`,
        },
      ],
    },
    {
      id: 'plugin-translate-codec',
      group: 'slots',
      kind: 'PLUGIN',
      title: '隔离翻译层与格式编解码器 (translate@1)',
      signature: 'translate:detect · translate:run · slot translate:codec@1',
      auth: '强制专用 Web Worker + acgcore',
      stability: '已完成双端测试',
      summary:
        '仅在隔离 Worker 与离线编译 Rust/WASM (acgcore) 中把外部 ZIP/目录输入源转为中立剧本 IR v1 与数据包/资源包；写出不等于自动准入或信任授权。',
      relatedLink: '/plugins/translate',
      relatedLabel: '查看 Translate 完整契约',
      capabilities: [
        'translate:rules 支持仅含 JSON 的 rule-1 格式匹配规则，按 detect.paths 命中的条目排序置信度',
        'translate:archive 在读取流上把 ZIP（store/deflate）展开为受控 VPath 来源并按包拆包写出',
      ],
      limitations: [
        '登记到 translate:codec@1 时必须额外提供非空去重的 formats 数组，且由主 realm 装载器代理登记——主 realm 从不执行第三方 codec 代码',
        'ZIP 严禁加密、分卷、ZIP64、路径穿越或重名条目；写出产物须重新进入 guard 与信任确认流程，绝不跳过审核直接加载',
      ],
      params: [
        {
          name: 'registers[].formats',
          location: 'field',
          type: 'string[]',
          required: true,
          description: '仅允许在 translate:codec@1 登记项出现，声明可解码的外部格式名列表。',
        },
        {
          name: 'rule.rule',
          location: 'body',
          type: 'JSON object',
          required: true,
          description: 'rule-1 规则正文只接受纯 JSON 参数，拒收可执行代码片段。',
        },
      ],
      responses: [
        {
          status: '{ job, packs }',
          tone: 'ok',
          summary: '写出标准目录形态数据包与资源包，广播 translate:on-progress 进度通知',
          example: `{
  "job": "job-01",
  "packs": [
    { "id": "converted.story", "kind": "datapack" },
    { "id": "converted.assets", "kind": "resourcepack" }
  ]
}`,
        },
        {
          status: 'translate:on-failed',
          tone: 'err',
          summary: '超出解码预算、规则缺失或输入源异常时失败并停止作业',
        },
      ],
      examples: [
        {
          label: 'codec pack.json 片段',
          lang: 'json',
          code: `{
  "kind": "plugin",
  "entry": "code/main.js",
  "persistence": "none",
  "targets": ["translate@1"],
  "caps": [{ "name": "caps:raw-bytes", "optional": false }],
  "registers": [
    { "slot": "translate:codec@1", "name": "example:sample-codec", "formats": ["demo-txt"] }
  ]
}`,
        },
      ],
    },
    {
      id: 'schema-pack-manifest',
      group: 'guard',
      kind: 'SCHEMA',
      title: '单元清单与签名规范 (pack.json / signature.json)',
      signature: 'format: 1 · kind: datapack | resourcepack | plugin | mod | bundle',
      auth: 'ML-DSA-65 / SLH-DSA-SHA2-192s',
      stability: '清单强约束',
      summary:
        '定义外部扩展单元唯一合法目录根（仅允许 pack.json、signature.json 与 data/、assets/、code/），禁止数据与资源混在同一单元内，并对档案体积、文件数与保留命名空间设置硬天花板。',
      relatedLink: '/reference/manifest',
      relatedLabel: '查看 pack.json 完整字段参考',
      capabilities: [
        '支持目录树、store/deflate ZIP 与 builtin 内嵌包三种物理形态走完全一致的读取契约',
        '日常用 ml-dsa-65（公钥 1952 字节，签名 3309 字节）。离线托底用 slh-dsa-sha2-192s（48、16224 字节）。对完整 pack.json 做 RFC 8785 JCS 规范化后签署 UTF-8 字节，两字段均用 Base64 编码',
        'archiveHash 对所有文件「相对路径 -> sha256」映射执行 JCS 规范化哈希，重打包不改变未签名批准状态',
      ],
      limitations: [
        'code/ 目录下只允许存在 manifest.entry 指定的单个打包后 ESM 文件，不解析相对多文件 import',
        '保留命名空间 core 与 sui、安全关键皮肤目录 assets/sui/ 均触碰硬拦截；默认上限 1 GiB 归档、256 MiB 单文件、100,000 文件',
      ],
      params: [
        {
          name: 'format / id / version',
          location: 'field',
          type: '1 / regex / semver',
          required: true,
          description: 'format 锁定 1（其他报 LOADER_VERSION_UNSATISFIED）；id 匹配 ^[a-z0-9][a-z0-9.-]{2,127}$。',
        },
        {
          name: 'files',
          location: 'field',
          type: 'Record<path, sha256>',
          required: true,
          description: '覆盖除 pack.json 和 signature.json 外全部文件，路径仅限 data/、assets/、code/。',
        },
        {
          name: 'budget',
          location: 'field',
          type: '{ archiveBytes?, fileCount?, fileBytes?, ratio? }',
          required: false,
          description: '代码单元必填且数值均须为正数，只可收紧不得超过默认上限。',
        },
      ],
      responses: [
        {
          status: 'inspect Pass (verified snapshot)',
          tone: 'ok',
          summary: '生成私有字节哈希快照，deliver 前二次校对防 TOCTOU 替换',
          example: `{
  "format": 1,
  "id": "example.demo-story",
  "version": "1.0.0",
  "name": "示例故事包",
  "publisher": "Example",
  "kind": "datapack",
  "ir": "^1",
  "files": {
    "data/script/graphs/example/arrival.json": "sha256:..."
  }
}`,
        },
        {
          status: 'LOADER_MANIFEST_INVALID / GUARD_SECURE_UI_OVERRIDE',
          tone: 'err',
          summary: '发现多余代码文件、混合数据与资源或触碰 assets/sui/ 时直接拒载',
        },
      ],
      examples: [
        {
          label: 'signature.json 规范',
          lang: 'json',
          code: `{
  "alg": "ml-dsa-65",
  "publicKey": "<1952 字节原始公钥的 Base64>",
  "signature": "<3309 字节签名的 Base64>"
}`,
        },
      ],
    },
    {
      id: 'guard-judge-pipeline',
      group: 'guard',
      kind: 'HOOK',
      title: '七段装载管线与无状态 guard judge',
      signature: 'judge(manifest, inspectReport, rpm, trustSnapshot) -> allow | pending | reject',
      auth: '装载时机唯一触发（不进热路径）',
      stability: '安全核心门禁',
      summary:
        '在根启动或扩展单元装载时进行无状态纯函数裁决；pending 请求获批后，重新读取信任快照并再次裁决。每次输入仅包含当前单元需要的信任记录，不持有内部状态或跨次缓存。',
      relatedLink: '/architecture/loader-guard',
      relatedLabel: '查看七段装载流程图',
      capabilities: [
        '识别有效官方或个人已信任的签名；有效但未受信任的发布者进入独立源 TOFU 裁决，未签名包按 release/debug 分流；签名信任不绕过契约、policy、预算或能力检查',
        '所有裁决失败只影响当前提交装载并在第 ⑦ 步 postCheck 失败时自动触发逆序卸载与孤儿登记',
      ],
      limitations: [
        'release 构建无条件拒绝所有未签名代码单元（GUARD_UNSIGNED_IN_RELEASE）；签名损坏无条件拒绝',
        'judge 不在逐帧渲染、文件读取或服务调用热路径触发；服务方法仍执行独立的方法级 policy 检查；公钥身份以指纹为准，不信任可读 publisher 字段',
      ],
      params: [
        {
          name: 'trustSnapshot',
          location: 'arg',
          type: 'scoped snapshot',
          required: true,
          description: '装载器于每次判定前经独立信任源绑定取回的当前单元相关撤销与授权记录。',
        },
        {
          name: 'targets / ir',
          location: 'arg',
          type: 'semver range',
          required: true,
          description: '检查契约兼容窗口 [current-1, current] 与数据包 ir: ^N 版本。',
        },
      ],
      responses: [
        {
          status: 'allow',
          tone: 'ok',
          summary: '通过 7 项机械、签名、契约与写边检查，建立裁剪 ctx 并挂载',
        },
        {
          status: 'pending (GUARD_UNSIGNED_UNAPPROVED / TOFU)',
          tone: 'warn',
          summary: '挂起当前装载并唤起独立信任源（5174 / Tauri 独立源）等待用户显式确认',
        },
        {
          status: 'reject (GUARD_* / LOADER_*)',
          tone: 'err',
          summary: '返回具体原因码（如 GUARD_SIGNATURE_INVALID / GUARD_PUBLISHER_REVOKED）并中止',
        },
      ],
      examples: [
        {
          label: '核心门禁检查命令',
          lang: 'sh',
          code: `pnpm run typecheck
pnpm run test:node
# 验证分层测试与无状态 guard 裁决矩阵`,
        },
      ],
    },
    {
      id: 'schema-script-ir-v1',
      group: 'ir',
      kind: 'SCHEMA',
      title: '中立剧本图 IR v1 Schema',
      signature: 'data/script/graphs/<ns>/<name>.json -> schema/ir-1.schema.json',
      auth: '数据包 script:graphs registry',
      stability: 'v1.0 / v1.1 规范',
      summary:
        '描述演出节点线性指令流（body）与有向迁移边（edges）的格式中立 JSON 图模型，内置对白、选项、状态旗标、舞台、音频与镜头核心指令。',
      relatedLink: '/reference/ir-schema',
      relatedLabel: '查看完整指令表',
      capabilities: [
        '提供 core:say、core:choice（1–64 项）、core:set（1–1024 操作）、core:jump / jump-if、core:wait、core:end 与 core:bg / cast / bgm / se / effect / transition / camera',
        '支持 optional: true 标明无提供者时平滑跳过并留记录；演出类指令缺执行者时自动降级放行',
      ],
      limitations: [
        '顶层仅限 ir、id、entry、nodes、edges 五字段；节点体字段固定为 body（不接受 run）；ir 字段不得写范围表达式',
        '非 optional 指令找不到提供者时直接停止播放并报 SCRIPT_UNKNOWN_COMMAND；core:cast.params 序列化上限 4 KiB',
      ],
      params: [
        {
          name: 'ir / id / entry',
          location: 'field',
          type: 'string',
          required: true,
          description: '精确版本（如 "1.0" / "1.1"）、与 registry 一致的 <ns>:<local> 标识及入口节点 ID。',
        },
        {
          name: 'nodes.<id>.body[]',
          location: 'field',
          type: 'Command[]',
          required: true,
          description: '每条指令含 op (<ns>:<name>)、可选 args、label 及 optional。',
        },
      ],
      responses: [
        {
          status: 'Graph Validated',
          tone: 'ok',
          summary: '装载进 script:graphs 供 ScriptPlay 根插件调度执行',
          example: `{
  "value": {
    "ir": "1.0",
    "id": "example:arrival",
    "entry": "start",
    "nodes": {
      "start": {
        "body": [
          { "op": "core:say", "args": { "speaker": null, "text": "雨停了。" } },
          { "op": "core:end" }
        ]
      }
    },
    "edges": []
  },
  "policy": "public"
}`,
        },
        {
          status: 'SCRIPT_UNKNOWN_COMMAND / Schema Reject',
          tone: 'err',
          summary: '顶层字段越界、跳出节点标签或缺少非可选指令实现者时阻断',
        },
      ],
      examples: [
        {
          label: 'datapack 文件路径约束',
          lang: 'text',
          code: `data/script/graphs/example/arrival.json
  -> registry: "script:graphs"
  -> item id : "example:arrival"`,
        },
      ],
    },
    {
      id: 'host-dual-origin-trust',
      group: 'ir',
      kind: 'CONFIG',
      title: '双端同构宿主与独立源信任边界',
      signature: 'Shell 5173 <-> Trust 5174 · Tauri Custom Protocol + 64 MiB Chunk Read',
      auth: '独立源信任存储与受限消息桥',
      stability: '双端安全基线',
      summary:
        '网页端将外壳运行源与发布者密钥授权源拆分为两个不同 Origin，Tauri 端通过独立自定义协议源与宿主大文件守卫隔离非信任代码与用户信任决策。',
      relatedLink: '/concepts/trust',
      relatedLabel: '查看完整信任链模型',
      capabilities: [
        '外壳通过受限消息桥唤醒独立源确认 TOFU 与未签名授权，确认状态在独立信任源独立落盘',
        'Tauri 端读取目录形式扩展包时以不超过 64 MiB 分块读盘，并在读取期间校验文件大小未发生篡改',
      ],
      limitations: [
        '直接访问 5174 并不能启动主框架页面，5174 仅用于嵌入裁决与「信任管理」密钥吊销',
        '安全关键 UI 资产目录 assets/sui/ 与信任确认屏幕全面禁止第三方皮肤或 Mod 替换样式',
      ],
      params: [
        {
          name: 'Shell / Trust Origin',
          location: 'env',
          type: 'Origin URL',
          required: true,
          defaultValue: '5173 / 5174 (dev)',
          description: '生产构建 build:web 下亦保持独立源部署与 CSP 白名单。',
        },
      ],
      responses: [
        {
          status: 'Scoped Approval Recorded',
          tone: 'ok',
          summary: '按发布者指纹或不可变 archiveHash 记录授权；后续装载使用最新撤销记录，已装载单元不会因此自动卸载',
        },
        {
          status: 'GUARD_PUBLISHER_REVOKED',
          tone: 'err',
          summary: '后续装载命中信任管理撤销清单的发布者指纹时无条件拒载',
        },
      ],
      examples: [
        {
          label: '构建与发布安全扫描',
          lang: 'sh',
          code: `pnpm run build:web
pnpm run build:release
pnpm run scan:release -- dist/`,
        },
      ],
    },
  ],
}

export const apiSpecEn: ApiCatalogSpec = {
  project: 'Weftale · Contracts, Slots & Component Reference',
  subtitle:
    'Interactive reference for Weftale’s build-sealed Root Plugin Manifest (all 16 large plugins landed), four-tier units, fail-closed guard adjudicator, sandboxed translation codecs, and neutral Script IR v1.',
  environments: [
    { label: 'Web Shell Origin (Dev)', value: 'http://localhost:5173' },
    { label: 'Isolated Trust Origin (Dev)', value: 'http://localhost:5174' },
    { label: 'Tauri Debug Channel', value: 'ws://127.0.0.1:9437' },
  ],
  searchPlaceholder: 'Filter RPM plugins, slots, pack.json, IR ops…',
  emptyText: 'No matching contract, slot, or schema found.',
  labels: {
    allGroups: 'All',
    canDo: '✅ Capabilities',
    cannotDo: '⛔ Explicit Limits / Rejections',
    params: 'Fields, Slots & Contract Constraints',
    paramName: 'Field / Symbol',
    paramLocation: 'Scope',
    paramType: 'Type',
    paramRequired: 'Rule',
    paramDesc: 'Description & Validation',
    responses: 'Outcomes & Reason Codes',
    examples: 'Standard Manifest / Call Sample',
    responseSample: 'Representative Output / Decision',
    copy: 'Copy',
    copied: 'Copied',
    noParams: 'Verified automatically at startup or admission time.',
    required: 'Required / Strict',
    optional: 'Optional',
    deepDocs: 'Open deep architecture guide',
    totalItems: 'contracts',
    envLabel: 'Runtime Origin View',
    mobilePicker: 'Select Contract or Slot',
    defaultLabel: 'Default',
    plainIndexToggle: 'Plaintext Search & Print Index (Ctrl+K Target)',
  },
  groups: [
    { id: 'rpm', title: 'RPM Root Plugins & Caps' },
    { id: 'slots', title: 'Slots, Write Edges & Codec' },
    { id: 'guard', title: 'pack.json & Guard Judge' },
    { id: 'ir', title: 'Script IR v1 & Split Origins' },
  ],
  items: [
    {
      id: 'rpm-root-plugins',
      group: 'rpm',
      kind: 'PLUGIN',
      title: 'Build-Sealed Root Plugin Manifest (rpm.json)',
      signature: 'defineContract({ id, ... }) -> rpm.json (runtime: 15 / editor: 16)',
      auth: 'JCS + SHA-256 60s Boot Deadline',
      stability: 'Build-Frozen Core',
      summary:
        'Immutable build manifest generated from src/core/*/contract.ts. runtime freezes 15 root plugins (incl. online@1) while editor includes author@1 to reach all 16.',
      relatedLink: '/en/architecture/rpm',
      relatedLabel: 'Inspect RPM pipeline',
      capabilities: [
        'Covers kernel@1, platform@1, asset@1, scriptplay@1, stage@1, audio@1, text@1, save@1, translate@1, battle@1, explore@1, growth@1, collection@1, extra@1, online@1, plus editor-only author@1',
        'Fetches rpm.json with no-store and verifies manifestHash, kernel bytes, and every root plugin entryHash within 60 seconds',
      ],
      limitations: [
        'Third-party units cannot add root plugins at runtime or alter closed contracts; cross-plugin static imports are forbidden',
        'Release builds reject dirty workspaces (-dirty), debug markers, or missing root signing public keys',
      ],
      params: [
        {
          name: 'rootPlugins[] / buildChannel / manifestHash',
          location: 'config',
          type: 'RPM record',
          required: true,
          description: 'Immutable plugin entryHashes plus RFC 8785 JCS SHA-256 seal.',
        },
      ],
      responses: [
        {
          status: '60s Boot Check Passed',
          tone: 'ok',
          summary: 'Mounts kernel -> remaining root plugins -> builtinPacks cleanly',
          example: `{
  "buildId": "2026.11.16-a1b2c3d",
  "buildChannel": "debug",
  "rootPlugins": [
    { "id": "kernel", "contract": "kernel@1", "entryHash": "sha256:..." }
  ],
  "manifestHash": "sha256:..."
}`,
        },
        {
          status: 'GUARD_ROOT_ENTRY_MISMATCH / GUARD_RPM_HASH_MISMATCH',
          tone: 'err',
          summary: 'Rejects boot and reverses mounted fibers on byte tamper or timeout (GUARD_INDETERMINATE)',
        },
      ],
      examples: [
        {
          label: 'Run Targets',
          lang: 'sh',
          code: `pnpm run dev          # 15 runtime root plugins (5173 + 5174)
pnpm run dev:editor   # 16 editor root plugins incl. author@1`,
        },
      ],
    },
    {
      id: 'rpm-caps-model',
      group: 'rpm',
      kind: 'CONFIG',
      title: 'Host Capability Model (caps:*)',
      signature: 'caps: [{ name: "caps:raw-bytes" | "caps:fs-read", optional?: boolean }]',
      auth: 'T2 / T3 Non-Handed Capabilities',
      stability: 'Web & Tauri Parity',
      summary:
        'Declares privileged host-mediated reads. The main realm verifies and passes raw bytes into isolated workers without handing raw capability handles (createCap throws) to extension scripts.',
      relatedLink: '/en/architecture/platform',
      relatedLabel: 'View platform capability matrix',
      capabilities: [
        'Provides caps:raw-bytes (T3) and caps:fs-read (T2) consistently across Web and Tauri 2 hosts',
        'Allows optional: true so unsupported hosts downgrade gracefully instead of rejecting',
      ],
      limitations: [
        'caps:net-fetch (T2) is not implemented and is unavailable to extensions; Online account and payment requests use isolated vaults and controlled proxies',
        'Missing required capabilities fail with GUARD_CAP_UNAVAILABLE; T3 caps are granted only to isolated units',
      ],
      params: [
        {
          name: 'name / optional',
          location: 'field',
          type: 'string / boolean',
          required: true,
          description: 'Capability identifier and degradation switch.',
        },
      ],
      responses: [
        {
          status: 'Host Proxy Read',
          tone: 'ok',
          summary: 'Host checks selected input paths, read ranges, and budgets before delivering raw bytes; the loader separately verifies hashes of packaged files',
        },
        {
          status: 'GUARD_CAP_UNAVAILABLE',
          tone: 'err',
          summary: 'Fails closed when required capabilities are unavailable or misplaced',
        },
      ],
      examples: [
        {
          label: 'caps Declaration',
          lang: 'json',
          code: `{ "caps": [{ "name": "caps:raw-bytes", "optional": false }, { "name": "caps:fs-read", "optional": true }] }`,
        },
      ],
    },
    {
      id: 'slots-policy-writes',
      group: 'slots',
      kind: 'SLOT',
      title: 'Slots, Implementation Positions & Write Edges',
      signature: 'writes: { hooks, intercepts, isolateProvides } · registers: [{ slot, name }]',
      auth: 'Trimmed Cordis ctx Scope',
      stability: 'Extension Core',
      summary:
        'Routes every extension through RPM-declared mechanism slots, notify events, implementation positions, or data registries. Any write edge promotes a unit to mod with revocable unmounting.',
      relatedLink: '/en/concepts/slots',
      relatedLabel: 'Inspect slot & policy model',
      capabilities: [
        'Mechanism hooks support before / after / replace phases; implementations claim unique slot names',
        'Uninstalling cleanly tears down all hooks, config intercepts, and data layers in reverse',
      ],
      limitations: [
        'Forbids registering new services on public namespaces; every target large plugin must appear in targets',
        'Declaring kind mismatched against actual writes triggers GUARD_CLASSIFICATION_MISMATCH',
      ],
      params: [
        {
          name: 'registers / writes / persistence',
          location: 'slot',
          type: 'manifest structs',
          required: true,
          description: 'Declares slot implementations, write edges, and mandatory code persistence level.',
        },
      ],
      responses: [
        {
          status: 'Trimmed ctx Mount',
          tone: 'ok',
          summary: 'Post-load #postCheck confirms declared write edges fired as promised',
        },
        {
          status: 'GUARD_SLOT_UNDECLARED / LOADER_POST_CHECK_FAILED',
          tone: 'err',
          summary: 'Unloads cleanly if apply fails or undeclared writes are detected',
        },
      ],
      examples: [
        {
          label: 'Mod Writes Spec',
          lang: 'json',
          code: `{
  "kind": "mod",
  "persistence": "none",
  "targets": ["scriptplay@1"],
  "registers": [{ "slot": "script:presentation@1", "name": "demo:flash" }],
  "writes": { "hooks": [{ "slot": "script:resolve-presentation", "phase": "before" }] }
}`,
        },
      ],
    },
    {
      id: 'plugin-translate-codec',
      group: 'slots',
      kind: 'PLUGIN',
      title: 'Sandboxed Translation Codec (translate@1)',
      signature: 'translate:detect · translate:run · slot translate:codec@1',
      auth: 'Dedicated Web Worker + acgcore',
      stability: 'Dual-Host Tested',
      summary:
        'Decodes external archive or folder inputs via isolated Workers and offline Rust/WASM (acgcore) into neutral Script IR v1 datapacks and assetpacks without exposing the main realm.',
      relatedLink: '/en/plugins/translate',
      relatedLabel: 'View Translate plugin docs',
      capabilities: [
        'Evaluates JSON-only rule-1 matchers against detect.paths and emits standalone datapack + resourcepack directories',
        'Expands store/deflate ZIP inputs stream-safely into controlled virtual sources',
      ],
      limitations: [
        'translate:codec@1 units must declare non-empty unique formats arrays and never run inside the main realm',
        'Rejects encrypted/split/ZIP64 archives and path traversals; generated packs still undergo full guard checks before loading',
      ],
      params: [
        {
          name: 'registers[].formats / rule.rule',
          location: 'field',
          type: 'string[] / JSON',
          required: true,
          description: 'Supported codec format tags and pure-JSON rule payload.',
        },
      ],
      responses: [
        {
          status: '{ job, packs }',
          tone: 'ok',
          summary: 'Emits standalone directory-backed packs with progress notifications',
        },
        {
          status: 'translate:on-failed',
          tone: 'err',
          summary: 'Fails closed on decoding budget exhaustion or missing rules',
        },
      ],
      examples: [
        {
          label: 'Isolated Codec Manifest',
          lang: 'json',
          code: `{
  "kind": "plugin",
  "entry": "code/main.js",
  "persistence": "none",
  "targets": ["translate@1"],
  "caps": [{ "name": "caps:raw-bytes", "optional": false }],
  "registers": [{ "slot": "translate:codec@1", "name": "example:sample-codec", "formats": ["demo-txt"] }]
}`,
        },
      ],
    },
    {
      id: 'schema-pack-manifest',
      group: 'guard',
      kind: 'SCHEMA',
      title: 'Package Manifest & Publisher Signature',
      signature: 'format: 1 · kind: datapack | resourcepack | plugin | mod | bundle',
      auth: 'ML-DSA-65 / SLH-DSA-SHA2-192s',
      stability: 'Core Format Spec',
      summary:
        'Restricts units to pack.json, signature.json, data/, assets/, and code/, enforcing separate datapack/assetpack packaging and hard size/count budgets.',
      relatedLink: '/en/reference/manifest',
      relatedLabel: 'Open full manifest reference',
      capabilities: [
        'Supports directory trees, store/deflate ZIPs, and builtin tables under identical read contracts',
        'Sign the UTF-8 bytes of the entire RFC 8785 JCS-canonicalized pack.json. Use ml-dsa-65 for daily signing (1952-byte public key, 3309-byte signature) or slh-dsa-sha2-192s for offline fallback (48 and 16224 bytes). Base64-encode both fields',
        'Computes archiveHash from the JCS map of all file paths to SHA-256 digests, independent of timestamps or repacking',
      ],
      limitations: [
        'Code units allow strictly one bundled single-file ESM entry under code/ with no relative sibling imports',
        'Blocks reserved namespaces (core, sui) and assets/sui/ overrides; caps units at 1 GiB / 256 MiB per file / 100k files',
      ],
      params: [
        {
          name: 'format / id / version / files / budget',
          location: 'field',
          type: 'manifest schema',
          required: true,
          description: 'Format version 1, stable ID regex, semver, path->sha256 table, and budget bounds.',
        },
      ],
      responses: [
        {
          status: 'Verified Inspect Snapshot',
          tone: 'ok',
          summary: 'Produces immutable per-file SHA-256 map checked prior to every byte delivery',
        },
        {
          status: 'LOADER_MANIFEST_INVALID / GUARD_SECURE_UI_OVERRIDE',
          tone: 'err',
          summary: 'Rejects unbundled imports, mixed data/asset units, or SUI directory touches',
        },
      ],
      examples: [
        {
          label: 'signature.json',
          lang: 'json',
          code: `{
  "alg": "ml-dsa-65",
  "publicKey": "<Base64 of 1952 raw public key bytes>",
  "signature": "<Base64 of 3309 signature bytes>"
}`,
        },
      ],
    },
    {
      id: 'guard-judge-pipeline',
      group: 'guard',
      kind: 'HOOK',
      title: '7-Step Loader Pipeline & Stateless Guard Judge',
      signature: 'judge(manifest, inspectReport, rpm, trustSnapshot) -> allow | pending | reject',
      auth: 'Admission-Only Trigger',
      stability: 'Fail-Closed Gatekeeper',
      summary:
        'Pure stateless admission decision during root boot or extension loading. After a pending request is approved, the loader fetches a fresh scoped trust snapshot and judges again; it does not reuse a prior decision.',
      relatedLink: '/en/architecture/loader-guard',
      relatedLabel: 'View 7-step loader pipeline',
      capabilities: [
        'Recognizes valid official or personally trusted signatures, routes valid unknown signers to TOFU consent, and applies channel policies to unsigned units; publisher trust does not bypass contract, policy, budget, or capability checks',
        'Confines failures strictly to the pending load and triggers reverse unmount if postCheck fails',
      ],
      limitations: [
        'Release builds reject unsigned code units unconditionally (GUARD_UNSIGNED_IN_RELEASE)',
        'judge is absent from per-frame rendering, file reads, and service calls; service methods still enforce their own invocation policies. Publisher identity uses the SHA-256 fingerprint of the raw public key',
      ],
      params: [
        {
          name: 'trustSnapshot / targets / ir',
          location: 'arg',
          type: 'scoped inputs',
          required: true,
          description: 'Fresh revocation & approval snapshot plus N-1 contract / IR version compatibility ranges.',
        },
      ],
      responses: [
        {
          status: 'allow',
          tone: 'ok',
          summary: 'Creates isolated scope / trimmed ctx and mounts unit layers',
        },
        {
          status: 'pending (TOFU / Unsigned Prompt)',
          tone: 'warn',
          summary: 'Hands consent decision to the split trust UI (5174 / Tauri origin)',
        },
        {
          status: 'reject (GUARD_* / LOADER_*)',
          tone: 'err',
          summary: 'Returns explicit reason code and aborts load cleanly',
        },
      ],
      examples: [
        {
          label: 'Verify Guard & Layering',
          lang: 'sh',
          code: `pnpm run typecheck
pnpm run test:node`,
        },
      ],
    },
    {
      id: 'schema-script-ir-v1',
      group: 'ir',
      kind: 'SCHEMA',
      title: 'Neutral Script IR v1 Schema',
      signature: 'data/script/graphs/<ns>/<name>.json -> schema/ir-1.schema.json',
      auth: 'Datapack script:graphs Registry',
      stability: 'v1.0 / v1.1 Spec',
      summary:
        'Format-neutral JSON graph representing linear command bodies per node and directed graph edges with built-in dialogue, choice, state flag, stage, audio, and camera ops.',
      relatedLink: '/en/reference/ir-schema',
      relatedLabel: 'Open full IR op table',
      capabilities: [
        'Provides core:say, core:choice (1–64 opts), core:set (1–1,024 ops), core:jump/jump-if, core:wait, core:end, and stage/audio/camera presentation ops',
        'Supports optional: true for skippable non-core commands and degrades missing presentation actors cleanly',
      ],
      limitations: [
        'Allows strictly five top-level fields (ir, id, entry, nodes, edges); node bodies use "body" (never "run"); ir rejects semver ranges',
        'Missing command providers without optional: true abort playback with SCRIPT_UNKNOWN_COMMAND; core:cast.params caps serialized JSON at 4 KiB',
      ],
      params: [
        {
          name: 'ir / id / entry / nodes / edges',
          location: 'field',
          type: 'IR v1 document',
          required: true,
          description: 'Exact IR version ("1.0"/"1.1"), namespaced ID, start node, bodies, and edges.',
        },
      ],
      responses: [
        {
          status: 'Validated Script Graph',
          tone: 'ok',
          summary: 'Loaded into script:graphs for ScriptPlay traversal',
          example: `{
  "value": {
    "ir": "1.0",
    "id": "example:arrival",
    "entry": "start",
    "nodes": { "start": { "body": [{ "op": "core:say", "args": { "speaker": null, "text": "The rain stopped." } }, { "op": "core:end" }] } },
    "edges": []
  },
  "policy": "public"
}`,
        },
      ],
      examples: [
        {
          label: 'VPath Registry Mapping',
          lang: 'text',
          code: `data/script/graphs/example/arrival.json -> registry "script:graphs", id "example:arrival"`,
        },
      ],
    },
    {
      id: 'host-dual-origin-trust',
      group: 'ir',
      kind: 'CONFIG',
      title: 'Isomorphic Hosts & Split-Origin Trust Boundary',
      signature: 'Shell 5173 <-> Trust 5174 · Tauri Custom Protocol + 64 MiB Chunk Read',
      auth: 'Physical Origin Separation',
      stability: 'Security Baseline',
      summary:
        'Physically isolates untrusted shell execution from trust key storage across separate origins on Web and dedicated custom protocol origins plus chunked file guards on Tauri 2.',
      relatedLink: '/en/concepts/trust',
      relatedLabel: 'Inspect trust chain design',
      capabilities: [
        'Handles TOFU prompts and publisher revocations in the isolated trust origin through a controlled bridge, without direct shell access to trust storage',
        'Reads large Tauri directory entries in <=64 MiB chunks while guarding against size mutation mid-read',
      ],
      limitations: [
        'Opening port 5174 directly does not boot the ADV application shell',
        'Security-critical UI under assets/sui/ and trust adjudicator views forbid custom skins or script overrides',
      ],
      params: [
        {
          name: 'Shell / Trust Origins',
          location: 'env',
          type: 'Origin URL',
          required: true,
          defaultValue: '5173 / 5174 (dev)',
          description: 'Maintained as split HTTPS origins in production web builds via build:web.',
        },
      ],
      responses: [
        {
          status: 'Trust State Updated',
          tone: 'ok',
          summary: 'Records publisher fingerprint or immutable archiveHash consent in isolated storage',
        },
        {
          status: 'GUARD_PUBLISHER_REVOKED',
          tone: 'err',
          summary: 'Rejects subsequent admissions signed by a publisher whose key fingerprint is revoked; already loaded units are not automatically unmounted',
        },
      ],
      examples: [
        {
          label: 'Release Security Scan',
          lang: 'sh',
          code: `pnpm run build:web
pnpm run build:release
pnpm run scan:release -- dist/`,
        },
      ],
    },
  ],
}
