# Tauri 宿主

前端可调用的原生路由都在 [routes.rs](src/routes.rs) 的静态表里，每条路由限定调用方（外壳源／信任页源）与渠道。来源由原生传输层提供，口令按源发放，两者分别核验。桌面与 iOS 的入口见 [transport.rs](src/transport.rs)，Android 的入口见 [android.rs](src/android.rs) 与 `gen/android/.../HostBridgePlugin.kt`。

## 上限

数值集中在 [limits.rs](src/limits.rs)（漏洞审计报告核对后，2026-10-17 开发者裁定）。

| 项 | 上限 | 超出时 |
| --- | --- | --- |
| 同时处理的原生请求 | 8 个，另可排队 64 个（桌面与 Android 相同） | 直接答「宿主繁忙」 |
| 前端桥挂起的请求 | 64 个 | 前端直接拒绝 |
| `host.module.stage` 请求体 | 256 MiB（单文件上限，TBD 15） | 不解析、不分派 |
| `host.packs.put` 请求体 | 256 MiB 的 base64 长度再加 1 MiB | 同上 |
| 其余路由请求体 | 1 MiB | 同上 |
| 已暂存、尚未取走的模块 | 合计 1 GiB | 先淘汰最早暂存的 |
| `host.packs.files` 列举 | 100,000 个文件（多列一个即停，由前端按预算拒绝） | — |
| `host.packs.read` 单个文件 | 256 MiB | 拒绝 |

Android 的原始字节以 base64 文本传递；消息以 `{"id":<编号>,` 开头，原生一侧超长、解析失败、排队已满或处理出错时都按编号作答，前端不会一直等着。

## 包内代码

`host.module.stage` 每次发一个一次性的 `mrmod` 地址，`import()` 取走即删。同一份字节再次装载时拿到新地址、得到新的模块实例，与网页端每次新建 blob URL 一致。代码单元只许单文件入口（设计文稿附录 D Q76）。

## 外部包的读取

句柄登记时记下包根的真实路径。读取时先打开文件（最后一段不跟随链接），再由句柄取真实路径，核对仍在登记时的包根内，之后只经这个句柄读，不再按路径重开（[fsguard.rs](src/fsguard.rs)）。包根本身被换成链接或移走时，列举与读取都拒绝。ZIP 归档同样先打开，再核对真实路径与登记时一致。`packs/` 目录尚未建立时列表为空，其他读取错误如实报出。

## 验证

```bash
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
```

Windows 上用 junction 模拟「检查之后换成链接」，不需要管理员权限。
