//! Android 原生来源桥（TBD 3，doc-v1.7.0）。来源参数只能由 WebMessageListener 原生回调传入。
//!
//! 消息以 `{"id":<编号>,` 开头（前端桥这样拼），超长或无法解析时也能按编号作答，前端不会永远等着；
//! 原始字节以 base64 文本传递，不再展开成 JSON 数组；请求体上限与桌面相同（漏洞审计报告 P2-01／P2-17）。
use crate::{limits, pack_writer, routes, transport, HostState};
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

/// JSON 余量：命令名、口令等字段。
const ENVELOPE: usize = 4096;

/// 从消息开头取请求编号，不解析整条消息。
fn leading_id(message: &str) -> Option<u64> {
    let rest = message.strip_prefix("{\"id\":")?;
    let end = rest.find(|c: char| !c.is_ascii_digit())?;
    rest[..end].parse().ok()
}

fn dispatch(source: &str, message: &str) -> Value {
    let fail = |error: &str| json!({"id": leading_id(message), "ok": false, "error": error});
    if message.len() > limits::PUT_BODY + ENVELOPE {
        return fail(limits::BODY_TOO_LARGE);
    }
    let Ok(request) = serde_json::from_str::<Request>(message) else {
        return fail("宿主请求格式不合格");
    };
    let limit = if request.raw {
        limits::raw_body_limit(&request.command)
    } else {
        limits::body_limit(&request.command)
    };
    let body = if request.raw {
        let encoded_limit = limit.div_ceil(3).saturating_mul(4);
        let encoded = match request.args.as_str() {
            Some(encoded) if encoded.len() <= encoded_limit => encoded,
            Some(_) => return fail(limits::BODY_TOO_LARGE),
            None => return fail("宿主请求格式不合格"),
        };
        match Some(encoded).map(pack_writer::decode) {
            Some(Ok(bytes)) if bytes.len() <= limit => Some(InvokeBody::Raw(bytes)),
            Some(Ok(_)) => return fail(limits::BODY_TOO_LARGE),
            _ => None,
        }
    } else if message.len() > limit + ENVELOPE {
        return fail(limits::BODY_TOO_LARGE);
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
