# Weftale 文档站

以 VitePress 构建的 **Weftale · 织叙** 文档站，线上发布域名为 <https://weftale.cbnv.me/>，由 GitHub Pages 托管。

## 本地开发与构建

```bash
cd docs-site
pnpm install --frozen-lockfile
pnpm run docs:dev        # http://localhost:5175
pnpm run docs:build      # 输出至 docs-site/.vitepress/dist/
pnpm run docs:preview    # 本地预览静态构建产物
```

框架本体开发服务器默认占用 `5173`（外壳）与 `5174`（信任页），文档站固定使用 `5175` 以免端口冲突。若从仓库根临时输出构建产物用于排查，请指定独立目录，例如：

```bash
pnpm --dir docs-site run docs:build -- --outDir /tmp/weftale-docs-preview
```

## 持续构建与发布

仓库的 `.github/workflows/docs.yml` 负责文档构建检查，`.github/workflows/docs-pages.yml` 负责静态部署：

- 推 `main` 且 `docs-site/**` 变更时自动执行构建与链路验证；
- Pages 工作流会保留 `public/CNAME`（`weftale.cbnv.me`）与 `.nojekyll` 并发布到 GitHub Pages。

## 主题与交互图表

- `.vitepress/theme/` 基于 VitePress 默认主题扩展项目配色、字体与插画昼夜开关，随站点本地分发 Anime.js 4.5.0 ESM 与 IBM Plex Sans / JetBrains Mono 字体（无外部 CDN 依赖），严格尊重系统 `prefers-reduced-motion` 并支持无 JS 回退渲染。
- `public/diagrams/` 存放 13 张独立交互式 HTML 架构图（RPM、装载管线、四档扩展、双端宿主、剧本 IR、战斗生命周期等），嵌入于概念、架构与插件页。

## 四阶段文档目录

| 阶段 | 对应目录 | 核心内容 |
| :--- | :--- | :--- |
| **1. 起步与部署** | `guide/`、`architecture/platform.md` | 环境依赖、安装运行、首次运行、网页/Tauri 双端矩阵、FAQ 与排错 |
| **2. 契约与扩展** | `concepts/`、`plugins/`、`reference/` | 四档模型、policy 与写边、插槽、信任、翻译层、剧本 IR、15+1 大插件接口与字典 |
| **3. 架构与内核原理** | `architecture/`、`repo-guide/` | 系统架构、RPM、装载管线、资源与隔离运行，以及通过 `@include` 嵌入的 `repo-docs/` Standard 工程导读 |
| **4. 版本变更与迁移** | `project/`、`phases/`、`reference/decisions.md` | 更新记录、架构决策摘要、Phase 0–6 路线与测试状态、参与贡献与许可 |

## 校验命令

```bash
node docs-site/tools/check-content.mjs
node docs-site/tools/check-links.mjs
pnpm --dir docs-site run docs:build
```

维护文档时务必遵守仓库内容与隐私边界：禁止写入未公开草稿内容、规则指纹索引、内部审计记录、私有端点或本机绝对路径；状态词统一限定为「已完成／测试中／实现中／未实现」。
