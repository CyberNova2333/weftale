---
layout: page
sidebar: false
title: API 与组件参考
description: Weftale 16 个根插件名单（RPM）、插槽与 Mod 写边、pack.json 与 guard 七段裁决、隔离翻译 Codec 及剧本 IR v1 交互式契约参考（APIFox 风格视图）。
---

<script setup lang="ts">
import { apiSpecZh } from '../.vitepress/data/api-spec'
</script>

<ApiExplorer :spec="apiSpecZh">

### 构建期冻结根插件名单 (`rpm.json` / `defineContract`) {#rpm-root-plugins}

`runtime` 锁定 15 个根插件，`editor` 加入 `author@1` 共 16 个（全部 16 个大插件已落地）；60 秒启动期内完成 `manifestHash` 与 `entryHash` 校验。

### 宿主 Capability 权限与不移交契约 (`caps:*`) {#rpm-caps-model}

双端提供 `caps:raw-bytes`（T3）与 `caps:fs-read`（T2），`caps:net-fetch` 当前不可用；宿主绝不直接移交底层能力句柄。

### 四类扩展位、Policy 分级与 Mod 写边 (`writes` / `registers`) {#slots-policy-writes}

涵盖 `mechanismSlots`（`before`/`after`/`replace`）、`notifySlots`、`implSlots` 与 `registries`；写边须在 `targets` 覆盖下经 `#postCheck` 核实。

### 隔离翻译层与格式编解码器 (`translate@1` / `translate:codec@1`) {#plugin-translate-codec}

所有外部格式规则与 `translate:codec@1` 都在独立 Worker 与 `acgcore` 中运行，不直接运行在主 realm。

### 单元清单与签名规范 (`pack.json` / `signature.json`) {#schema-pack-manifest}

限制根目录仅含 `pack.json`、`signature.json` 与 `data/`、`assets/`、`code/`，拒绝 `assets/sui/` 覆写及混合数据与资源。面向支持后量子验签的客户端发布时，用 `ml-dsa-65` 签署 JCS 规范化的完整 `pack.json`。离线托底可用 `slh-dsa-sha2-192s`。[签名文件与发布命令](/reference/manifest#签名文件)。

### 七段装载管线与无状态 guard judge (`judge`) {#guard-judge-pipeline}

在根启动与扩展装载的准入阶段执行纯函数三态裁决（`allow` / `pending` / `reject`）；等待用户答复后重读信任快照并重新裁决，release 下禁止未签名代码单元。运行期服务方法另受方法级调用策略检查。

### 中立剧本图 IR v1 Schema (`script:graphs`) {#schema-script-ir-v1}

格式中立的节点线性指令流（`body`）与拓扑迁移边（`edges`）模型，支持 `core:say`、`core:choice`、`core:cast` 等标准指令。

### 双端同构宿主与独立源信任边界 (`5173` / `5174` / Tauri) {#host-dual-origin-trust}

浏览器拆分外壳源与独立信任源，Tauri 使用独立协议源与 `64 MiB` 分块文件校验守卫。

</ApiExplorer>
