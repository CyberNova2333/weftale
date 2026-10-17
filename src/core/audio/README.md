# Audio（音频）

依据设计文稿 §18 Audio 与附录 D Q55／Q56／Q58／Q59／Q60／Q68（doc-v1.57.0）。契约见 [contract.ts](contract.ts)，契约版本 `audio@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `audio:channel` | 服务 | `trusted` | `play(channel, vpath, { loop?, volume?, fadeMs? })`、`stop(channel, { fadeMs? })`、`playVoice(vpath)`、`voiceLevel()`（Q68） |
| `audio:mixer` | 服务 | `trusted` | `volumes()`、`setVolume(channel｜'master', 0–1)`、`unlocked()` |
| `audio:resolve-mix` | 机制插槽 | `trusted` | 输入 `{ channel, vpath, volume, master }`，输出最终增益；默认二者相乘 |
| `audio:on-voice` | 通知 | — | `{ vpath, state: 'start'｜'end' }` |
| `audio:on-track-end` | 通知 | — | `{ channel, vpath }`，只在不循环的曲目自然播完时发出 |
| `audio:output@1` | 实现位（single） | `public` | 默认条目 `webaudio`；形状 `{ context() → AudioContext, unlocked() → boolean }` |
| `audio:bus@1` | 实现位（single） | `public` | 默认条目 `builtin`；形状 `{ build(context, destination) → { input(channel), dispose() } }` |

通道取 `bgm`／`se`／`voice`／`ambient`。

## 播放语义（Q59）

- **bgm／ambient**：每条通道同时只有一首；换曲时旧曲按 `fadeMs` 淡出、新曲淡入；与正在播放的是同一 VPath 时不重播，只调音量。缺省循环；PCM 带 `loop` 即按循环点循环。
- **se**：可叠加，缺省不循环；`stop('se')` 停掉全部。
- **voice**：`playVoice(vpath)` 与 `play('voice', vpath)` 相同，先停当前语音再播；开始与结束（含播完、被打断、被停）各发一次 `audio:on-voice`。
- **语音音量（Q68）**：`voiceLevel()` 返回当前语音的实时音量（RMS，0–1），由语音源另接的分析节点在通道音量与总音量调节之前测得，玩家调小或静音语音也照常有值；没有语音在播或环境没有分析节点时为 0。供立绘渲染器做口型。
- **解锁前**：浏览器要求首次用户操作后才能出声。内置 `webaudio` 在文档捕获阶段监听首次 `pointerdown`／`keydown`／`touchend`，在该手势内 `resume()`；此前 bgm 与 ambient 各记下最近一次指令、解锁后补播，se 与 voice 直接丢弃。外壳在每次用户操作后重新查询 `unlocked()` 决定是否收起提示。
- **`play` 的返回**：开始出声或因未解锁而记下时兑现；取用或解码失败时拒绝。取用期间被同通道更新的指令取代或被 `stop`，本次不出声。
- **音量**：缺省全为 1（Q58）；Audio 不存盘，由外壳启动时按本地设置调用 `setVolume`。最终增益按 `audio:resolve-mix` 的结果落在每个曲目自己的增益节点上，曲目开始与任一音量变化时各算一次；结果不是 0–1 的有限数时按默认结果处理并在控制台留告警。

## 与 Asset

以 `as: 'stream'` 取用整段 PCM，建好 `AudioBuffer` 后即释放句柄，不另设缓存；`asset:on-invalidate` 命中正在播放的曲目时不打断，下次 `play` 重新取用。

## 现状

- 已实现：两个服务、机制插槽、两个通知、两个实现位与内置条目。引擎单元测试用假上下文覆盖播放语义；契约用例在 Node 与系统 Edge 中通过；Edge 中另有一例真实点击解锁、补播与音效播完通知。
- 演出派发：向 `script:presentation@1` 登记 `core:bgm`（`loop` 缺省 true）与 `core:se` 的执行者；快进中 BGM 照常、音效省略（Q58）。`core:say` 的语音由内置对话框经 `audio:channel` 播放，推进即停（Q64）。
