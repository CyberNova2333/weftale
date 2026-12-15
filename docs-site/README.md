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

## 三栏目表层文档目录

`docs-site/` 聚焦安装运行、基础概念浅解与项目状态，不含底层内核原理、形式化接口字典或运行期内部参数；通用协议、Schema 与架构决策已迁移至独立规范仓库 `weftale-spec`（规范站入口：<https://docs.cbnv.me/weftale-spec/>）。

| 栏目 | 对应目录 | 核心内容 |
| :--- | :--- | :--- |
| **起步与运行** | `guide/`、`en/guide/` | 环境要求、安装与构建、首次运行、网页与 Tauri 双端支持矩阵、FAQ 与常见问题排错 |
| **核心概念浅解** | `concepts/`、`en/concepts/` | 概念总览、资源包与扩展单元、安全机制与签名信任、常用术语表，并链接至 `weftale-spec` 协议站 |
| **项目动态与说明** | `project/`、`en/project/` | 功能实现状态、版本变更记录、参与贡献、问题反馈、项目简介与双层文档结构说明及开源许可 |

- **双语对称路由**：中文站点（`/`）与英文站点（`/en/`）合计维护 36 个公开页面（各 18 页），全部页眉与侧边栏保持中英对照。
- **主题资源**：`.vitepress/theme/` 与 `public/brand/` 保留 VitePress 默认主题扩展配色、本地随附字体与项目标识资源，严格尊重系统 `prefers-reduced-motion`。

## 校验命令

```bash
node docs-site/tools/check-content.mjs
node docs-site/tools/check-links.mjs
pnpm --dir docs-site run docs:build
```

`check-content.mjs` 会递归检查页面引用的 Markdown，并拒绝缺失、循环、越界或泄露内部标记的引用；`check-links.mjs` 会校验全部站内链接与 VitePress 导航配置。表层文档的变更入口指向 `project/changelog.md` 与 `project/status.md`；`repo-docs/` 源码级工程导读保留在本仓库根目录，不直接嵌入表层文档站。

维护文档时务必遵守仓库内容与隐私边界：禁止写入未公开草稿内容、规则指纹索引、内部审计记录、私有端点或本机绝对路径；状态词统一限定为「已完成／测试中／实现中／未实现」。
