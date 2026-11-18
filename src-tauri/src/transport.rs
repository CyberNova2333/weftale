// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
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
    let command = header("adv-command").unwrap_or_default();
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
                "content-type, adv-command, adv-caller-token".into(),
            ),
            ("Cache-Control", "no-store".into()),
        ],
    )
}

/// 在途字节配额：预留不超过上限才放行，处理完归还（设计文稿附录 D Q81）。
#[cfg_attr(target_os = "android", allow(dead_code))]
pub(crate) struct ByteBudget {
    used: std::sync::atomic::AtomicUsize,
    limit: usize,
}

#[cfg_attr(target_os = "android", allow(dead_code))]
impl ByteBudget {
    pub(crate) fn new(limit: usize) -> Self {
        Self { used: std::sync::atomic::AtomicUsize::new(0), limit }
    }
    /// 预留 size 字节；合计会超出上限即不预留、返回 false。
    pub(crate) fn reserve(&self, size: usize) -> bool {
        use std::sync::atomic::Ordering;
        let before = self.used.fetch_add(size, Ordering::SeqCst);
        if before.saturating_add(size) > self.limit {
            self.used.fetch_sub(size, Ordering::SeqCst);
            return false;
        }
        true
    }
    pub(crate) fn release(&self, size: usize) {
        self.used.fetch_sub(size, std::sync::atomic::Ordering::SeqCst);
    }
}

#[cfg(not(target_os = "android"))]
struct Job<R: Runtime> {
    app: tauri::AppHandle<R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
}

/// 固定 limits::WORKERS 个工作线程、limits::QUEUE 个排队位的请求池；排队与处理中的请求体合计
/// 不超过 limits::INFLIGHT_BODY_BYTES（设计文稿附录 D Q81），超出即答「宿主繁忙」、立即释放这份请求体。
#[cfg(not(target_os = "android"))]
pub struct Pool<R: Runtime> {
    queue: mpsc::SyncSender<Job<R>>,
    inflight: Arc<ByteBudget>,
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> Pool<R> {
    pub fn new(table: Arc<Vec<routes::Route>>) -> Self {
        let (queue, jobs) = mpsc::sync_channel::<Job<R>>(limits::QUEUE);
        let jobs = Arc::new(Mutex::new(jobs));
        let inflight = Arc::new(ByteBudget::new(limits::INFLIGHT_BODY_BYTES));
        for _ in 0..limits::WORKERS {
            let jobs = jobs.clone();
            let table = table.clone();
            let inflight = inflight.clone();
            std::thread::spawn(move || loop {
                // 只在取下一件时持锁；处理过程中不持锁
                let job = jobs.lock().unwrap().recv();
                let Ok(job) = job else { break };
                let Job {
                    app,
                    request,
                    responder,
                } = job;
                let size = request.body().len();
                responder.respond(handle(&app, &table, request));
                inflight.release(size);
            });
        }
        Self { queue, inflight }
    }

    pub fn submit(
        &self,
        app: tauri::AppHandle<R>,
        request: http::Request<Vec<u8>>,
        responder: UriSchemeResponder,
    ) {
        let size = request.body().len();
        if !self.inflight.reserve(size) {
            let preflight = request.method() == http::Method::OPTIONS;
            drop(request);
            responder.respond(reply(&if preflight { Value::Null } else { envelope(Err(limits::BUSY.into())) }));
            return;
        }
        match self.queue.try_send(Job {
            app,
            request,
            responder,
        }) {
            Ok(()) => {}
            Err(mpsc::TrySendError::Full(job)) | Err(mpsc::TrySendError::Disconnected(job)) => {
                self.inflight.release(size);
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

#[cfg(test)]
mod tests {
    use super::ByteBudget;

    #[test]
    fn byte_budget_refuses_what_would_exceed_the_limit_and_returns_released_bytes() {
        let budget = ByteBudget::new(10);
        assert!(budget.reserve(6));
        assert!(!budget.reserve(5), "6 + 5 超出 10");
        assert!(budget.reserve(4));
        budget.release(6);
        assert!(budget.reserve(6));
        assert!(!budget.reserve(1));
    }
}
