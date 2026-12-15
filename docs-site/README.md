# Weftale 文档站

以 VitePress 构建的 **Weftale · 织叙** 文档站，正式文档入口为 <https://docs.cbnv.me/weftale/>，由中央 GitHub Pages 统一发布；本仓 `docs-snapshots` 预发布负责递交经核验的公开编译文档快照，`weftale.cbnv.me` 承担解耦后的公开网页预览与对应源码说明。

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
pnpm --dir docs-site run docs:build --outDir /tmp/weftale-docs-preview
```

## 持续构建与发布

`.github/workflows/docs-pages.yml` 复用统一只读文档构建流程，推送到 `main` 涉及文档、工程导读、许可或工作流时触发，也支持手动运行。PR、非 `main` 分支手动运行或勾选 `skip_deploy` 仅构建检查，不发布或通知中央站。

正式发布仅构建一次 `/weftale/` 基路径的隔离公开快照，保留必要的许可通知，由中央工作流将归档发布至本仓 `docs-snapshots` 预发布并通过短期 App Token 通知中央文档站汇总部署。中央聚合仅消费经过校验的编译文档快照；公开网页体验预览则完全解耦并由 `.github/workflows/preview-pages.yml` 与 `build/pages-preview.py` 从 `main` 确定性构建部署，参见[双源体验发布运维](../build/pages-publication.md)。

## 增量维护基线

核对范围从 `.vitepress/content-baseline.json` 的 `reviewedThrough` 开始。将该值代入 `git merge-base --is-ancestor <reviewedThrough> HEAD`。若旧提交找不到，或它不在当前分支的历史中，按具体条目核查已提交源码、测试和双语页面，记录本轮实际核验范围。只有完整区间通过内容、链接与构建检查后才推进全站基线。发布结果单独记录。

## 主题与交互图表

- `.vitepress/theme/` 基于 VitePress 默认主题扩展项目配色、字体与插画昼夜开关，随站点本地分发 Anime.js 4.5.0 ESM 与 IBM Plex Sans / JetBrains Mono 字体（无外部 CDN 依赖），严格尊重系统 `prefers-reduced-motion` 并支持无 JS 回退渲染。
- `public/diagrams/` 存放 13 张独立交互式 HTML 架构图（RPM、装载管线、四档扩展、双端宿主、剧本 IR、战斗生命周期等），嵌入于概念、架构与插件页。

## 四阶段文档目录

| 阶段 | 对应目录 | 核心内容 |
| :--- | :--- | :--- |
| **起步与部署** | `guide/`、`architecture/platform.md` | 环境依赖、安装运行、首次运行、网页/Tauri 双端矩阵、FAQ 与排错 |
| **契约与扩展** | `concepts/`、`plugins/`、`reference/` | 四档模型、policy 与写边、插槽、信任、翻译层、剧本 IR、15+1 大插件接口与字典 |
| **架构与内核原理** | `architecture/`、`repo-guide/` | 系统架构、RPM、装载管线、资源与隔离运行，以及通过 `@include` 嵌入的 `repo-docs/` Standard 工程导读 |
| **版本变更与迁移** | `project/`、`phases/`、`reference/decisions.md` | 更新记录、架构决策摘要、Phase 0–6 路线与测试状态、参与贡献与许可 |

## 校验命令

```bash
node docs-site/tools/check-content.mjs
node docs-site/tools/check-links.mjs
pnpm --dir docs-site run docs:build
```

`check-content.mjs` 会递归检查页面实际引用的 Markdown，并拒绝缺失、循环、越界或泄露内部标记的引用。公开工程导读的变更入口指向站内项目更新和阶段状态；`repo-docs/change-log.md` 继续保留本地维护过程，但不直接嵌入公开页面。

维护文档时务必遵守仓库内容与隐私边界：禁止写入未公开草稿内容、规则指纹索引、内部审计记录、私有端点或本机绝对路径；状态词统一限定为「已完成／测试中／实现中／未实现」。
