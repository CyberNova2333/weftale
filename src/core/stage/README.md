# Stage（演出舞台）

依据设计文稿 §18 Stage 与附录 D Q55／Q56／Q58／Q61／Q62／Q63／Q68／Q97（doc-v1.88.0）。契约见 [contract.ts](contract.ts)，契约版本 `stage@1`。

## 对外接口

| 名字 | 类型 | policy | 说明 |
| --- | --- | --- | --- |
| `stage:bg` | 服务 | `trusted` | `set(vpath｜null, { transition?, ms? })` |
| `stage:cast` | 服务 | `trusted` | `apply({ id, action, asset?, position?, y?, scale?, layer?, params?, transition?, ms? })`，与 `core:cast` 同形 |
| `stage:camera` | 服务 | `trusted` | `apply({ action, params?, ms? })` |
| `stage:compose` | 服务 | `trusted` | `snapshot()` → `{ bg, cast: [{ id, asset, position, y?, scale?, layer, params? }], camera: { zoom, x, y } }`（只读） |
| `stage:scenes` | 服务 | `trusted` | `create(container)` → 独立场景 `{ bg(asset｜null, options?), cast(command), camera(command), snapshot(), dispose() }`（Q97） |
| `stage:resolve-effect` | 机制插槽 | `trusted` | 输入 `{ name, target, params }`，输出效果执行者 `{ run(scene, { target, params, ms, signal }) }`；输出空即降级。本期无内置效果 |
| `stage:resolve-composition` | 机制插槽 | `trusted` | 输入图层列表 `[{ kind, id?, layer, seq }]`，输出排好序的列表 |
| `stage:on-transition` | 通知 | — | `{ kind: 'bg'｜'cast'｜'screen', name, state: 'start'｜'end' }` |
| `stage:on-cast-change` | 通知 | — | `{ id, action }` |
| `stage:compositor@1` | 实现位（single） | `public` | 内置 `canvas`（默认）与 `pixi`；`{ backend, mount(root, size) → 场景｜Promise<场景> }` |
| `stage:cast-renderer@1` | 实现位（multi） | `public` | 内置 `canvas-image`、`pixi-image`；`{ backend, kinds, mount, update, unmount }` |
| `stage:bg-renderer@1` | 实现位（multi） | `public` | 同上 |
| `stage:transition-renderer@1` | 实现位（multi，按过渡名） | `public` | 内置 `core:fade`、`core:fade-out`、`core:fade-in`；`{ backend（一个或多个）, run(scene, { target, from?, to?, ms, signal }) }` |

场景为 `{ layer(kind, order), camera(state, { ms, signal }), screen(opacity), dispose() }`；渲染器句柄须提供可读写的 `opacity`。

## 语义

- **挂载**：第一条演出指令到来时，在 `platform:host.surface()` 最前面放一个 `div.adv-stage`（在对话框之下）。逻辑画面 1280×720 按它的尺寸等比缩放、居中留黑边；横竖屏排布由外壳样式负责。
- **坐标**：站位 `left`／`center`／`right` 为横向 0.25／0.5／0.75，数字 0–1 为立绘水平中心的比例；`show` 不写站位即 `center`，`layer` 缺省 0。
- **尺寸**：立绘按原像素乘 `scale`（缺省 1，大于 0、不超过 8）放进逻辑画面，底边落在 `y`（逻辑画面高度的比例 0–1，缺省 1 即贴画面底边，Q97）；背景等比铺满、多出部分裁掉。
- **纵向位置与缩放（Q97）**：`show`／`change` 设定 `y`、`scale`，`move` 与站位一起平移，`hide` 不带；不写即与原先完全相同，快照与读档带上。剧本的 `core:cast` 同样可写（IR v1 新增的可选字段）。
- **独立场景（Q97）**：`stage:scenes.create(container)` 在给定容器里开一个与剧情舞台规则相同的场景（同一合成器条目、渲染器选择、贴图取用与释放、过渡与镜头、资源失效与切换合成器时的重建），状态与剧情舞台各自独立，不广播 `stage:on-*`、不进存档；`dispose()` 撤下并释放。战斗界面用它画战场（Q96）。
- **层次**：背景 → 立绘（`layer` 从小到大、同层按登场先后）→ 特效；Mod 可经 `stage:resolve-composition` 改次序。
- **资产类别**：取 VPath 的「类型」段；image 类由 Stage 以 `as: 'texture'` 取纹理并在替换、退场时释放，其他类别（如私有 l2d）由渲染器自取。同一后端、同一类别有多个渲染器时，插件条目按登记先后在前，内置在后。
- **立绘动作**：`show` 对已在场的视同 `change`；`change` 对不在场的视同 `show`；`hide` 对不在场的不报错；`move` 对不在场的报 `not-found`。
- **立绘参数（Q68）**：`params` 为交给立绘渲染器的对象，Stage 复制一份冻结后作为 `cast.params` 交出、不解释其内容；每条指令的 `params` 整体取代上一条。在场立绘的 `change` 可不写 `asset`（保留现模型），模型不变时只调用渲染器 `update`（不重挂、不过渡），换模型才重新取图挂载；`hide`／`move` 不带 `params`。快照与读档带上 `params`。
- **过渡**：不写 `transition` 即直接切换；`ms` 缺省 500。`core:fade` 交叉淡化；`core:fade-out`／`core:fade-in` 用于整屏黑场（`core:transition`）。同一目标的新指令到来时，正在进行的过渡直接跳到终态。交给过渡渲染器的 `from`／`to` 是句柄代理：过渡结束或中止后再写一律无效、告警一次，旧背景／立绘照常回收（附录 D Q83）。
- **镜头**：`shake { amplitude?=12 }`、`zoom { scale, x?=0.5, y?=0.5 }`、`pan { x, y }`、`reset`；`ms` 缺省 0。内置 Canvas 和 Pixi 在每次震动开始时读取 `perf:tier.current()`。低档跳过中间帧的抖动，等待时长和镜头中断规则照常生效。剧情与独立战斗场景也服从系统「减少动态效果」。震动途中开启时，下一绘制帧去掉随机偏移；关闭后按当前画质档位继续。镜头的平移、缩放和等待照常，快照只记录缩放和位置。
- **切换合成器**：按当前舞台状态整台重建，沿用已取的纹理，还原镜头与黑幕。
- **资源失效**：`asset:on-invalidate` 命中由 Stage 取用的在场纹理时重新取用并重画。其他类别的资源缓存由对应渲染器管理；当前私有 l2d 插件收到失效广播后不会自动重取模型，重新挂载才使用覆盖来源，不视为热替换完成。
- **PixiJS**：`pixi` 合成器首次挂载时才按需载入 `pixi.js` 8.22.0，并先载入 `pixi.js/unsafe-eval`，在不放行 `unsafe-eval` 的 CSP 下运行。

## 现状

- 已实现：四个服务、两个机制插槽、两个通知、四个实现位与内置条目。调度器单元测试用假后端覆盖语义；契约用例在 Node 与系统 Edge 中通过（Edge 中含 canvas 实际绘制、插件渲染器优先、切换到 pixi 整台重建）；pixi 后端另在带开发 CSP 的页面里实测载入、渲染、镜头与卸载，未触发 CSP 违规。
- 演出派发：向 `script:presentation@1` 登记 `core:bg`／`core:cast`／`core:camera`／`core:transition`／`core:effect` 的执行者，快进中一律以 `ms: 0` 立即完成。
- 读档时由 Save 依快照依次调用 `stage:bg.set`、`stage:cast.apply`（带 `params`）、`stage:camera.apply`。
- 立绘切换验收（2026-11-04）：仓库外私有 image 与 l2d 单元均经装载器判为 `plugin`，同一立绘 ID 在系统 Edge、Windows WebView2 157 与 MuMu Android 15／WebView 110 中完成双向切换；真实模型的 WebGL 像素和覆盖资源后的重新挂载均有通过记录。每种环境 86 项检查通过，页面错误、控制台错误与请求失败均为零。
- 上述验收只覆盖单模型、内存批准夹具和内存包来源，不代替完整真实章节、真实信任页或原生磁盘出口。l2d 热失效仍不自动重取模型。验收脚本和结果保存在仓库外私有工作区，不随框架分发。
- 真实章节原生验收（2026-11-04）：Windows WebView2 157、MuMu Android 15／WebView 110 与标准 Android 13／WebView 109 各 409 项通过，覆盖真实信任页、原生磁盘读回、两条分支、5 个模型和转场；页面错误、控制台错误与失败请求均为零。标准 Android 环境的实际显示器截图可见背景与真实模型；CDP 截图省略 WebGL 层时不能据此判定渲染失败。
