# 设计系统灵感与指南：Weftale

## 1. 视觉主题与氛围

Weftale 是具备双源隔离架构（App Shell + Trust UI 独立验证域）的交互式叙事运行时与创作者验证引擎。其视觉语言与 CloudForge 同属 **GitHub Primer 功能主义设计体系**，同时兼顾「创作者可换肤运行时壳层（App Shell）」与「零信任安全审计界面（Trust UI）」的双重职责。

整体设计摒弃浮夸的网页拟物装饰、厚重模糊阴影与廉价的半透明渐变，采用 Primer 的四级画布层次（`canvas.inset`、`canvas.default`、`canvas.subtle`、`canvas.muted`）、`1px solid` 结构化边框与 `6px` 标准圆角，构建出既严谨可靠又具备出版级阅读质感的双界面体系。

**核心特征：**
- **双源同系、职责分明**：
  - **App Shell（`:5173` 叙事壳层）**：默认提供清爽的 Primer 浅色/深色主题，承载章节目录、叙事正文卡片、分支选项、状态胶囊（State Capsules）与存读档槽位（Save Slots），并严格遵守 `data-skin` 皮肤覆盖契约。
  - **Trust UI（`:5174` 信任与审计源）**：采用与 GitHub Pull Request Diff / OAuth 授权页一致的高可信度 Primer 审查界面，清晰展示导入包哈希摘要、权限变更 Diff（新增绿 `#dafbe1` / 移除红 `#ffebe9`）与确认操作。
- **严格的 `data-skin` 视觉边界契约**：在 App Shell 中，凡是具有非零边框或非透明背景的视觉容器（`.card`、`.capsule`、`.slot`、`.btn`、`.modal`、`.home-chapter`、`.home-card`、`.cs-group`、`.home-empty`、`.cs-impl-screen`）均显式绑定 `data-skin` 属性；纯结构布局包装器（`.topbar`、`.footer`、`.phase`、`.dock`）保持透明无边框，确保创作者自定义皮肤引擎可完整接管视觉层。

---

## 2. 调色板与色彩角色

Weftale 完整对齐 GitHub Primer 的浅色（Light）与深色（Dark）功能性语义令牌：

### 画布背景（Canvas）
- **默认画布（`canvas.default`）**：浅色 `#ffffff` · 深色 `#0d1117` —— 叙事主卡片（`.card`）、模态框（`.modal`）、章节卡片（`.home-chapter`）与审计主容器背景
- **内嵌画布（`canvas.inset`）**：浅色 `#f6f8fa` · 深色 `#010409` —— 页面全局底层背景（`body`）与代码/哈希内嵌区
- **柔和画布（`canvas.subtle`）**：浅色 `#f6f8fa` · 深色 `#161b22` —— 状态胶囊（`.capsule`）、存档槽位（`.slot`）、次级信息卡（`.home-card`）与默认按钮背景
- **静音画布（`canvas.muted`）**：浅色 `#eaeef2` · 深色 `#21262d` —— 按钮悬停背景与分割块底色

### 文本前景（Foreground）
- **主文本（`fg.default`）**：浅色 `#1f2328` · 深色 `#f0f6fc` —— 叙事正文、章节标题、模态框标题与审计项名称
- **次级文本（`fg.muted`）**：浅色 `#57606a` · 深色 `#8b949e` —— 状态胶囊标签、存档时间戳、章节副标题与审计说明
- **弱化文本（`fg.subtle`）**：浅色 `#6e7781` · 深色 `#6e7681` —— 槽位编号、哈希前缀与空状态提示
- **强调面文本（`fg.onEmphasis`）**：`#ffffff` —— 主按钮与高优先级徽章文字

### 交互与品牌主色（Accent / Primary）
- **主交互蓝（`accent.fg`）**：浅色 `#0969da` · 深色 `#2f81f7` —— 选中分支边框、激活标签、链接与焦点环
- **主按钮实心蓝（`accent.emphasis`）**：浅色 `#0969da` · 深色 `#1f6feb` —— 主确认按钮（`.btn.primary`）、继续游戏主操作
- **主按钮悬停（`accent.hover`）**：浅色 `#0860ca` · 深色 `#388bfd`
- **主色柔和背景（`accent.subtle`）**：浅色 `#ddf4ff` · 深色 `rgba(56, 139, 253, 0.15)` —— 激活槽位或高亮选项底色

### 语义与审计 Diff 角色（Semantic & Trust Diff Roles）
- **安全通过 / 权限新增（Success / Diff Added）**：
  - 文本：浅色 `#1a7f37` · 深色 `#3fb950`
  - 背景：浅色 `#dafbe1` · 深色 `rgba(46, 160, 67, 0.15)`
  - 边框：浅色 `rgba(74, 194, 107, 0.4)` · 深色 `rgba(46, 160, 67, 0.4)`
- **注意警告 / 变更提醒（Attention / Warning）**：
  - 文本：浅色 `#9a6700` · 深色 `#d29922`
  - 背景：浅色 `#fff8c5` · 深色 `rgba(187, 128, 9, 0.15)`
  - 边框：浅色 `rgba(212, 167, 44, 0.4)` · 深色 `rgba(187, 128, 9, 0.4)`
- **高危操作 / 权限移除或异常（Danger / Diff Removed）**：
  - 文本：浅色 `#cf222e` · 深色 `#f85149`
  - 背景：浅色 `#ffebe9` · 深色 `rgba(248, 81, 73, 0.15)`
  - 边框：浅色 `rgba(255, 129, 130, 0.4)` · 深色 `rgba(248, 81, 73, 0.4)`

### 边框（Borders）
- **默认结构边框（`border.default`）**：浅色 `#d0d7de` · 深色 `#30363d` —— 所有 `data-skin` 实体容器与 Trust UI `Box` 的 `1px solid` 边框
- **柔和分隔线（`border.muted`）**：浅色 `#d8dee4` · 深色 `#21262d` —— Trust UI 列表项内部细分隔线

---

## 3. 排版与字阶体系

### 字体栈（Font Stack）
- **UI 与审计界面无衬线字体（`--font-sans`）**：
  ```css
  -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif
  ```
- **叙事正文排版字体（`--font-narrative`）**：
  支持无衬线与高可读性衬线切换，行高 `1.7`，保证长篇交互叙事的舒适阅读节奏。
- **等宽字体（`--font-mono`）**：
  ```css
  ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace
  ```
  用于存档槽位编号、SHA-256 校验摘要、快照版本与 Trust UI 审计字段。

### 字阶与行高规范（Type Scale）
| 角色 | 字号 | 行高 | 字重 | 典型场景 |
| :--- | :--- | :--- | :--- | :--- |
| **页面/模态框大标题** | `20px` (`1.25rem`) | `1.3` | `600` | 书架标题、模态框标题、Trust UI 审计主标题 |
| **叙事正文（Narrative Passage）** | `16px` (`1rem`) | `1.7` | `400` | `.passage` 叙事段落文本 |
| **章节与分组标题** | `16px` (`1rem`) | `1.4` | `600` | `.home-chapter` 标题、`.cs-group` 标题 |
| **标准 UI 控件与分支选项** | `14px` (`0.875rem`) | `1.5` | `400` / `500` | `.btn` 按钮、分支选择项、存档槽位信息、审计详情 |
| **状态胶囊与技术元数据** | `12px` (`0.75rem`) | `1.4` | `500` / `600` | `.capsule` 键值、SHA 指纹、时间戳 |

---

## 4. 布局、空间与契约架构

- **基准间距单位**：`8px` 空间步进（`4px`、`8px`、`12px`、`16px`、`24px`、`32px`）。
- **App Shell 布局（`src/shell/`）**：
  - 居中单栏工作区，最大宽度 `960px`，四周内边距 `24px`。
  - 顶部栏（`.topbar`）与底部栏（`.footer`）作为无边框透明结构骨架，内部排列状态胶囊（`.capsule`）与操作按钮（`.btn`）。
  - 主叙事区（`.card`）采用 Primer `Box` 造型：`background: var(--canvas-default)`，`border: 1px solid var(--border-default)`，`border-radius: 6px`，内边距 `24px`。
- **Trust UI 布局（`src/trust/`）**：
  - 居中审计面板，最大宽度 `680px`，采用与 GitHub 授权/安全审查一致的 `Box` 结构，包含摘要头、Diff 对比表与底部显式操作区。

---

## 5. 核心组件规范与工程约束

### 5.1 皮肤覆盖率契约（Skin Coverage Invariant）
Weftale 拥有严格的自动化测试（`test/ui/skin-coverage.test.ts` 与 `test/ui/skin-hit-area.test.ts`）：
1. **视觉属性隔离**：在 App Shell 中，任何没有 `data-skin` 属性的 DOM 节点（如 `body` 之外的 `.shell`、`.topbar`、`.footer`、`.phase`、`.dock`、`.modal-head`、`.modal-foot`、`.cs-group-head`）**严禁**设置非零 `border`、`background-color` 或 `background-image`。
2. **标准 `data-skin` 组件样式**：所有边框（`1px solid var(--border-default)`）、圆角（`6px`）与画布背景色（`var(--canvas-default)` / `var(--canvas-subtle)`）必须且只能施加在具有 `data-skin` 的注册组件上。
3. **点击热区保障**：交互按钮（`.btn`、`.choice-btn`、`.slot`）必须保持至少 `32px` 的可点击高度与清晰的盒模型边界。

### 5.2 按钮与分支选项（Buttons & Choices）
- **默认按钮（`.btn`）**：最小高度 `32px`，`padding: 5px 12px`，`border-radius: 6px`，`background: var(--canvas-subtle)`，`border: 1px solid var(--border-default)`，`color: var(--fg-default)`，`font-size: 14px`，`font-weight: 500`。
- **主按钮（`.btn.primary`）**：`background: var(--accent-emphasis)`，`border-color: rgba(240, 246, 252, 0.1)`，`color: #ffffff`。
- **危险按钮（`.btn.danger`）**：`background: var(--canvas-subtle)`，`color: var(--danger-fg)`，悬停切换为实心红 `var(--danger-emphasis)` 与白色文字。
- **叙事分支按钮（`.choice-btn`）**：全宽左对齐，内边距 `10px 14px`，悬停时边框变为 `var(--accent-fg)` 并呈现柔和蓝底 `var(--accent-subtle)`。

### 5.3 状态胶囊与存档槽位（Capsules & Save Slots）
- **状态胶囊（`.capsule`）**：`border-radius: 9999px`，`padding: 3px 10px`，`background: var(--canvas-subtle)`，`border: 1px solid var(--border-default)`，`font-size: 12px`，数值采用 `tabular-nums`。
- **存档槽位（`.slot`）**：`border-radius: 6px`，`padding: 12px 16px`，`background: var(--canvas-subtle)`，`border: 1px solid var(--border-default)`，清晰展示槽位编号、章节名与保存时间。
