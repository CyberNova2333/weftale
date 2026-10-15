//! Android 原生来源桥（TBD 3，doc-v1.7.0）。来源参数只能由 WebMessageListener 原生回调传入。
use crate::{routes, transport, HostState};
use jni::{
    objects::{JObject, JString},
    sys::jstring,
    JNIEnv,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::OnceLock;
use tauri::{ipc::InvokeBody, Manager};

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

#[derive(Deserialize)]
struct Request {
    id: u64,
    command: String,
    token: Option<String>,
    raw: bool,
    args: Value,
}

fn dispatch(source: &str, message: &str) -> Value {
    let Ok(request) = serde_json::from_str::<Request>(message) else {
        return json!({"id": null, "ok": false, "error": "宿主请求格式不合格"});
    };
    let body = if request.raw {
        serde_json::from_value::<Vec<u8>>(request.args)
            .map(InvokeBody::Raw)
            .ok()
    } else {
        Some(InvokeBody::Json(request.args))
    };
    let result = match (
        HOST.get().and_then(|app| app.try_state::<HostState>()),
        body,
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
pub extern "system" fn Java_moe_external_simulator_HostBridgePlugin_nativeInvoke(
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
