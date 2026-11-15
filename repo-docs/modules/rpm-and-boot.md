# 构建期根插件清单（RPM）与 60 秒启动期限

**为什么单靠插件列表不够**：如果运行时可以按需拼装根插件，外来的或损坏的模块就能在启动中途改变内核契约。因此框架把「系统到底由哪些根插件、服务、插槽与内置包组成」在构建期冻结成一份不可变的根插件清单（RPM），并在启动时限定全链路必须在 60 秒内完成核验与挂载；超时或任何一步失手都会按后进先出顺序回滚已初始化资源。

## 构建期生成与双目标差异

构建脚本在打包前扫描实现目录下的契约声明，将允许进入当前目标的根插件收口到同一份结构化清单中：

- **构建入口**：由 `build/rpm-plugin.ts` 的 `loadContracts(target)`、`rpmBody(...)` 与 `finishRpm(...)` 完成契约收集、字段规整与哈希签名摘要计算；通过 Vite 虚拟模块注入应用包。
- **目标裁剪**：`runtime` 目标收集 14 个运行时根插件（`asset`、`audio`、`battle`、`collection`、`explore`、`extra`、`growth`、`kernel`、`platform`、`save`、`scriptplay`、`stage`、`text`、`translate`）；`editor` 目标在此基础上额外包含 `author`（共 15 个）。规划中的联网模块尚无 `contract.ts` 目录，因此不进入任何目标的 RPM。
- **摘要冻结**：`computeManifestHash(body)`（定义于 `src/shared/rpm.ts`）对除 `manifestHash` 自身外的全部字段执行 JCS 规范化后计算 SHA-256。构建期（Node）与运行期（浏览器或 WebView）必须对同一份 RPM 算出完全一致的 `manifestHash`。

| 构建目标 | 包含根插件数 | 是否含 `author` | 典型开发/构建命令 |
| --- | --- | --- | --- |
| `runtime` | 14 | 否 | `pnpm run dev` / `pnpm run build:release` |
| `editor` | 15 | 是 | `pnpm run dev:editor` / `pnpm run build:editor` |

## 启动期限与逆序回滚

应用启动从核验 RPM 起共享同一个总时限 `BOOT_DEADLINE_MS`（60,000 毫秒），由 `src/boot/deadline.ts` 的 `withDeadline(...)` 与 `BootRun` 协作实现：

```text
启动开始
  └─> withDeadline(60_000ms) 创建 BootRun
        ├─> 按序注册清理钩子：run.add(undoA) -> run.add(undoB)
        ├─> 在关键检查点调用 run.live() 确认仍未超时
        ├─> 全部完成：清除定时器，不触发清理，返回结果
        └─> 任一步抛出或超时：
              ├─> 立即按 ['undoB', 'undoA'] 逆序撤销已登记资源
              └─> 若异步步骤在超时后才继续走到 run.add(...)，新登记的撤销立即就地执行并拦截后续执行
```

### 代表性输入/输出案例

- **正常路径 vs 失败路径**：按 `test/unit/boot-deadline.test.ts` 的契约用例，步骤在 60 秒内完成时返回结果 `42` 且撤销列表为空；若在登记 `a`、`b` 两个撤销钩子后抛出错误，框架按 `['b', 'a']` 逆序执行清理后再向外抛出原始错误。
- **超时并发挂起边界**：当某异步步骤阻塞在 `await gate` 直至超时定时器触发时，`withDeadline` 先执行已登记的 `'frame'` 撤销并拒绝启动；当 `gate` 随后释放、该孤立协程企图继续 `run.add(undoKernel)` 并 `run.live()` 时，新登记的 `'kernel'` 会立即被就地执行，`run.live()` 阻断其继续向下，防止「超时后半启动资源泄漏」。
- **内置包与清单不匹配边界**：在 `src/boot/main.ts` 中，若 `isRpmShape(rpm)` 校验出现多余或缺失字段、或 `computeManifestHash(rpm)` 与 `rpm.manifestHash` 不一致，或者某个 `rootPlugins` 入口哈希与实读字节摘要不符，启动过程按 `fail-closed` 拒绝挂载并触发逆序清理。

## 关键源码与验证入口

- 清单形状校验与哈希：`src/shared/rpm.ts`（`isRpmShape`、`computeManifestHash`、`hashedRpmFields`）
- 构建期契约扫描：`build/rpm-plugin.ts`（`loadContracts`、`rpmBody`、`finishRpm`）
- 启动时限与事务撤销：`src/boot/deadline.ts`（`BOOT_DEADLINE_MS`、`withDeadline`）与 `src/boot/main.ts`
- 自动化验证：`pnpm run test:node -- rpm` 与 `pnpm run test:node -- boot-deadline`（对应 `test/unit/rpm.test.ts` 与 `test/unit/boot-deadline.test.ts`）

## 继续阅读

- 回顾单次启动全流程如何串联上述校验：[从构建启动到内核挂载的单次运行走查](../walkthroughs/one-real-run.md)
- 了解内置包之外的外部扩展包如何过安检：[七步单元装载管线与三态 guard 裁决](./loader-and-guard.md)

证据状态：除特别标注外，本页基于当前源码已确认。
