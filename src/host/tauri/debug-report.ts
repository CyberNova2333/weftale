// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 调试渠道专用：经调试路由把报告送到宿主标准输出（设计文稿 §15.7、§22.3 R6 的 Tauri 端回传）。
// 只会在 BUILD_CHANNEL === 'debug' 的分支里被动态引入；release 产物中检出下面的标记即构建失败（TBD 3 C4 ②）。
import { invoke } from './ipc'

export const DEV_MOUNT = '__ADV_DEV_ONLY_MOUNT__'

export function reportToHost(kind: string, data: unknown): Promise<void> {
  return invoke('host.debug.report', { mount: DEV_MOUNT, kind, data })
}
