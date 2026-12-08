# 双源体验与公开文档发布运维

`CyberNova2333/weftale` 现为公开仓库。文档快照、常规质量门禁与双源网页体验站已彻底解耦：

1. **常规检查（`.github/workflows/ci.yml`）**：在 Pull Request 与非文档向的 `main` 推送时自动执行 `pnpm run typecheck`、Vitest 全量节点/Web 契约测试及 `test/host/pages-preview-test.py`。
2. **文档快照（`.github/workflows/docs-pages.yml`）**：在文档或轻量流程配置变更推送到 `main` 时调用中央 `CyberNova2333/cybernova-docs` 的标准 `build-snapshot.yml`，将文档快照直接发布到本仓 `docs-snapshots` 预发布并通过短期 App Token 通知中央文档站（不再依赖 `weftale.cbnv.me` 中转）。
3. **双源预览站（`.github/workflows/preview-pages.yml`）**：由人工从 `main` 手动触发，**零预览 Release、零源码 ZIP 堆积、零中转部署**。

## 网页预览发布顺序

1. **构建与固定日期**：生成 UTC 日期 `BUILD_DATE`（传入 `ADV_BUILD_DATE`），确保同日同提交在任何浅克隆构建机上的 `buildId`（`YYYY.MM.DD-<8位提交哈希>`）与产物内容哈希完全确定。组装单版本 `main` 站点（包含 `/offline-app/<hash>/`、`/experience-release.json` 及指向公开 GitHub 提交树与归档、附带四份本地原许可文件的 `/corresponding-source/`）。
2. **独立信任源直接确定性构建**：`promote-trust` 读取 `trust.weftale.cbnv.me/release-receipt.json`；若尚未同步到本次 `trustReceiptSha256`，通过限定到 `PREVIEW_TRUST_REPOSITORY`（`CyberNova2333/trust-weftale`）的短期 `actions: write` 令牌派发其 `preview-pages.yml`，传入 `source_commit`、`build_date`、`trust_version` 与 `receipt_sha256`。`trust-weftale` 直接检出公开 `CyberNova2333/weftale` 指定提交确定性构建 `node build/pages-stage.mjs --trust-only`，核对 `receipt_sha256` 完全一致后部署到 `https://trust.weftale.cbnv.me`。
3. **部署主站与收敛核对**：部署前再次核对 `trust.weftale.cbnv.me/release-receipt.json`，随后一次原子部署主站到 `https://weftale.cbnv.me`。
4. **公网三引擎验收**：等待 `/experience-release.json` 收敛后，并发在 Chromium、Firefox、WebKit 中从首页主视觉进入 Runtime（含原创示例剧情交互）与 Editor，并核验双源隔离响应头与精确版本。随时可通过 `.github/workflows/pages-live-verification.yml` 对当前公网站点执行只读重验。

## 浏览器资源准备排查

准备页分别显示应用和独立信任源的已校验字节数、完整文件数与当前阶段；双源全部完成校验后方进入应用。若准备页提示下载失败或完整性校验未通过，可点击页面重试或刷新入口获取当前线上最新版本。
