//! 桌面／iOS 原生请求入口（TBD 3，doc-v1.7.0）。不经 Tauri 的备用 postMessage 通道。
//!
//! 请求在固定大小的工作线程池里分派，排队已满即答「宿主繁忙」；请求体按路由限长，超出的不进入解析与
//! 路由分派（漏洞审计报告 P2-01／P2-10／P2-17，上限见 limits.rs）。
#[cfg(not(target_os = "android"))]
use crate::{limits, routes, HostState, TOKEN_HEADER};
use serde_json::{json, Value};
#[cfg(not(target_os = "android"))]
use std::borrow::Cow;
#[cfg(not(target_os = "android"))]
use std::sync::{mpsc, Arc, Mutex};
#[cfg(not(target_os = "android"))]
use tauri::{http, ipc::InvokeBody, Manager, Runtime, UriSchemeResponder};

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
    request: http::Request<Vec<u8>>,
) -> http::Response<Cow<'static, [u8]>> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    // Origin 由 WebView 的 fetch 栈生成；这里没有可自填 Origin 的 Tauri postMessage 入口。
    let source = header("origin").unwrap_or_default();
    let command = header("mr-command").unwrap_or_default();
    let token = header(TOKEN_HEADER);
    let content_type = header("content-type");
    let media_type = content_type.as_deref().and_then(|value| value.split(';').next()).map(str::trim);
    let request_limit = match media_type {
        Some("application/octet-stream") => limits::raw_body_limit(&command),
        Some("application/json") => limits::body_limit(&command),
        _ => limits::SMALL_BODY,
    };
    let result = if request.method() == http::Method::OPTIONS {
        Value::Null
    } else if request.method() != http::Method::POST {
        envelope(Err(routes::unknown(&command)))
    } else if request.body().len() > request_limit {
        envelope(Err(limits::BODY_TOO_LARGE.into()))
    } else {
        let body = request.into_body();
        let body = match media_type {
            Some("application/octet-stream") => Some(InvokeBody::Raw(body)),
            Some("application/json") => serde_json::from_slice(&body).map(InvokeBody::Json).ok(),
            _ => None,
        };
        let state = app.state::<HostState>();
        envelope(match body {
            Some(body) => {
                routes::dispatch(&state, table, &command, &source, token.as_deref(), &body)
            }
            None => Err(routes::unknown(&command)),
        })
    };
    reply(&result)
}

/// CORS 只负责交付错误或结果；授权始终由路由层的来源 + 口令双校验决定。
#[cfg(not(target_os = "android"))]
fn reply(result: &Value) -> http::Response<Cow<'static, [u8]>> {
    crate::respond(
        200,
        "application/json",
        serde_json::to_vec(result).unwrap(),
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

#[cfg(not(target_os = "android"))]
struct Job<R: Runtime> {
    app: tauri::AppHandle<R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
}

/// 固定 limits::WORKERS 个工作线程、limits::QUEUE 个排队位的请求池。
#[cfg(not(target_os = "android"))]
pub struct Pool<R: Runtime> {
    queue: mpsc::SyncSender<Job<R>>,
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> Pool<R> {
    pub fn new(table: Arc<Vec<routes::Route>>) -> Self {
        let (queue, jobs) = mpsc::sync_channel::<Job<R>>(limits::QUEUE);
        let jobs = Arc::new(Mutex::new(jobs));
        for _ in 0..limits::WORKERS {
            let jobs = jobs.clone();
            let table = table.clone();
            std::thread::spawn(move || loop {
                // 只在取下一件时持锁；处理过程中不持锁
                let job = jobs.lock().unwrap().recv();
                let Ok(job) = job else { break };
                let Job {
                    app,
                    request,
                    responder,
                } = job;
                responder.respond(handle(&app, &table, request));
            });
        }
        Self { queue }
    }

    pub fn submit(
        &self,
        app: tauri::AppHandle<R>,
        request: http::Request<Vec<u8>>,
        responder: UriSchemeResponder,
    ) {
        match self.queue.try_send(Job {
            app,
            request,
            responder,
        }) {
            Ok(()) => {}
            Err(mpsc::TrySendError::Full(job)) | Err(mpsc::TrySendError::Disconnected(job)) => {
                let preflight = job.request.method() == http::Method::OPTIONS;
                job.responder.respond(reply(&if preflight {
                    Value::Null
                } else {
                    envelope(Err(limits::BUSY.into()))
                }));
            }
        }
    }
}
