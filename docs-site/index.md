---
layout: home

hero:
  name: Weftale
  text: 织叙 · 通用 ADV 框架
  tagline: 以 Cordis 为插件内核，同一套代码同构运行在浏览器与 Tauri 2 宿主中。
  image:
    src: /brand/icon.png
    alt: Weftale
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/
    - theme: alt
      text: 能力与信任边界
      link: /concepts/
    - theme: alt
      text: 架构与内核
      link: /architecture/
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/CyberNova2333/weftale

features:
  - title: Cordis 是唯一通道
    details: 大插件之间不互相 import、不传闭包；能力经 ctx.provide 与 inject 提供和取用，扩展他人能力必须走登记与撤销。
  - title: 四档扩展模型
    details: 数据包、资源包、插件、Mod 按「是否含代码」与「是否产生写边」区分，删除测试决定内容与表现的边界。
  - title: 构建期焊死的 RPM
    details: 已落地 15 个大插件（runtime 14 个、editor 含 Author 15 个；Online 尚在规划），由根插件名单在构建期冻结，启动时 60 秒内完成哈希核验。
  - title: 隔离翻译层
    details: 特定输入源的剧本、逻辑与资源先经隔离 Worker 与 Rust/WASM（acgcore）解码转译为中立 IR v1，框架自身不识别任何外部格式。
  - title: 网页与 Tauri 同构
    details: 核心层只依赖标准浏览器能力并受静态分层测试守卫；宿主差异集中在 src/host/ 与 src-tauri/，运行环境只在启动时判断一次。
  - title: 独立源信任边界
    details: Ed25519 签名清单、单调序号防回滚、独立源信任页（开发默认 5174 / 外壳 5173）与 TOFU 裁决；扩展代码与用户信任存储物理隔离。
---

## 架构全景、能力边界与信任边界

<div class="archify-diagram-card" style="margin: 1.5rem 0; border: 1px solid var(--vp-c-border); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
  <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 18px; background: var(--vp-c-bg-elv); border-bottom: 1px solid var(--vp-c-border); font-size: 13px;">
    <span style="font-weight: 600; color: var(--vp-c-text-1); display: flex; align-items: center; gap: 8px;">
      <span style="font-size: 16px;">📐</span> Weftale 四层架构与准入守卫全景（交互式图表，支持平移 / 缩放 / 节点探查）
    </span>
    <a href="/diagrams/four-tiers-architecture.html" target="_blank" rel="noreferrer" style="font-size: 12px; color: var(--vp-c-brand-1); text-decoration: none; font-weight: 500;">
      在新窗口全屏打开 ↗
    </a>
  </div>
  <iframe src="/diagrams/four-tiers-architecture.html" width="100%" height="520px" frameborder="0" style="display: block; border: none;" allowfullscreen loading="lazy"></iframe>
</div>

::: info 核心能力边界（做什么 / 不做什么 / `caps:*` 与扩展上限）
- **大插件与阶段能力边界（15 已落地 + 1 规划中）**：架构共定义 16 个大插件，当前 15 个已落地 `contract.ts`（`runtime` 含 14 个、`editor` 纳入 `Author` 共 15 个；其中 11 个已完成双端契约测试，`Platform` / `Battle` / `Growth` / `Author` 处于 Phase 3 实现中）；`Online`（Phase 5）、Save 孤儿 GC 完整版（Phase 4）与 Author 完整工作室（Phase 6）尚未实现，界面中的下载线路与账号入口保持置灰。详见[概念地图与能力边界](/concepts/#核心能力边界)与[大插件总表](/plugins/)。
- **四档扩展单元能力上限**：第三方**不能新增大插件或修改 `closed` 契约**。数据包只能写入 `public` registry；资源包只能按虚拟路径覆盖非安全 UI 资产；小插件只能在 `open` 实现位登记实现并只读调用服务；Mod 只能在 `open`/`trusted` 插槽产生可撤销写边。详见[四档扩展模型](/concepts/four-tiers)与[policy 与写边](/concepts/policy-and-writes)。
- **宿主 Capability（`caps:*`）边界与不移交原则**：网页版是功能基线，Tauri 仅补原生差异；两端当前仅开放 `caps:raw-bytes`（T3，可用）与 `caps:fs-read`（T2，可用），`caps:net-fetch`（T2）**当前不可用**。两端宿主**均不向扩展单元交出能力对象**（`createCap` 明确报错，能力仅作授权记录并由框架代隔离单元读取）。详见[网页与 Tauri 双端矩阵](/architecture/platform#能力与降级)。
- **内容中立与安全关键 UI 边界**：仓库不内置任何商业/第三方剧本、资源或旧版自动迁移脚本；`assets/sui/` 命名空间受硬门禁保护（越界即报 `GUARD_SECURE_UI_OVERRIDE` 拒绝），信任页、裁决界面与舞台合成器画面不开放换皮，皮肤 JSON 仅解释白名单样式属性、不执行行为脚本。
:::

::: warning 核心信任边界（Guard ≠ 通用代码沙箱）
Weftale 严格区分**同 Realm 声明准入约束**与**跨源/跨线程硬隔离边界**，拒绝用「通过准入检查」冒充代码沙箱：

- **同 Realm 边界（Kernel / 大插件 / 小插件 / Mod）**：除隔离运行的翻译器外，已获准挂载的代码单元运行在**同一个 JavaScript realm** 内。RPM、三态 `judge`、slot 白名单与写边裁剪负责机械核验「声明了什么、是否越权写边」，但**不提供同 realm 内的内存或原型链沙箱**；因此 `release` 构建强制代码单元具备有效 Ed25519 签名。详见[架构总览 · 同 realm 的实际边界](/architecture/#同-realm-的实际边界)。
- **独立源信任页与 TOFU 存储边界（Shell `5173` vs Trust `5174` / Tauri 独立源）**：信任裁决界面与发布者密钥/同意记录运行在独立源（浏览器跨源 IndexedDB 隔离 / Tauri 独立自定义协议源与握手建表），主界面与任何已挂载扩展均无法直接读写或静默篡改信任存储。详见[信任边界与签名](/concepts/trust)与[双端宿主与信任源隔离](/repo-guide/modules/host-and-trust)。
- **不可信输入隔离运行边界（不透明源 iframe + 专用 Worker + `acgcore` WASM）**：`translate:codec@1` 运行于 `sandbox="allow-scripts"`（无 `allow-same-origin`、CSP 禁网）的不透明源 iframe 与专用 Worker 中，**拿不到任何能力对象或文件句柄**，只能请求主页面按获准快照代读，并受墙钟（默认 30 分钟）、输入（1 GiB）、输出（1 GiB）三项预算硬约束。详见[隔离运行与沙箱边界](/architecture/isolation)。
- **构建期 RPM 焊死与宿主 Capability 边界**：60 秒启动期内完成 `rpm.json`（JCS + SHA-256）与根插件 `entryHash` 校验；Tauri 原生宿主启动握手核对 `buildId` 与 `manifestHash`，失配即关闭全部原生路由，`release` 构建不注册 9437 调试通道。详见[根插件名单（RPM）](/architecture/rpm)与[装载管线与 guard](/architecture/loader-guard)。
:::

## 快速上手演示

```bash
# 1. 安装依赖（Node.js 24.x + Rust 1.82+，含 wasm32-unknown-unknown 目标）
pnpm install --frozen-lockfile

# 2. 启动网页端双源开发服务（默认外壳 5173、独立信任页 5174；创作模式可用 pnpm run dev:editor）
pnpm run dev

# 3. 编译并以 Tauri 2 原生宿主启动（或执行 pnpm run build:web 构建网页产物）
pnpm tauri dev
```

完整安装依赖门禁、多模式命令与外部 target 细节请见[环境与依赖](/guide/requirements)与[安装、运行与构建](/guide/install)。

## 阶段实测进度（Phase 0–6）

::: info 阶段交付状态（网页端与 Tauri 宿主双端契约验收）
- **Phase 0（已完成）**：内核与契约底座（`Kernel`、`Platform`）
- **Phase 1（已完成）**：隔离翻译层与剧本播放（`Translate`、`ScriptPlay`、`Asset`、`Save`、`Text`、`Author`）
- **Phase 2（已完成）**：舞台演出与音频管线（`Stage`、`Audio`、`Asset`、`Text`、`ScriptPlay`）
- **Phase 3（实现中）**：玩法、内容与界面层（`Battle`、`Platform`、`Explore`、`Growth`、`Collection`、`Extra`）
- **Phase 4–6（未实现）**：进阶进度与平台适配（Phase 4）、在线与运营 `Online`（Phase 5）、完整创作工作室 `Author`（Phase 6）

完整交付范围与双端实测批次数据见[阶段总览](/phases/)与[当前状态与测试](/phases/status)。
:::

## 文档分层导航

::: tip 按照读者需求快速跳转
- **第一次接触项目**：从[快速开始](/guide/)读起，先在本机跑起 `5173` / `5174` 双源开发服，再查看[网页与 Tauri 双端矩阵](/architecture/platform)与[故障排查](/guide/troubleshooting)。
- **审阅能力边界与信任边界**：直接阅读[概念地图与能力边界](/concepts/)、[信任边界与签名](/concepts/trust)、[隔离运行与沙箱边界](/architecture/isolation)与[双端宿主与信任源隔离](/repo-guide/modules/host-and-trust)。
- **编写四档扩展包**：先读[四档扩展模型](/concepts/four-tiers)与[分发包与包结构](/concepts/packaging)，再查[剧本 IR](/concepts/ir)、[大插件契约总表](/plugins/)与[包清单](/reference/manifest)。
- **研读内核源码与版本演进**：从[架构总览](/architecture/)与[源码导读总览](/repo-guide/)进入，结合[单次真实启动走查](/repo-guide/walkthroughs/one-real-run)、[全仓代码地图](/repo-guide/code-map)与[更新记录](/project/changelog)定位实现。
:::
