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

站点是纯静态产物，与参考站相同的部署方式：

1. 在 CNB／本地执行 `npm run docs:build`；
2. 将 `docs-site/.vitepress/dist/` 直传 EdgeOne Makers（项目可命名为 `adv-framework-docs`，项目类型选「直接上传」）；
3. 在 Makers 控制台绑定自定义域名 `framework.madoka-realms.top`，开启 HTTPS。

若接入流水线，部署步骤的目录参数应指向 `docs-site/.vitepress/dist`。域名在 Makers 控制台绑定，站点自身不需要 `CNAME` 文件。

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
