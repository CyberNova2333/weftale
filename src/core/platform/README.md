# Platform 接口

当前契约为 `platform@1`，声明见 [contract.ts](contract.ts)，实现见 [index.ts](index.ts)。本页描述当前骨架，不代表平台功能已经全部交付。

## 服务、机制插槽、实现位与 registry

| 名称 | 类别 | policy | 当前行为 |
| --- | --- | --- | --- |
| `platform:host` | 服务 | `closed` | `info()` 查询平台宿主信息，`select(name)` 选择后续装载使用的后端（代用户选择，只属控制面，单元调用一律拒绝），`surface()` 只读返回外壳播放区，`language()` 返回当前后端报告的界面语言（取不到为 `und`），`fonts()` 返回当前后端的字体安装（不支持为 `undefined`，附录 D Q83），`resolveAssetUrl({ vpath, as, source })` 执行包内地址重定向（默认原样返回） |
| `input:route` | 服务 | 写边 `closed`，`resolve` 只读公开 | 按当前生效的 `input:scheme@1` 方案根据目标和输入信号判定推进、确认、返回或移动选项焦点；系统 Esc 与显式返回按钮点击始终保留 |
| `perf:tier` | 服务 | 写边 `closed`，`current` 只读公开 | 返回本次运行的舞台画质档位 `unknown`、`standard` 或 `low` |
| `a11y:reduced-motion` | 服务 | 写边 `closed`，`current` 只读公开 | 返回系统当前是否请求减少动态效果。缺少媒体查询能力时返回 `false` |
| `platform:on-ui-request` | 通知 | — | `{ view: 'save' \| 'menu' \| 'history' \| 'settings' \| 'quick-save' \| 'quick-load' }` 请求外壳打开对应界面或执行快速存读，不携带回调，返回值不影响剧本 |
| `platform:resolve-asset-url` | 机制插槽 | `trusted` | 输入 `{ vpath, as, source }`，输出包内来源 `{ scheme: 'pack', unit, version, path }`；目标由 Asset 按本次解析快照核对 |
| `platform:on-asset-url-change` | 通知 | — | 无载荷：上述插槽的钩子登记、撤销，或生效宿主后端切换时发出；Asset 收到即清空资源缓存 |
| `host:backend@1` | 实现位 | `public` | `single`，默认 `builtin`，`onUnload: fallback`，`selectPolicy: never`；遵循「用户显式选择 ＞ 能力档位匹配 ＞ 内置默认」，不开放数据包场景声明；`select`／`restore` 仅属控制面，由外壳持久保存并在独立设置切换 |
| `input:scheme@1` | 实现位 | `public` | `single`，默认 `builtin`，`onUnload: fallback`，`selectPolicy: never`；条目 `{ label?, resolve(target, signal) }`，按「注册＋用户选择」切换剧情输入方案 |
| `ui:screen@1` | 实现位 | `public` | `multi`，`onUnload: vacant`；条目 `{ screen, render(container, { params, navigate, back }) }`，以自己的实现名登记、声明所充当的界面名 |
| `ui:navigator` | 服务 | `trusted` | `open(name, params?)` 压栈、`back()` 弹栈（栈底返回 `false`）、`current()`、`subscribe(listener)` |
| `ui:on-navigate` | 通知 | — | `{ from?, to }`：导航栈每次变化发出，只广播事实 |
| `ui:skins` | registry | `public` | 条目 `{ name, tokens?, slices?, controls? }`，三份文件须为 `assets/<ns>/skin/` 下的 `.json`，至少一项；`controls.json` 写「皮肤名 → 位置、大小、材质、外观、层级」（附录 D Q85），由 [src/shared/skin.ts](../../shared/skin.ts) 的 `parseControls` 逐项校验 |
| `ui:screen-defaults` | registry | `public` | 条目 `{ screen, impl }`：数据包声明某界面默认用哪个实现（附录 D Q84），最后装载的为准，卸载即还原 |

boot 只判断一次运行环境，把对应宿主实现以 `PlatformConfig.host` 传入。Platform 自身不判断 Tauri、操作系统或浏览器类型。根插件通过 Cordis 使用服务与实现位，不直接导入另一个根插件。

## 查询与选择

`info()` 返回独立的信息快照：

```ts
{
  backend: string,
  tier: 'web' | 'tauri-desktop' | 'tauri-mobile',
  capabilities: Array<{
    name: string,
    sensitivity: 'T1' | 'T2' | 'T3',
    available: boolean
  }>
}
```

调用方修改返回的数组或能力描述，不会修改宿主提供的原始能力表。能力不可用是报告事实，不表示宿主为它提供了替代实现。

`host:backend@1`（[host-backend.ts](host-backend.ts)）遵循「用户显式选择 ＞ 能力档位匹配 ＞ 内置默认」，不开放数据包场景声明（宿主后端掌控 `caps:*` 与代码执行，不应由纯数据包静默改换）。`select(name)` 显式选用已登记实现（传 `'builtin'` 显式锁定内置宿主，忽略能力档自动匹配；传 `undefined` 回到跟随自动，按能力档位匹配 ＞ 内置）；`restore(name)` 供启动时恢复本机持久化选择（所选第三方后端此时可尚未装载）。`select` 与 `restore` 仅属控制面，扩展单元经服务代理调用一律由 Guard 拒绝；未知名称在 `select` 时抛出 `SlotError` 且保留原选择。玩家在独立设置的「宿主与平台」分组切换后，外壳经严格 IndexedDB 事务持久保存（[src/shell/host-backend.ts](../../shell/host-backend.ts)，不写入剧本存档）；损坏或无效记录安全回落自动模式，写入失败时提示并保持上次生效选择。

生效后端变化时广播 `platform:on-capability-change`（载荷与 `info()` 相同）与 `platform:on-asset-url-change`。直接操作实现位、按能力档自动选中、显式撤销登记和单元卸载均走同一通知路径。重复选择同一生效后端不重复广播；卸载未选中的条目不改变当前后端。已选第三方后端卸载时回落 `builtin` 并广播通知，同时保留用户选择、在设置页标「已卸载」（其间不被其他带能力档后端顶替），所属插件重新装载后自动恢复。

Kernel 每次调用 `load` 时通过 Cordis 读取 `host:backend@1` 的当前条目，并在读取来源前固定该后端。本次准入、裁决后的重新判定、能力创建和模块执行都使用同一对象，分发包中的各单元也沿用本次选择。中途切换或撤销后端登记不改变这次装载的选择。后续装载使用新的当前后端；已装载单元保留原有能力对象，不迁移、不重新创建。无法取得当前后端时，装载以 `GUARD_INDETERMINATE` 拒绝。

## 宿主条目

条目类型见 [HostBackend](../../shared/host-types.ts)：

| 成员 | 作用 |
| --- | --- |
| `name`、`tier` | 实现名称与宿主档 |
| `capabilities()` | 返回 `{ name, sensitivity, available }[]` |
| `createCap(name, unit)` | 为获准单元创建能力对象；具体对象的契约由能力自身定义 |
| `importModule(code, label)` | 执行已经通过装载管线核验的 ESM，返回模块导出 |

网页与 Tauri 的差异实现分别位于 [host/web](../../host/web) 和 [host/tauri](../../host/tauri)。`info().capabilities` 报告 [capabilities.ts](../../host/shared/capabilities.ts) 声明的三项：`caps:raw-bytes`（可用）、`caps:fs-read`（可用，仅隔离环境）与 `caps:net-fetch`（不可用）；当前不向普通单元交出能力对象，`createCap` 一律报错。模块执行分别使用 blob URL 和原生自定义协议。

## 剧情输入

`input:route.resolve(target, signal)` 接收目标 `story`、`choice`、`option`、`back` 或 `control`，以及 `{ type: 'click' }`、`{ type: 'key', key }`、`{ type: 'gamepad', button }` 或六项多指手势信号（`two-finger-tap`、`two-finger-swipe-up`、`two-finger-swipe-down`、`two-finger-swipe-right`、`two-finger-long-press`、`three-finger-tap`）。返回 `{ type: 'advance' }`、`{ type: 'confirm', index? }`、`{ type: 'back' }`、`{ type: 'focus', direction: -1 | 1 }`、`{ type: 'history' }`、`{ type: 'toggle-hide' }`、`{ type: 'toggle-auto' }`、`{ type: 'toggle-fast' }` 或 `undefined`（`history` 与三项 `toggle-*` 及 `advance` 仅限 `story` 目标）。数字 1–9 返回从零开始的选项下标，焦点按钮由界面确定。调用只做判定，不接收触点坐标，是否接收输入由当前界面决定。

鼠标和单指点按均以一次点击为准。使用默认键位时，回车和空格可推进对话或确认焦点选项。先显全文、再推进的逐字规则继续生效。Esc 与剧情播放栏的「返回」按同一顺序恢复隐藏对话、停止自动或快进、打开菜单。普通弹窗优先关闭最上层，信任页继续独立处理。

标准映射手柄的上下方向键（12、13）在可用选项间循环，无焦点时下选首项、上选末项。确认键（0）推进台词或选中当前选项，返回键（1）每次只处理一层，顺序为顶层弹窗、抽屉、剧情。外壳只交付新按下的按键。独立信任页打开时暂停采样，回到剧情时须松开再按。

玩家在独立设置的「剧情键盘」里整组保存四个动作的单键，或恢复默认。外壳保存本机偏好并在启动时提供只读键位，Platform 只负责判定。默认推进／确认为回车或空格，上一项与下一项为上下方向键。Esc 始终可以系统返回。独立信任页、编辑控件与普通界面使用自身的按键语义。冲突或保存失败时维持上次生效的键位，重开后损坏的键位记录回退为默认。

外壳在统一的多指手势识别器（[src/shell/touch-gestures.ts](../../shell/touch-gestures.ts)，[src/shell/two-finger-tap.ts](../../shell/two-finger-tap.ts) 保留双指轻点适配入口）中识别六项符号手势并交由 `input:route` 与当前 `input:scheme@1` 解释（不暴露触点坐标）：

- **双指轻点返回**（`two-finger-tap` → `back`）：在内置剧情及其普通弹窗、播放抽屉与分支选项上生效。同一剧情层内恰好两指同时接触并在全部抬起时消费一次（首指落下至末指抬起短于 400 毫秒，每指位移与两指间距变化均不超过 8 CSS 像素），依次处理顶层弹窗、抽屉与剧情返回。
- **五项纯剧情台词态手势**（仅在无弹窗、无抽屉、非分支选项、非编辑控件、非独立信任页的剧情台词界面投递）：**双指向上滑**（`two-finger-swipe-up` → `history`，打开剧情历史回顾）、**双指向下滑**（`two-finger-swipe-down` → `toggle-hide`，隐藏／恢复对话框，不推进台词）、**双指向右滑**（`two-finger-swipe-right` → `toggle-auto`，切换自动播放 AUTO）、**双指长按**（`two-finger-long-press` → `toggle-fast`，恰好双指静止保持达到 400 毫秒且位移与间距变化不超过 8 CSS 像素时切换快进／停止快进，松手保持且抬指不二次触发）与**三指轻点**（`three-finger-tap` → `toggle-hide`，恰好三指同时接触并于 400 毫秒内全部抬起、每指位移及任意两指间距变化不超过 8 CSS 像素时隐藏／恢复对话框；部分移动系统或触控板可能优先截获三指手势）。

双指滑动要求双指在 800 毫秒内沿主方向同向位移均至少 48 CSS 像素、侧向偏移不超过主方向位移的 0.55 倍，且全程两指间距变化不超过 24 CSS 像素（且不超过主方向平均位移的 0.35 倍），同时核验无视口缩放变化与无祖先容器滚动，超容差即放弃识别以保护浏览器原生捏合缩放与滚动。`touchstart`/`touchmove`/`touchcancel` 保持 passive，仅在多指抬指阶段阻止兼容单击以免误推进或误选分支。四指及以上、抬指后再落指、滑出后折返起点、触摸取消、层级切换、失焦或切后台均不触发；独立信任页、编辑控件与非剧情界面完全隔离。

第三方插件可通过 `input:scheme@1`（[input-scheme.ts](input-scheme.ts)）以唯一实现名登记 `{ label?, resolve(target, signal) }` 作为新的剧情输入解释方案。该实现位采用「注册＋用户选择」：插件登记后不自动替换内置方案 `builtin`，玩家须在独立设置的「剧情键盘」分组中手动切换，由外壳通过严格 IndexedDB 事务持久保存（[src/shell/input-scheme.ts](../../shell/input-scheme.ts)），损坏或无效记录启动时安全回落 `builtin`。选中 `builtin` 时沿用玩家已保存的剧情键盘与内置规则；选中第三方方案时仅递交剥离多余字段的冻结只读信号快照，返回值按目标做合法动作校验，异常或非法输出一律安全退化为 `undefined`。系统 Esc 返回与显式界面返回按钮点击始终保留；编辑控件、非剧情界面（含非剧情弹窗）与独立信任页始终不受第三方方案影响；扩展单元调用 `select`／`restore` 一律被 Guard 拒绝。已选插件卸载时立即回落 `builtin`（同时恢复玩家剧情键盘）并在设置中标「已卸载」，保留选择待该插件重新装载后自动恢复。

## 舞台画质档位

首帧完成后，Platform 收集页面可见期间连续 15 个动画帧间隔。将间隔按长短排序，第 8 个达到 40 毫秒时，`perf:tier.current()` 返回 `low`，否则返回 `standard`。采样中途切到后台或时钟异常时重新计数。缺少帧数据时返回 `unknown`，舞台照常播放。取到结果即停止采样，本次运行内沿用该档位。

低档的内置舞台省去镜头震动的逐帧偏移。剧本仍等待作者设定的时长，玩家也可以照常快进。详见 [Stage 镜头语义](../stage/README.md#语义)。

## 界面层与皮肤

界面层（[screens.ts](screens.ts)）只记状态，画界面归外壳。同一界面名下可以有多个条目，按「注册＋选择」决定生效者：用户为该界面选过的条目优先，其次是数据包声明（registry `ui:screen-defaults`，按装载顺序以最后装载的声明为准），再次是内置条目；所选或所声明的实现未登记即往下回落；没有内置条目的新界面取最早登记的条目。插件登记条目不会自动替换内置界面。所选条目卸载时回落内置条目，再选已卸载的条目报错。`candidates(screen)` 按登记先后列出某界面下的全部条目（`declared` 标出数据包声明的那一条，供设置界面标「由数据包指定」）；`choose(screen, name)` 记录用户选择，`choose(screen, undefined)` 清除。选择的长期保存由外壳负责，启动时经 `restore(screen, name)` 设回：所选实现此时可以尚未登记，只核对写法、照样记下，登记且充当该界面时才生效；所选实现卸载时选择仍在，再装载即恢复，`picked(screen)` 给出记下的选择，不在 `candidates` 里即为已卸载（附录 D Q88）。`choose` 与 `restore` 只属控制面，单元经服务代理调用一律拒绝。数据包声明的取舍只用 registry 在挂层、卸层后交给 Platform 的层次（条目 ID 按装载顺序），不经服务对外、不含单元身份（Q43）。

界面名与指令名写法相同（`<ns>:<名>`）。`open` 只接受已有条目的界面；参数须为对象，按结构化克隆复制后逐层冻结，不能克隆的值报错，栈不变。

皮肤文件的校验见 [skin.ts](../../shared/skin.ts)，均为纯函数：

- `tokens.json` 是设计变量的扁平表，只收白名单内的变量名（外壳与内置界面已有的颜色变量，不含字体族），值只收 `#rgb`、`#rrggbb`、`#rrggbbaa`、`rgb()`、`rgba()`。含 `url(`、`var(`、`;`、`}` 等写法的值一律拒绝。可写平表（两种主题都用），也可写 `{ light: {…}, dark: {…} }` 分主题给出（`parseThemedTokens`，附录 D Q90）：只写了一种主题的，另一种保持内置配色。
- `slices.json` 是「皮肤名 → `{ image, slice, repeat? }`」：`image` 须在 `assets/<ns>/skin/` 下，`slice` 为上、右、下、左 4 个 0–1024 的整数，`repeat` 只取 `stretch`（默认）或 `round`。贴图叠在控件原有的底色上，半透明贴图因而随深浅主题变化；要去掉底色由 `controls.json` 的 `background` 显式写。
- 皮肤名按控件逐个拆分，写作 `<界面>.<控件>[:<状态>]`，状态取 `hover`、`pressed`、`disabled`、`active`、`checked`、`playing`。同类的固定控件各有实例名，实例段放在最后一段（附录 D Q87）。
- 查找时由具体到一般：带状态的各级先于不带状态的，同为带或不带状态时实例名先于同类名。例如 `settings.range.track.bgm:disabled` → `settings.range.track:disabled` → `settings.range:disabled` → `settings.range.track.bgm` → `settings.range.track` → `settings.range`。`slices.json` 取其中最具体的一项。
- `controls.json` 由 `resolveControl` 按同一顺序逐级叠加：越具体的覆盖它写到的属性，没写的沿用上一级，横屏与竖屏的位置各算一项（Q87）。
- 三份文件逐项校验，不合格的项列入 `rejected`，合格的部分照常可用。
- 套用时的换算见 [skin-style.ts](../../shared/skin-style.ts)：交互控件不透明度不低于 0.6；外观照皮肤写的尺寸，可点区域由伪元素上的透明补足区 `HIT_AREA` 补到 44×44 CSS px，不改排版尺寸（附录 D Q88）；控件自成层叠上下文（`HIT_HOST`），补足区垫在控件自身内容之下，不挡控件里的按钮（如章节卡片里的「进入本章」）；位置按锚点加偏移算出后夹回所在容器。

外壳已通过 Cordis 接入导航栈与 `ui:skins`：内置 `core:home`、`core:settings` 与 ScriptPlay 提供的 `core:story` 在界面容器内切换，返回操作在栈底被吸收。独立设置已接入声音、文字、画面、宿主与平台及 Phase 5 下载线路与账号等分组（当未提供 `Online` 根插件等对应能力缺失时，仍按 Q40 置灰并标「暂未提供」）。界面实现选择与皮肤选择由外壳持久化。皮肤引擎应用设计变量、九宫格和控件样式，随主题、选择与单元卸载更新；信任页不参与皮肤管线。内置资源包 `framework.skins` 提供默认皮肤（数据包 `framework.sample` 登记的 `framework:default`），首次启动即套用；用户显式选「内置样式（不换皮）」后不再回落（附录 D Q92）；画面组的「恢复本组默认」清掉皮肤选择、回到首次启动时的状态（Q95）。Esc 与 Android 物理返回键按 Q84 路由；准入裁决或信任管理页显示期间，落到外壳的那次 Esc 转给信任页，效果同在信任页里按 Esc（裁决页即拒绝、管理页即关闭），外壳本身不响应（Q95）。

## 验证

[剧情多指手势扩展用例](../../../test/contract/multi-touch-gestures.test.ts)覆盖双指上滑历史、双指下滑／三指轻点隐藏恢复、双指右滑 AUTO、双指长按 SKIP、捏合缩放与滚动保护、纯剧情台词态隔离及第三方输入方案重映射／屏蔽；[第三方输入方案用例](../../../test/contract/input-scheme.test.ts)覆盖 `input:scheme@1` 的注册不抢占、Guard 权限拦截、信号冻结与目标动作清洗、异常退化、Esc 与返回按钮保底、独立设置切换与重启恢复、卸载回落恢复剧情键盘与再装载自动恢复，以及编辑区／非剧情／独立信任页隔离；[双指轻点返回用例](../../../test/contract/two-finger-tap.test.ts)覆盖只读路由判定、时长／位移／间距／多指／取消与层级切换边界，以及剧情、抽屉、弹窗与独立信任页隔离；[标准手柄用例](../../../test/contract/gamepad.test.ts)与[剧情键盘用例](../../../test/contract/story-keyboard.test.ts)分别覆盖手柄采样与改键保存。

[减少动态效果用例](../../../test/contract/reduced-motion.test.ts)覆盖系统偏好查询、扩展只读访问，以及剧情和战斗舞台在震动中途切换偏好的实际画面。

[Platform 契约用例](../../../test/contract/platform.test.ts)验证信息快照、选择、撤销与回落通知；[宿主切换联动用例](../../../test/contract/host-switch.test.ts)在真实 Kernel 与 Platform 上装载签名夹具，验证能力准入、模块执行、等待裁决期间切换或卸载、旧单元保留能力，以及后续装载回落；[宿主后端持久化用例](../../../test/contract/host-backend-persistence.test.ts)验证选择优先序、禁止数据包声明、Guard 拦截、显式锁定内置、卸载回落内置且不被能力档顶替、再装载自动恢复、严格事务持久化与独立设置「宿主与平台」切换。[界面层用例](../../../test/unit/ui-screens.test.ts)验证注册＋选择、卸载回落与导航栈；[皮肤用例](../../../test/unit/skin.test.ts)验证变量白名单、注入写法拒绝、九宫格逐项校验与皮肤名回退。

[界面容器用例](../../../test/ui/screen-host.test.ts)验证渲染与撤销生命周期；[皮肤引擎用例](../../../test/ui/skin-engine.test.ts)、[触控区域用例](../../../test/ui/skin-hit-area.test.ts)与[皮肤名覆盖用例](../../../test/ui/skin-coverage.test.ts)验证外壳接线、样式应用、可点区域与内置控件登记。[内置默认皮肤用例](../../../test/unit/builtin-skin.test.ts)核对默认皮肤的三份文件逐项合格、用到的皮肤名都已登记、贴图都在包里；[独立设置界面用例](../../../test/ui/settings-screen.test.ts)核对画面组恢复默认清掉皮肤选择而不是记成「不换皮」。具体运行环境和结果见[工程测试记录](../../../README.md#测试记录)，不以浏览器通过代替原生宿主实测。
