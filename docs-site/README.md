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
