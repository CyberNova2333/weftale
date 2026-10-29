# ADV Framework 文档站

以 VitePress 构建的项目文档站，目标域名为 **<https://framework.madoka-realms.top>**。

## 本地开发

```bash
cd docs-site
npm install
npm run docs:dev        # http://localhost:5175
```

框架本体的开发服务器占用 5173（外壳）与 5174（信任页），文档站固定使用 5175，避免端口冲突。

## 构建与预览

```bash
npm run docs:build      # 产物在 docs-site/.vitepress/dist/
npm run docs:preview    # 本地预览构建产物
```

构建会生成 `sitemap.xml`，其中的站点地址来自 `.vitepress/config.mts` 的 `sitemap.hostname`。

## 部署到 EdgeOne Makers

站点是纯静态产物，已接入 CNB 流水线，部署到 EdgeOne Makers 项目 `adv-framework-docs`。

| 项 | 值 |
| --- | --- |
| 项目名 | `adv-framework-docs` |
| Project ID | `makers-5hgcdme5oe03` |
| 项目类型 | 直接上传（Production 环境） |
| 预设域名 | `adv-framework-docs-kni7xuzs.edgeone.cool`（global 项目预设域名，不面向公网） |
| 自定义域名 | `framework.madoka-realms.top` |
| DNS 目标 | `framework.madoka-realms.top` CNAME `framework.madoka-realms.top.pages.dnsoe6.com.` |

流水线在仓库的 `.cnb.yml`：

- 推 `main` 且 `docs-site/**` 有改动时自动构建并部署；
- 也可在分支页点「部署文档站」手动触发；
- 「初始化 EdgeOne 项目」用于首次建项或换域名，幂等，不修改 DNS。

密钥仓库路径（保密仓库 `madoka-realms-keygens`）：

- `tauri-adv-framework/deploy.yml`：插件任务读取，声明 `allow_images`，供 `tencentcom/deploy-eopages` 使用；
- `tauri-adv-framework/domain.yml`：脚本任务读取，不声明 `allow_images`，供 `tools/ci/edgeone-domain.mjs` 使用。

两份文件里的 Token 是同一把 EdgeOne Pages API Token，必须分别保存。DNS 由仓库主在域名服务商处配置；站点自身不需要 `CNAME` 文件。

## 内容分层

| 目录 | 内容 |
| --- | --- |
| `guide/` | 快速开始、环境、安装运行、首次运行、FAQ、故障排查 |
| `concepts/` | 判据、四档模型、policy 与写边、插槽、信任、翻译层、剧本 IR、包结构 |
| `architecture/` | 大插件模型、RPM、装载与 guard、资源管线、孤儿数据、命名、双端矩阵、隔离 |
| `plugins/` | 11 个已实现大插件的接口参考与 5 个规划中大插件 |
| `phases/` | Phase 0–6 的交付范围与当前状态 |
| `reference/` | IR Schema、装载原因码、包清单、术语、架构决策摘要 |
| `project/` | 贡献、反馈、许可、更新记录、关于本站 |

## 内容维护约定

- 文档以 **框架代码与公开设计约定** 为准；设计文稿是开发者的最高指示，但它只在本机保留，**不随本站发布**。
- 本站不收录规则指纹索引、内部审计记录、运行时端点或服务器配置。
- 文档、注释与提交正文一律使用中文；代码标识符保持英文。
- 涉及实现状态时只使用「已完成／测试中／实现中／未实现」，且「已完成」指网页与宿主两端的契约测试都通过。
- 不点名任何具体的外部游戏内容；统一使用「输入源」「翻译层」「数据包」「资源包」等中性说法。


## 增量维护基线

每次写文档前先读取 `.vitepress/content-baseline.json`。`reviewedThrough` 是上次逐项核对完成的代码提交，不是最近一次构建日期，也不是任意一个文档提交。首次建立台账前，已按站点最后内容提交重建范围。

1. 核对 `git status --short` 与当前 `HEAD`，再用 `git merge-base --is-ancestor <旧基线> HEAD` 确认历史连续。旧基线缺失或历史被改写时，先重建证据，不猜测起点。
2. 固定本轮目标提交，逐条检查 `git log --reverse <旧基线>..<目标>` 与 `git diff <旧基线>..<目标>`；提交标题只用来定位，接口与状态须再查目标提交的代码、契约和测试记录。
3. 设计文稿、设计草稿及界面稿在本机核对；版本、哈希、快照和待核对问题只保存在工作区根的 `.docs-maintenance/`，不进仓库或站点。工作区的 `tools/check-docs-baseline.py` 可只读列出提交、工作树与设计文件差异；该脚本不会生成文案或发布站点。
4. 未提交修改单列待核对；文件修改时间不能代替提交证据。相同改动已写入公开记录时只修正说明，不重复追加。旧测试记录保留日期与适用范围，不当成本轮重跑。
5. 更新所有受影响的指南、插件、参考、阶段与更新记录，执行文档构建、链接和内容卫生检查；全部通过后才推进 `reviewedThrough`。中断或失败保留旧基线。
6. 发布前再次核对 `HEAD`、设计文件与工作树。维护期间新增的提交另起增量轮次，不静默纳入已审范围；只提交文档文件，不捎带其他工作。
7. 内容基线与部署记录分开：本机台账分别保存文档提交、流水线结果、线上内容核对与浏览器验证。流水线整体显示成功但部署阶段跳过时，不记作已发布。

浏览器页面实测和兼容性测试统一使用 Playwright（用户于 2026-10-19 更新约定）。保留既有回归脚本；页面实测、框架回归、HTTP 内容检查和静态构建分别记录，不能互相代替。

## 源码指南接入

`repo-guide/` 是对根 `repo-docs/` 的 VitePress include 包装，正文只在根指南维护，内部阅读路径保持相同目录层级。导航按阅读路径、启动流程、代码地图、源码证据、质量复核、同步记录排列；不会把本机设计文稿或原始源码复制到站点。

从仓库根验证时，把输出定到独立绝对目录，避免替换正在预览的 .vitepress/dist：

```sh
npm --prefix docs-site run docs:build -- --outDir D:/Projects/CyberNova2333/temp/repo-maintenance-20261029/sites/tauri-adv-framework
```

其他克隆替换为自己的临时目录。新指南范围仅为公开启动链；本次不推进既有 content-baseline.json，不表示已逐条完成整站历史或双端实现验收。文档构建和部署分开记录。
