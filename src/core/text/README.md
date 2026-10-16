# Text（文本与本地化）

依据设计文稿 §18 Text 与附录 D Q36／Q49／Q51。契约见 [contract.ts](contract.ts)，契约版本 `text@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `text:view` | 服务 | `trusted` | `render(台词, 容器元素)`：粗体为字重，语义色为设计系统同名色变量（`--accent` 等），`\n` 为换行；只写纯文本节点；同一容器先发后至的旧结果不覆盖新结果 |
| `i18n:runtime` | 服务 | `trusted` | `language()`、`setLanguage(tag)`、`subscribe(listener)`、`lookup("<ns>:<键>")`、`resolve(台词)`、`notices()` |
| `text:style` | 服务 | `trusted` | Phase 1 只声明、不提供 |
| `text:resolve-style` | 机制插槽 | `public` | Phase 1 只声明、不提供 |
| `text:compute-measure` | 机制插槽 | `trusted` | Phase 1 只声明、不提供 |
| `text:on-advance`／`text:on-history-push` | 通知 | — | Phase 1 只声明 |
| `text:shaper@1`／`i18n:resolver@1` | 实现位（single） | `public` | Phase 2，本期为空缺 |

## lang 表

- 位置：资源包 `assets/<ns>/lang/<语言标签>.json`，扁平「键 → 文本」；经 `asset:acquire` 取用。
- 初始语言取宿主报告的界面语言（`navigator.language`）；查表按语言标签逐级去掉末尾子标签回退（`zh-Hans-CN` → `zh-Hans` → `zh`）。
- 查不到即原样显示 `<ns>:<键>`，记入 `notices()`，剧本照常推进。
- 收到 `asset:on-invalidate` 即释放命中的表，汉化包遮住原表后下次查表即生效。

## 现状

- `text:view` 与 `i18n:runtime` 最小版已实现；i18n 用例在 Node 与系统 Edge 中通过，`text:view` 用例在系统 Edge 中通过。
