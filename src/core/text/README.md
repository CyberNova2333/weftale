# Text（文本与本地化）

依据设计文稿 §18 Text 与附录 D Q36／Q49／Q51／Q56／Q67（doc-v1.56.0）。契约见 [contract.ts](contract.ts)，契约版本 `text@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `text:view` | 服务 | `trusted` | `render(台词, 容器元素, { reveal?: { cps, signal? } })`：粗体为字重，语义色为设计系统同名色变量（`--accent` 等），`\n` 为换行；只写纯文本节点；同一容器先发后至的旧结果不覆盖新结果。带 `reveal` 时逐字显示，显示完毕或 `signal` 中止后兑现；`speed()`／`setSpeed(cps)` 读写逐字速度（每秒字数 0–120，0 即立即显示，缺省 40） |
| `i18n:runtime` | 服务 | `trusted` | `language()`、`setLanguage(tag)`、`subscribe(listener)`、`lookup("<ns>:<键>")`、`resolve(台词)`、`notices()` |
| `text:fonts` | registry | `public` | 数据包登记台词用字体，见下文 |
| `text:style` | 服务 | `trusted` | 只声明、不提供 |
| `text:resolve-style` | 机制插槽 | `public` | 只声明、不提供 |
| `text:compute-measure` | 机制插槽 | `trusted` | 只声明、不提供 |
| `text:on-advance`／`text:on-history-push` | 通知 | — | 只声明 |
| `text:shaper@1` | 实现位（single） | `public` | 内置条目 `builtin`：先排好全文，再按字素簇（`Intl.Segmenter`）逐字显示，不拆代理对与组合字符，排版宽度不随显示进度变化；插件条目卸载即回落内置 |
| `i18n:resolver@1` | 实现位（single） | `public` | 本期为空缺 |

## lang 表

- 位置：资源包 `assets/<ns>/lang/<语言标签>.json`，扁平「键 → 文本」；经 `asset:acquire` 取用。
- 初始语言取宿主报告的界面语言：经 `platform:host.language()` 取用（网页与 Tauri 宿主由 `navigator.language` 实现），核心层不直接读浏览器全局（附录 D Q83，R4）；章节子集字体同样经 `platform:host.fonts()` 装卸，宿主不支持即不取子集字体、只告警一次；查表按语言标签逐级去掉末尾子标签回退（`zh-Hans-CN` → `zh-Hans` → `zh`）。
- 查不到即原样显示 `<ns>:<键>`，记入 `notices()`，剧本照常推进。
- 收到 `asset:on-invalidate` 即释放命中的表，汉化包遮住原表后下次查表即生效。

## 台词的子集字体（Q67）

- 数据包在 `data/text/fonts/<ns>/<名>.json` 登记 `{ asset: "<虚拟路径>", languages?: [语言标签…] }`；没写 `languages` 即通用，写了按标签或其前缀匹配当前语言，取第一条匹配的。
- 该章第一次渲染台词时，从本章入口图出发、沿跨图出边收集可达各图的台词、说话人、选项与提示文本，按当前语言取词后去重，经 `asset:acquire(<asset>, { as: 'font', variant: { subset } })` 取得只含这些字符的子集字体并装入文档。
- 台词容器的字体族写成「子集字体, 原有字体族」，子集里没有的字由原有字体族补上。
- 同章同语言复用；换章或换语言即装入新的、撤下并释放旧的；不在章节里播放时不装。取用失败只告警，台词照常用原有字体族显示。

## 内置对话框

- 正文按 `text:view.speed()` 逐字显示；快进中立即显示。
- 逐字过程中第一下点击（或点舞台）显示全文，第二下才推进；自动模式在显示完毕后再计等待。

## 现状

- 以上均已实现；数据部分的用例在 Node 中通过，逐字显示与子集字体的用例在系统 Edge 中通过。
