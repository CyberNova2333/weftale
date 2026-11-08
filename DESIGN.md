---
version: 2.0.0
name: Weftale Primer Tactile Design System
description: 面向交互式叙事独立客户端（App Shell）与零信任安全审计界面（Trust UI）的 Primer 质感设计系统规范。将 GitHub Primer 功能原语与电影级叙事出版物物理质感深度融合，强制执行四级画布分层、1px 语义结构边框、物理微拟物斜角高光、微拟物压槽按键与物理触觉按压反馈。
colors:
  primary: '#0969da'
  accent-fg: '#0969da'
  accent-emphasis: '#0969da'
  accent-subtle: '#ddf4ff'
  accent-dark-fg: '#388bfd'
  canvas-default: '#ffffff'
  canvas-overlay: '#ffffff'
  canvas-inset: '#edf2f8'
  canvas-subtle: '#f8fafd'
  canvas-dark-default: '#0e1422'
  canvas-dark-overlay: '#131b2e'
  canvas-dark-inset: '#060910'
  canvas-dark-subtle: '#19233a'
  fg-default: '#19212c'
  fg-muted: '#4f5f74'
  fg-subtle: '#6b7d94'
  fg-on-emphasis: '#ffffff'
  fg-dark-default: '#f1f5fa'
  fg-dark-muted: '#9eb1ce'
  border-default: '#d2dae5'
  border-muted: '#e2e8f0'
  border-strong: '#9cb0c6'
  border-dark-default: '#24324c'
  border-dark-muted: '#18233a'
  border-dark-strong: '#384c70'
  success-fg: '#1a7f37'
  success-subtle: '#e6f9ed'
  success-dark-fg: '#3fb950'
  danger-fg: '#cf222e'
  danger-subtle: '#ffebe9'
  danger-dark-fg: '#f85149'
  warning-fg: '#9a6700'
  warning-subtle: '#fff8c5'
  warning-dark-fg: '#d29922'
typography:
  body-md:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', 'IBM Plex Sans', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0px
  body-narrative:
    fontFamily: "'Noto Serif SC', 'Songti SC', Georgia, -apple-system, serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.75
    letterSpacing: 0.01em
  heading-page:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', 'IBM Plex Sans', sans-serif"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.2px
  code-mono:
    fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: 0px
rounded:
  none: 0px
  sm: 3px
  md: 6px
  lg: 8px
  pill: 9999px
spacing:
  none: 0px
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 24px
  xl: 32px
components:
  narrative-card:
    backgroundColor: '{colors.canvas-default}'
    textColor: '{colors.fg-default}'
    typography: '{typography.body-narrative}'
    rounded: '{rounded.lg}'
    padding: '{spacing.lg}'
  app-shell:
    backgroundColor: '{colors.canvas-inset}'
    textColor: '{colors.fg-default}'
    typography: '{typography.body-md}'
    rounded: '{rounded.none}'
    padding: '{spacing.none}'
  trust-dialog:
    backgroundColor: '{colors.canvas-default}'
    textColor: '{colors.fg-default}'
    typography: '{typography.body-md}'
    rounded: '{rounded.lg}'
    padding: '{spacing.lg}'
  btn-tactile:
    backgroundColor: '{colors.canvas-default}'
    textColor: '{colors.fg-default}'
    typography: '{typography.body-md}'
    rounded: '{rounded.md}'
    padding: '{spacing.xs}'
---

# Weftale 质感设计系统规范 (`DESIGN.md`)

本文档是 **Weftale（织叙）** 的设计系统规范。项目基于 GitHub Primer 功能主义设计原语，深度融合**电影级叙事出版物物理质感（Cinematic Narrative Materiality）**与**零信任密码学审计视觉（Zero-Trust Cryptographic Rigor）**，构建具备实体质感与触觉按压反馈的双源独立客户端体系。

---

## 1. 核心设计哲学与物理质感

### 1.1 双源隔离架构的视觉角色
- **叙事舞台外壳（App Shell · `:5173`）**：
  - **温润叙事底衬**：浅色模式下采用淡青米白双层微径向光晕（`#e6effa` → `#edf2f8`），深色模式采用深空琉璃底衬（`#111a2e` → `#080c15`），消除纯冷黑的刺目眩光。
  - **羊皮纸正文卡片（`.card`）**：采用 `8px` 黄金倒角，表面施加微拟物定向顶边微光（`inset 0 1px 0 rgba(255, 255, 255, 0.95)`），伴随大面积环境柔光（`0 12px 36px rgba(15, 23, 42, 0.08)`）。
  - **分支抉择立体卡片（`.choice-btn`）**：具备清晰物理微边框、悬停微浮起（`translateY(-0.5px)`）与下按内陷触感。
- **零信任安全审计域（Trust UI · `:5174`）**：
  - **冷轧金属机箱与防伪印章**：物理悬浮窗口（`max-width: 680px`），采用多层环境阴影与冷轧金属边框（`1px solid var(--line-strong)`）。
  - **密码学 Diff 凭证**：新增权限使用实心绿盾胶囊（`#dafbe1` / `#1a7f37`），移除权限使用警戒红盾（`#ffebe9` / `#cf222e`），辅以等宽 SHA-256 校验码激光刻蚀压印感。

### 1.2 物理按压反馈（Tactile Kinematics）
所有交互控件（`.btn`、`.capsule`、`.slot`、`.choice-btn`、`.sui-btn`）严格遵循三段式力学交互契约：
1. **静止态（Resting）**：底面受 `0 1px 2px rgba(15, 23, 42, 0.05)` 环境承托，顶边带 `inset 0 1px 0 rgba(255, 255, 255, 0.95)` 定向微高光。
2. **悬停态（Hover）**：向光源微升 `translateY(-0.5px)`，阴影扩散为中度环境光（`var(--shadow-md)`）。
3. **按下态（Active）**：微缩内陷 `transform: translateY(0.5px) scale(0.985)`，投影坍缩为内部实体压槽阴影 `box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.18)`，提供清晰的物理微动开关触感。

---

## 2. 调色板与语义 Token

### 2.1 画布背景分层（Canvas Hierarchy）
| 语义令牌 | Light Hex | Dark Hex | 物理实体映射 |
| :--- | :--- | :--- | :--- |
| `canvas.inset` | `#edf2f8` | `#060910` | 舞台底层基座、等宽代码块内凹槽 |
| `canvas.default` | `#ffffff` | `#0e1422` | 叙事主卡片（`.card`）、审计主视窗（`.trust-card`） |
| `canvas.subtle` | `#f8fafd` | `#19233a` | 状态胶囊（`.capsule`）、存档卡片槽位（`.slot`）、次级按钮 |
| `canvas.overlay` | `#ffffff` | `#131b2e` | 模态抽屉（Modal）、设置抽屉（Drawer）、弹出悬浮菜单 |

### 2.2 前景与语义描边
| 语义令牌 | Light Hex | Dark Hex | 适用场景 |
| :--- | :--- | :--- | :--- |
| `fg.default` | `#19212c` | `#f1f5fa` | 叙事正文、大标题、主要交互文本 |
| `fg.muted` | `#4f5f74` | `#9eb1ce` | 状态胶囊键名、时间戳、辅助说明 |
| `fg.subtle` | `#6b7d94` | `#7489a7` | 存档编号、哈希前缀、禁用文本 |
| `border.default` | `#d2dae5` | `#24324c` | 容器物理边框（1px solid） |
| `border.strong` | `#9cb0c6` | `#384c70` | 按钮实体边框、模态窗口高对比边框 |
| `accent.fg` | `#0564dc` | `#388bfd` | 主交互色、选中分支指示光、2px 焦点环 |

---

## 3. 字体栈与长文排版

- **UI 字体栈（`--font-shell`）**：`-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', 'IBM Plex Sans', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif`
- **叙事长文正文字体（`--font-narrative`）**：`'Noto Serif SC', 'Songti SC', Georgia, -apple-system, serif`，正文行高固定为舒适出版级的 `1.75`，字间距 `0.01em`。
- **等宽数据字体（`--font-mono`）**：`ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`，用于存档槽位编号与 SHA-256 哈希校验。

---

## 4. 严格契约与工程约束

1. **`data-skin` 覆盖率契约**：在 App Shell 中，任何未挂载 `data-skin` 属性的 DOM 节点（如 `.topbar`、`.footer`、`.phase`、`.dock`）必须保持完全透明与零边框；所有物理材质仅附加于有标记的实体容器上，确保创作者自定义皮肤引擎完整接管。
2. **44px 交互安全边界**：移动端触控按钮与胶囊（`.capsule`、`.btn`）通过伪元素 `::before` 拓展最小 `44px` 触控热区。
3. **动效降级支持**：严格遵循 `@media (prefers-reduced-motion: reduce)`，禁用所有位移缩放动效，退化为无延时色彩渐变。
