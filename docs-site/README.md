# Weftale 文档站

以 VitePress 构建的 **Weftale · 织叙** 文档站，正式文档入口为 <https://docs.cbnv.me/weftale/>，由中央 GitHub Pages 统一发布；现有独立 Pages 暂时保留为公开编译产物的移交通道。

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

`.github/workflows/docs-pages.yml` 在 PR 或推送到 `main` 涉及 `docs-site/**`、`repo-docs/**` 或工作流文件本身时触发，也支持手动运行。构建后，工作流核对产物根目录的 `index.html`，创建 `.nojekyll`，并在 `docs-site/public/CNAME` 存在时将它复制到产物根目录。

PR 只运行构建检查。推送到 `main` 或在 `main` 上手动运行时，构建成功后会上传产物并部署到 GitHub Pages。手动运行时勾选 `skip_deploy`，或选择其他分支，只运行构建检查。

正式发布另以 `/weftale/` 为基路径隔离构建公开文档快照，保留必要的许可通知。仅将已编译的归档与摘要清单移交到独立 Pages 的专用路径；部署完成后，独立任务以专用 App 短期令牌主动触发中央聚合并确认线上回执。中央不读取私有源码，PR 不发布快照、不使用通知凭据。改作 Demo 前须先迁移移交通道。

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

维护文档时务必遵守仓库内容与隐私边界：禁止写入未公开草稿内容、规则指纹索引、内部审计记录、私有端点或本机绝对路径；状态词统一限定为「已完成／测试中／实现中／未实现」。
