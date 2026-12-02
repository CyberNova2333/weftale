# ScriptPlay（剧本播放）

依据设计文稿 §12、§18 ScriptPlay、TBD 9／11 与附录 D Q36／Q46／Q50／Q55／Q56／Q58／Q64／Q65。契约见 [contract.ts](contract.ts)，契约版本 `scriptplay@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `script:vm` | 服务 | `trusted` | `start(图 ID, 种子?)`、`play()`、`stop()`、`snapshot()`、`restore(快照)`、`notices()`；给了种子即新开一局 |
| `script:flow` | 服务 | `trusted` | `chapters()` 按插入点排序并标出 `requires` 是否成立；`hidden()` 列出锚点缺失而暂不出现的章节；`play(章节 ID)` 一章播完自动接下一章；`resume()` 从恢复的位置继续 |
| `state:flags` | 服务 | `trusted` | 旗标读写；新写入须有单元在 `flagNamespaces` 中声明所属命名空间；`core`／`sui` 只由框架写 |
| `script:graphs` | registry | `public` | 剧本图，按 IR v1 校验（`src/shared/ir.ts`）；正文 `id` 须与条目 ID 一致 |
| `script:chapters` | registry | `public` | 章节序列；成环即 `LOADER_REGISTRY_CYCLE`。每个章节连同挂在它前后的章节作为一组连续排列，同一锚点上先装载者靠近锚点，一遍排出（TBD 9 修订，附录 D Q80）；条目的文本与条件按 IR 同一套预算核对，超出即 `GUARD_BUDGET_EXCEEDED` |
| `script:resolve-command` | 机制插槽 | `trusted` | 输入指令，输出处理函数；默认按命名空间查 `script:command-set@1` |
| `script:resolve-condition` | 机制插槽 | `trusted` | 输入条件，输出布尔；默认只读 `state:flags` |
| `script:resolve-presentation` | 机制插槽 | `trusted` | 输入演出类指令，输出执行函数 `(args, { signal, fast })`；默认按指令名查 `script:presentation@1`，查不到即留降级记录照常推进 |
| `script:resolve-flow` | 机制插槽 | `trusted` | 输入候选出边，输出所选边；默认带权重抽取（未写权重按 1 计）否则取第一条 |
| `script:on-command`／`on-scene-enter`／`on-choice`／`on-advance` | 通知 | — | 指令执行、进入节点、做出选择、台词推进；`on-advance` 载荷为 `{ at, line: { speaker?, text, voice? } }`（Q65） |
| `script:command-set@1` | 实现位（multi） | `public` | 按命名空间分派；内置条目 `core` |
| `script:presentation@1` | 实现位（multi） | `public` | 演出执行者 `{ run(args, { signal, fast }) }`，实现名即指令名（Q56）；Stage 登记 `core:bg`／`core:cast`／`core:effect`／`core:transition`／`core:camera`，Audio 登记 `core:bgm`／`core:se` |
| `dialog:renderer@1`／`choice:renderer@1` | 实现位（single） | `public` | 默认条目 `builtin` |
| `autoplay:policy@1` | 实现位（single） | `public` | 默认条目 `builtin`：`{ get() → { mode, delayMs, fastUnread }, set(部分字段, 原因?), subscribe(listener) }`（Q65） |
| `history:view@1` | 实现位（single） | `public` | 默认条目 `builtin`：`{ render(container, { close }) → 撤销 }`，外壳在模态层开容器交给它画（Q65） |
| `script:on-flow-end` | 通知 | — | 一次播放的结果（主动停播除外），只广播事实：`{ status: 'ended', at }`、`{ status: 'halted', code, op, at }`、`{ status: 'error', detail, at? }`，另带当时的章节 id（附录 D Q89） |
| `core:story`（登记进 Platform 的 `ui:screen@1`） | 界面条目 | — | 剧情界面（Q74、Q89）：经导航以 `{ chapter: <章节 id> }` 或 `{ resume: true }` 打开，其余参数即报错；render 按参数启动播放，撤销即停播。演出与对话框照旧画在 `platform:host.surface()` 里 |

三个服务均为 `trusted`（Q50）：Mod 对它们 intercept 或在 isolate 内 provide，与经上表机制插槽改写一样须提权并审计。

`restore` 在改变当前状态前检查整个快照，损坏的位置、旗标或随机数状态不会部分覆盖现有进度。
恢复旧存档不丢弃缺失单元的旗标；对其新写入仍须等待所有者装载。持久化与归属登记由 Save 执行。

`stop()` 连同章节衔接一并停下：两章之间调用时，`flow` 不再接下一章。`stop()` 返回 `Promise<void>`：可中断等待点击、选项或延时的运行。命令上下文提供只读 `signal`，
`say(line, signal?)`／`choose(request, signal?)` 的第二参数供渲染器清理界面。
旧渲染器不处理该参数也不会阻止 VM 停止，但它自己的界面只能由其实现负责清理。
停止后的旧命令上下文不能再写旗标、选择分支或发送推进通知；这不是对扩展自行持有的外部引用或任意代码的沙箱保证。

章节播放把身份保存到可选的 `position.chapter`，跨图跳转保留它。`resume()` 在章节结束后自动接下一章；
缺失已记录的章节会明确报错。没有章节身份的旧存档只继续当前图，不根据图名反推章节。

## 现状

- VM、旗标、章节推进、内置指令集与四个机制插槽已实现，契约用例在 Node 与系统 Edge 中通过。
- 内置对话框与选项只绘制到 `platform:host.surface()`，文本经 `text:view`，菜单请求经 `platform:on-ui-request`。
- 已接入键盘、150 毫秒防连击、隐藏后只恢复、禁用选项提示、语言重绘与停止清理。
- 工具条（agy Phase 2 设计稿 02，修订 03 放行，Q125 扩展）：AUTO、SKIP、LOG、快存、快读、存读档、隐藏、设置八个按钮。AUTO／SKIP 改 `autoplay:policy@1` 的模式并高亮当前模式，推进提示随之改为「自动推进中」「高速快进中」；LOG 与设置经 `platform:on-ui-request` 的 `history`／`settings` 请外壳开面板（Q65、Q69）；「快存」（`dialog.tool.qsave`）与「快读」（`dialog.tool.qload`）以及对话／选项界面快捷键 `F5`/`F9` 经 `platform:on-ui-request` 发送 `'quick-save'`／`'quick-load'`。快捷键 A／S／L 对应自动、快进、历史；Esc 先停自动或快进，都没开时才请外壳开菜单。没有自动策略时 AUTO／SKIP 置灰。
- 快进因未读停下的那一句：说话人旁标「★ 未读新台词」，对话框上方说明「遭遇未读新剧本 · 快进已自动停止」，推进即消失（设计稿 02 §3）。
- 演出派发（Q56）：VM 逐条等待演出指令完成；执行者报错即留降级记录、照常推进；快进中 `ctx.fast` 为真。
- 已读与快进（Q65）：台词的键为 `<剧本图>#<节点>#<指令位置>`，推进即经 Save 的 `progress:stats.markRead` 记为已读（没有 Save 时一律视为未读）。快进只跳已读：`fastUnread` 为假时遇到未读台词即以原因 `unread` 切回 `off`；遇到选项快进以原因 `choice` 切回 `off`，自动保持。`set` 的第二参数（原因）缺省 `user`，VM 自动停下时传 `unread`／`choice`。
- 自动（Q56）：内置对话框在文字画好、语音结束（或没有语音）后等 `delayMs` 推进，玩家点击照常立即推进；快进中不播语音、文字画好即推进。音频未解锁时语音会被 Audio 丢弃（Q59），这一句按没有语音处理，不等结束事件。
- 历史（Q65）：内存中保留最近 500 条推进过的台词，同一次游玩内跨章节累加，新开一局（`start` 带种子）与读档时清空。内置面板（设计稿 01）打开即停在最新一条，旁白不画说话人、加引用线，有语音的条目可重播（经 `audio:channel.playVoice`，再点一次打断），往上滚出现「返回最新台词」；换语言按当前语言重画，关闭时停掉正在重播的语音。
- 内置对话框遇到带 `voice` 的台词经 `audio:channel.playVoice` 播放，推进、停止或读档时即停（Q64）；没有 Audio 时照旧标出「音频暂未提供」。点在舞台上也算推进。
- Windows WebView2 已通过停止、渲染器、章节与 Save 的 30 项相关契约用例；网页已实测完整的分支存读和接章流程。
- 第二个对话渲染器见 `test/fixtures/card-dialog.js`：以普通插件登记卡片外观，经 Cordis 取得播放区与文字服务，不改变剧本或 VM。相关 3 项契约在系统 Edge 与 Windows WebView2 通过，覆盖无需 Mod 提权、同名顶替拒绝、显式选择、卸载回落和停止清理；Node 通过准入用例，跳过 2 项界面用例。
