// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 调试路由（设计文稿 §15.7、TBD 3 C3）：整个模块只在 `debug-channel` 特性下编译。
//! release 构建里表项与处理函数都不存在；构建后另行扫描二进制，检出下面的标记串即失败（C4 ①）。
use crate::routes::{Callers, Channel, Route};
use crate::HostState;
use serde_json::Value;
use tauri::ipc::InvokeBody;

/// 调试路由标记串：release 二进制中不得出现。
pub const DEBUG_ROUTE_MARKER: &str = "ADV-DEBUG-ROUTE-MARKER";

pub fn routes() -> Vec<Route> {
    vec![Route {
        name: "host.debug.report",
        callers: Callers::Shell,
        channel: Channel::Debug,
        handler: report,
    }]
}

/// 把前端的调试报告（如两端契约测试的结果）打到标准输出，供命令行侧收取（§22.3 R6）。
fn report(_state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let InvokeBody::Json(v) = body else {
        return Err("报告须为 JSON".into());
    };
    println!("{DEBUG_ROUTE_MARKER} {v}");
    Ok(Value::Null)
}
