// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Android 原生来源桥（TBD 3，doc-v1.7.0）。来源参数只能由 WebMessageListener 原生回调传入。
//!
//! 消息的解析与请求体限长在平台无关的 bridge_message.rs（桌面上也能测），这里只负责 JNI 与分派；
//! 超长或无法解析时也按消息开头的编号作答，前端不会永远等着（漏洞审计报告 P2-01／P2-17）。
use crate::{bridge_message, routes, transport, HostState};
use jni::{
    objects::{JObject, JString},
    sys::jstring,
    JNIEnv,
};
use serde_json::{json, Value};
use std::sync::OnceLock;
use tauri::Manager;

static HOST: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("host-bridge")
        .setup(|app, api| {
            let _ = HOST.set(app.clone());
            api.register_android_plugin("io.weftale.app", "HostBridgePlugin")?;
            Ok(())
        })
        .build()
}

fn dispatch(source: &str, message: &str) -> Value {
    let request = match bridge_message::parse(message) {
        Ok(request) => request,
        Err(error) => return json!({"id": bridge_message::leading_id(message), "ok": false, "error": error}),
    };
    let result = match (
        HOST.get().and_then(|app| app.try_state::<HostState>()),
        request.body,
    ) {
        (Some(state), Some(body)) => routes::dispatch(
            &state,
            &routes::table(),
            &request.command,
            source,
            request.token.as_deref(),
            &body,
        ),
        _ => Err(routes::unknown(&request.command)),
    };
    let mut reply = transport::envelope(result);
    reply["id"] = json!(request.id);
    reply
}

/// JNI 只暴露给应用内的 Kotlin 类，不注册为 JavaScriptInterface 或 Tauri 命令。
#[no_mangle]
pub extern "system" fn Java_io_weftale_app_HostBridgePlugin_nativeInvoke(
    mut env: JNIEnv,
    _this: JObject,
    source: JString,
    message: JString,
) -> jstring {
    let reply = match (env.get_string(&source), env.get_string(&message)) {
        (Ok(source), Ok(message)) => {
            dispatch(&source.to_string_lossy(), &message.to_string_lossy())
        }
        _ => json!({"id": null, "ok": false, "error": "宿主来源不可用"}),
    };
    env.new_string(reply.to_string())
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}
