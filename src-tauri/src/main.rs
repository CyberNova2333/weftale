// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 发布构建在 Windows 上不额外弹出控制台窗口；调试渠道保留，便于看输出。
#![cfg_attr(not(feature = "debug-channel"), windows_subsystem = "windows")]

fn main() {
    tauri_adv_framework_lib::run()
}
