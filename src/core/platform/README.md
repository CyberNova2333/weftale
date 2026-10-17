# Platform 接口

当前契约为 `platform@1`，声明见 [contract.ts](contract.ts)，实现见 [index.ts](index.ts)。本页描述当前骨架，不代表平台功能已经全部交付。

## 服务、机制插槽与实现位

| 名称 | 类别 | policy | 当前行为 |
| --- | --- | --- | --- |
| `platform:host` | 服务 | `closed` | `info()` 查询平台宿主信息，`select(name)` 选择后续装载使用的后端，`surface()` 只读返回外壳播放区，`resolveAssetUrl({ vpath, as, source })` 执行包内地址重定向（默认原样返回） |
| `platform:on-ui-request` | 通知 | — | `{ view: 'save' \| 'menu' \| 'history' \| 'settings' }` 请求外壳打开对应界面，不携带回调，返回值不影响剧本 |
| `platform:resolve-asset-url` | 机制插槽 | `trusted` | 输入 `{ vpath, as, source }`，输出包内来源 `{ scheme: 'pack', unit, version, path }`；目标由 Asset 按本次解析快照核对 |
| `platform:on-asset-url-change` | 通知 | — | 无载荷：上述插槽的钩子登记、撤销，或生效宿主后端切换时发出；Asset 收到即清空资源缓存 |
| `host:backend@1` | 实现位 | `public` | `single`，默认 `builtin`，`onUnload: fallback` |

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

`select(name)` 选择已登记的实现；`select(undefined)` 清除显式选择。未知名称抛出 `SlotError`，现有选择保留。选择顺序目前是显式选择、匹配宿主档的最早登记条目、默认条目；场景声明与选择持久化尚未接入。

生效后端变化时广播 `platform:on-capability-change`，载荷与 `info()` 相同。直接操作实现位、按能力档自动选中、显式撤销登记和单元卸载均走同一通知路径。重复选择同一生效后端不重复广播；卸载未选中的条目不改变当前后端。选中条目卸载时回落 `builtin` 并广播通知。

Kernel 每次调用 `load` 时通过 Cordis 读取 `host:backend@1` 的当前条目，并在读取来源前固定该后端。本次准入、裁决后的重新判定、能力创建和模块执行都使用同一对象，分发包中的各单元也沿用本次选择。中途切换或撤销后端登记不改变这次装载的选择。后续装载使用新的当前后端；已装载单元保留原有能力对象，不迁移、不重新创建。无法取得当前后端时，装载以 `GUARD_INDETERMINATE` 拒绝。

## 宿主条目

条目类型见 [HostBackend](../../shared/host-types.ts)：

| 成员 | 作用 |
| --- | --- |
| `name`、`tier` | 实现名称与宿主档 |
| `capabilities()` | 返回 `{ name, sensitivity, available }[]` |
| `createCap(name, unit)` | 为获准单元创建能力对象；具体对象的契约由能力自身定义 |
| `importModule(code, label)` | 执行已经通过装载管线核验的 ESM，返回模块导出 |

网页与 Tauri 的差异实现分别位于 [host/web](../../host/web) 和 [host/tauri](../../host/tauri)。当前内置能力表为空，`createCap` 对请求明确报错；模块执行分别使用 blob URL 和原生自定义协议。

输入路由、性能档、无障碍与离线状态等功能尚未交付，未在当前根契约中预留空服务。

## 验证

[Platform 契约用例](../../../test/contract/platform.test.ts)验证信息快照、选择、撤销与回落通知；[宿主切换联动用例](../../../test/contract/host-switch.test.ts)在真实 Kernel 与 Platform 上装载签名夹具，验证能力准入、模块执行、等待裁决期间切换或卸载、旧单元保留能力，以及后续装载回落。
