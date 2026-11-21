# Tauri 宿主

前端可调用的原生路由都在 [routes.rs](src/routes.rs) 的静态表里，每条路由限定调用方（外壳源／信任页源）与渠道。来源由原生传输层提供，口令按源发放，两者分别核验。桌面与 iOS 的入口见 [transport.rs](src/transport.rs)，Android 的入口见 [android.rs](src/android.rs) 与 `gen/android/.../HostBridge.kt`。

## 上限

数值集中在 [limits.rs](src/limits.rs)（漏洞审计报告核对后，2026-10-17 开发者裁定；2026-10-18 审查 Codex 第二轮修复后补充，设计文稿附录 D Q80）。

| 项 | 上限 | 超出时 |
| --- | --- | --- |
| 同时处理的原生请求 | 8 个，另可排队 64 个（桌面与 Android 相同） | 直接答「宿主繁忙」 |
| 排队与处理中的请求体合计 | 1 GiB（附录 D Q81；Android 按消息字符数计） | 同上，立即释放这份请求体 |
| `host.packs.list` 包数 | 10,000 个（附录 D Q81） | 明确报超限，不悄悄截断 |
| 包句柄 | 24 小时未用即在下次登记时回收（附录 D Q81，复核审计报告 P3-03） | 旧句柄报「包句柄无效」，重新列出即拿到新句柄 |
| 未提交的暂存产物 | 至多 16 个、合计 4 GiB（写盘前在锁内预留），空闲 1 小时即回收（附录 D Q81） | 报「未提交的暂存产物过多」或「合计超出上限」；回收的暂存目录在锁外清理 |
| 前端桥挂起的请求 | 64 个 | 前端直接拒绝 |
| `host.module.stage` 请求体 | 256 MiB（单文件上限，TBD 15） | 不解析、不分派 |
| `host.packs.put` 请求体 | 256 MiB 的 base64 长度再加 1 MiB | 同上 |
| 其余路由请求体 | 1 MiB | 同上 |
| 原始二进制（`application/octet-stream`）请求体 | 只有 `host.module.stage` 走 256 MiB，其余路由 1 MiB（JSON 路由不能借用大上限）；Android 先按编码后长度核对再解码 | 同上 |
| 已暂存、尚未取走的模块 | 合计 1 GiB | 先淘汰最早暂存的 |
| `host.packs.files` 列举 | 100,000 个文件（多列一个即停；单元包按预算拒绝，翻译作业报「输入目录的文件数超出上限」，附录 D Q77）；不按字节截止，大小照实列出（Q80：同一路由也服务翻译输入，总量按作业输入预算判定） | — |
| `host.packs.files` 目录数 | 另行计数，100,000 个（附录 D Q79） | 报「目录数超出上限（100,000）」，前端按超出预算拒绝 |
| `host.packs.read` 单个文件 | 256 MiB；分块读取，每块至多 64 MiB，返回 `{ size, bytes }`（附录 D Q81，与 ZIP 范围读取相同） | 拒绝 |
| 包内路径段数（读取与写出） | 256 段（TBD 7 修订，附录 D Q80） | 按路径不合法拒绝 |
| 信任存储文件 | 8 MiB（附录 D Q80：宿主内部上限，记在这里） | 报「信任存储超过大小上限」；读取不跟随链接，写入用随机名的独占临时文件 |

Android 的原始字节以 base64 文本传递；消息以 `{"id":<编号>,` 开头，原生一侧超长、解析失败、排队已满或处理出错时都按编号作答，前端不会一直等着。

## 包内代码

`host.module.stage` 每次发一个一次性的 `advmod` 地址，`import()` 取走即删。同一份字节再次装载时拿到新地址、得到新的模块实例，与网页端每次新建 blob URL 一致。代码单元只许单文件入口（设计文稿附录 D Q76）。

## 外部包的读取

句柄登记时记下包根的真实路径。读取时先打开文件（最后一段不跟随链接），再由句柄取真实路径，核对仍在登记时的包根内，之后只经这个句柄读，不再按路径重开（[fsguard.rs](src/fsguard.rs)）。包根本身被换成链接或移走时，列举与读取都拒绝。ZIP 归档同样先打开，再核对真实路径与登记时一致。`packs/` 目录尚未建立时列表为空，其他读取错误如实报出。

列举（`host.packs.list` 与目录形态的 `host.packs.files`）同样按句柄进行（复核审计报告 P1-04）：每一级目录先打开并核对真实路径，列出的每一项再打开、核对真实路径正是「目录/名称」，形态、大小、修改时间与所有者都取自这个句柄（所有者按句柄读安全描述符或 uid，账户名在一次列举内按标识缓存）。目录在列举之后被换掉时，换进来的条目对不上，即报「包目录发生变化」，不把别处的名称与元数据交出去。原生选择器选中的对象也按句柄核对后才登记。

Windows 上目录句柄不给「共享删除」：持有期间该目录及其各级上级都不能被改名（2026-10-17 本机实测，NTFS 对上级改名报拒绝访问、对目录本身报共享冲突，目录内照常增删），按路径访问它下面的内容不会被换到别处。unix 没有这种保护，删除与改名改用相对目录句柄的系统调用（`unlinkat`、`renameat2`／`renameatx_np`）。

## 产物写出

`host.packs.create／put／commit／abort` 写到应用数据目录的 `packs-staging/<随机句柄>/`，提交时以「目标已存在即失败」的原子改名发布到 `packs/`。暂存根、本次暂存目录与 `packs/` 都先打开并按句柄核对，改名与删除相对这些句柄进行；发布后再按句柄核对落在 `packs/` 里的是普通目录才登记——核对与改名之间暂存目录若被换成链接，挪进来的只是链接本身，随即删掉、不登记。

- 锁内只取状态、标记进行中，解码、磁盘写入、提交改名与清理都在锁外进行（复核审计报告 P2-23）。同一产物操作进行中，对它的其他操作一律拒绝，别的产物不受影响；取消时清理失败即放回，可再次取消重试。
- 新文件相对已核对的本次暂存目录逐级创建（unix 用 `mkdirat`／`openat`，Windows 逐级持有各级目录句柄），建好后仍按句柄核对真实路径；对不上即拒绝，不按路径删除（那可能被换成删除别处的文件，设计文稿附录 D Q81）。
- 产物路径须各平台都能落盘：不含冒号、`<>"|?*` 与控制字符，段名不以点或空格结尾，不是 Windows 设备名。各平台都按这一条查，与前端 `isPortablePath` 相同（§22.3 R6）。
- 单文件不超过 256 MiB、每个产物不超过 100,000 个文件、合计不超过 1 GiB（TBD 15）。
- 失败即撤销该产物，清不掉的暂存目录留到下次启动时清除。
- 宿主启动时清除 `packs-staging/` 下的全部残留，不触及 `packs/`；链接只删链接本身（设计文稿附录 D Q48 修订、Q76）。暂存根先打开并核对真实路径正是应用数据目录下的 `packs-staging`（是链接或 junction 即跳过清理），每一项按句柄核对后再相对暂存根删除。

## Android 生成文件

应用显示名为 Weftale，应用标识与 Android 包名为 `io.weftale.app`。新标识使用独立的原生应用数据目录；旧应用数据保留原处，不自动复制、读取、回收或删除。使用新应用时须重新选择输入资源并重新建立信任。

`gen/android/tauri.settings.gradle` 由 Tauri CLI 在每次 `tauri android dev`／`tauri android build` 时按本机 Cargo 缓存重新生成（里面是本机的绝对路径），已被 `.gitignore` 忽略、由 `settings.gradle` 以 `apply from` 引入。不要手工维护或提交它；换机器或在 CI 上构建时经 Tauri CLI 构建即会重新生成（复核审计报告 P2-11）。

Windows 未开开发者模式时，`tauri android build` 编完 Rust 后会因无权建符号链接（把 `.so` 链进 `jniLibs`）而中止。此时把 `target/<abi>/debug/libtauri_adv_framework_lib.so` 复制到 `gen/android/app/src/main/jniLibs/<abi>/`（已被忽略），再在 `gen/android` 下执行 `gradlew :app:assemble<Abi>Debug -x rustBuild<Abi>Debug` 打包即可。`JAVA_HOME` 可用 Android Studio 自带的 `jbr`。

这一回退还须检查 `gen/android/app/src/main/assets/tauri.conf.json`：CLI 在符号链接处中止时可能尚未刷新它，单独运行 Gradle 会继续打入旧配置。打包前须从当前配置重新生成该文件（包括 Tauri 配置类型补齐的默认值），不可只复制旧构建产物；打包后解开 APK，核对 `assets/tauri.conf.json` 的显示名、应用标识和 CSP 协议，并核对清单中的包名与启动 Activity、DEX 中的应用包声明。生成配置仍留在忽略目录，不提交。

Android 的物理返回键由当前 WebView 的 `HostBridge` 合成一次 Esc。新页面重新建立限定来源的通信通道并注册返回键，旧页退出时释放 WebView，取消尚在排队的请求。已经开始的请求可执行完毕，结果只交给仍在使用的原页面。请求数量和总大小的上限在进程内共用。

配置重建沿用 Wry 的窗口配置。后台 Activity 被系统释放时，宿主保留进程；返回任务后，用首次启动时相同的窗口配置和初始化脚本重新打开外壳。玩家可以从存档继续，未保存的剧情进度不会自动写入。

## 已知限制

以下窗口的前提是攻击者已能写应用数据目录本身（同一用户的其他进程）；「不读到包根之外、不删到包根之外」已由句柄核对保证，这些窗口不宣称为技术边界（设计文稿附录 D Q81）：

- 应用数据目录本身（`packs/`、`packs-staging/` 的上级）在建目录或取真实路径之前被替换；
- 已登记的包根、包内目录被换成另一个普通目录（不是链接）：读取与列举的都是该路径下当时的内容，不核对文件身份。

## 验证

Android 原生生命周期回归使用 SDK 自带的 Instrumentation。先安装当前调试 APK，再在 `gen/android` 中为对应 ABI 构建测试包。例如，x86_64 可执行 `./gradlew :app:assembleX86_64DebugAndroidTest -x :app:rustBuildX86_64Debug`，用 `adb install -r` 安装生成的测试 APK，然后运行以下命令。

```bash
adb shell am instrument -w io.weftale.app.test/io.weftale.app.ActivityRecoveryCheck
```

测试通过时返回 `INSTRUMENTATION_CODE: -1`。它在同一进程内分别调用 `Activity.recreate()` 和后台页面的 `releaseInstance()`，等待 Android 实际重建，并用系统返回事件关闭新页面上的存读档面板。

```bash
cargo test --manifest-path src-tauri/Cargo.toml --features debug-channel
```

Windows 上用 junction 模拟「检查之后换成链接」，不需要管理员权限。unix 上的同类用例在 Linux（WSL）里跑。

调试渠道的 Windows 构建经 `additional_browser_args` 把 WebView2 的远程调试端口开在 9437，供 `test/host/*.js` 与共用契约连接。环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 会顶替这组参数（端口随之变成变量里写的那个）；跑这些用例时只在启动应用的那个进程里清掉它，例如 `env -u WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS ./target/debug/tauri-adv-framework.exe`。
