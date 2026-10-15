# Platform 接口

当前契约为 `platform@1`，声明见 [contract.ts](contract.ts)，实现见 [index.ts](index.ts)。本页描述当前骨架，不代表平台功能已经全部交付。

## 服务、机制插槽与实现位

| 名称 | 类别 | policy | 当前行为 |
| --- | --- | --- | --- |
| `platform:host` | 服务 | `closed` | `info()` 查询平台宿主信息，`select(name)` 选择报告所对应的后端 |
| 无 | 机制插槽 | — | 当前阶段未提供平台机制钩子 |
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

选择导致报告中的后端名称变化时，广播 `platform:on-capability-change`，载荷与 `info()` 相同。重复选择同一生效后端不重复广播。选中实现卸载后，后续 `info()` 查询回到默认实现。

**尚未接通的行为**：Kernel 目前仍使用启动配置中的宿主。Platform 的选择尚不影响实际装载、能力创建和代码执行；实现卸载导致的自动回落也尚未广播变化通知。这部分生效范围仍待确认，不能以查询结果变化宣称实际宿主已切换。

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

[Platform 契约用例](../../../test/contract/platform.test.ts)验证默认信息、返回值隔离、显式选择、未知名称拒绝和卸载后的查询回落。该夹具只覆盖 Platform 服务与实现位；装载准入由 Kernel 用例覆盖，实际宿主切换接通后还须补联动验收。
