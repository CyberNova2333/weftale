//! 桌面／iOS 原生请求入口（TBD 3，doc-v1.7.0）。不经 Tauri 的备用 postMessage 通道。
#[cfg(not(target_os = "android"))]
use crate::{routes, HostState, TOKEN_HEADER};
use serde_json::{json, Value};
#[cfg(not(target_os = "android"))]
use std::borrow::Cow;
#[cfg(not(target_os = "android"))]
use tauri::{http, ipc::InvokeBody, Manager, Runtime};

pub fn envelope(result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({"ok": true, "result": result}),
        Err(error) => json!({"ok": false, "error": error}),
    }
}

#[cfg(not(target_os = "android"))]
pub fn handle<R: Runtime>(
    app: &tauri::AppHandle<R>,
    table: &[routes::Route],
    request: &http::Request<Vec<u8>>,
) -> http::Response<Cow<'static, [u8]>> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    // Origin 由 WebView 的 fetch 栈生成；这里没有可自填 Origin 的 Tauri postMessage 入口。
    let source = header("origin").unwrap_or_default();
    let command = header("mr-command").unwrap_or_default();
    let result = if request.method() == http::Method::OPTIONS {
        Value::Null
    } else {
        let body = match header("content-type") {
            Some("application/octet-stream") => Some(InvokeBody::Raw(request.body().clone())),
            Some("application/json") => serde_json::from_slice(request.body())
                .map(InvokeBody::Json)
                .ok(),
            _ => None,
        };
        let state = app.state::<HostState>();
        envelope(if request.method() != http::Method::POST {
            Err(routes::unknown(command))
        } else if let Some(body) = body {
            routes::dispatch(&state, table, command, source, header(TOKEN_HEADER), &body)
        } else {
            Err(routes::unknown(command))
        })
    };
    // CORS 只负责交付错误或结果；授权始终由上面的来源 + 口令双校验决定。
    crate::respond(
        200,
        "application/json",
        serde_json::to_vec(&result).unwrap(),
        &[
            ("Access-Control-Allow-Origin", "*".into()),
            ("Access-Control-Allow-Methods", "POST, OPTIONS".into()),
            (
                "Access-Control-Allow-Headers",
                "content-type, mr-command, mr-caller-token".into(),
            ),
            ("Cache-Control", "no-store".into()),
        ],
    )
}
