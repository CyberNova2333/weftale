// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! IPC 路由白名单（设计文稿 TBD 3 C1–C4，doc-v1.7.0）。
//!
//! 前端可调用的一切都在这张静态表里：`Route { name, callers, channel }`。
//! - 来源由原生传输层传入，与口令分别核验；拒绝与同名 Tauri 未注册命令逐字相同。
//! - `Debug` 路由连同处理函数只在 `debug-channel` 特性下编译（见 debug.rs），release 里不存在。
use crate::{consts, limits, online_vault, pack_writer, packs, registry_store, trust_store, Handshake, HostState};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use tauri::ipc::InvokeBody;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Callers {
    /// 主外壳源的顶层文档。
    Shell,
    /// 信任存储的独立源（信任页）。
    TrustFrame,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Channel {
    Release,
    #[allow(dead_code)]
    Debug,
}

pub type Handler = fn(&HostState, &InvokeBody) -> Result<Value, String>;

pub struct Route {
    pub name: &'static str,
    pub callers: Callers,
    pub channel: Channel,
    pub handler: Handler,
}

const HANDSHAKE: &str = "host.boot.handshake";

pub fn table() -> Vec<Route> {
    #[allow(unused_mut)]
    let mut routes = vec![
        Route {
            name: HANDSHAKE,
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: handshake,
        },
        Route {
            name: "host.module.stage",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: stage_module,
        },
        Route {
            name: "host.module.discard",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: discard_module,
        },
        // 外部包来源（附录 D Q27、TBD 17）：只认宿主发出的句柄
        Route {
            name: "host.packs.list",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::list,
        },
        Route {
            name: "host.packs.pick",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::pick,
        },
        Route {
            name: "host.packs.files",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::files,
        },
        Route {
            name: "host.packs.read",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::read,
        },
        Route {
            name: "host.packs.archive",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::archive,
        },
        Route {
            name: "host.packs.range",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: packs::range,
        },
        Route {
            name: "host.packs.create",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: pack_writer::create,
        },
        Route {
            name: "host.packs.put",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: pack_writer::put,
        },
        Route {
            name: "host.packs.commit",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: pack_writer::commit,
        },
        Route {
            name: "host.packs.commitZip",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: pack_writer::commit_zip,
        },
        Route {
            name: "host.packs.abort",
            callers: Callers::Shell,
            channel: Channel::Release,
            handler: pack_writer::abort,
        },
        Route {
            name: "host.trust.load",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: trust_store::load,
        },
        Route {
            name: "host.trust.save",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: trust_store::save,
        },
        // Online 宿主持有凭据保险库与鉴权代理（§18 Online、§32.2 #6，doc-v1.129.0）：
        // 仅允许独立源 TrustFrame 经启动前建立的专用通道调用，主外壳与扩展单元均不可直调。
        Route {
            name: "host.online.status",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::status,
        },
        Route {
            name: "host.online.login",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::login,
        },
        Route {
            name: "host.online.session",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::session,
        },
        Route {
            name: "host.online.refresh",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::refresh,
        },
        Route {
            name: "host.online.logout",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::logout,
        },
        Route {
            name: "host.online.transfer.issue",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::issue_transfer,
        },
        Route {
            name: "host.online.transfer.redeem",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::redeem_transfer,
        },
        Route {
            name: "host.online.realname.status",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::realname_status,
        },
        Route {
            name: "host.online.realname.submit",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::realname_submit,
        },
        Route {
            name: "host.online.public",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::public_request,
        },
        Route {
            name: "host.online.authed",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::authed_request,
        },
        Route {
            name: "host.online.payment.request",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::payment_request,
        },
        Route {
            name: "host.online.payment.callback.start",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::payment_callback_start,
        },
        Route {
            name: "host.online.payment.callback.poll",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::payment_callback_poll,
        },
        Route {
            name: "host.online.download.start",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::download_start,
        },
        Route {
            name: "host.online.download.poll",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::download_poll,
        },
        Route {
            name: "host.online.download.cancel",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: online_vault::download_cancel,
        },
        // Registry 扩展商店 P3 原生路由：全部仅允许独立源 TrustFrame，与个人 trust-store 隔离。
        Route {
            name: "host.registry.state.load",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::state_load,
        },
        Route {
            name: "host.registry.state.cas",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::state_cas,
        },
        Route {
            name: "host.registry.meta.fetch",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::meta_fetch,
        },
        Route {
            name: "host.registry.blob.download",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::blob_download,
        },
        Route {
            name: "host.registry.blob.read",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::blob_read,
        },
        Route {
            name: "host.registry.blob.gc",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::blob_gc,
        },
        Route {
            name: "host.registry.launch.take",
            callers: Callers::TrustFrame,
            channel: Channel::Release,
            handler: registry_store::launch_intent_take,
        },
    ];
    #[cfg(feature = "debug-channel")]
    routes.extend(crate::debug::routes());
    routes
}

fn allowed(route: &Route, state: &HostState, source: &str, token: Option<&str>) -> bool {
    let (expected_source, expected_token) = match route.callers {
        Callers::Shell => (crate::origin("tauri"), state.shell_token.as_str()),
        Callers::TrustFrame => (crate::origin("trust"), state.trust_token.as_str()),
    };
    if source != expected_source || token != Some(expected_token) || !state.self_check_ok {
        return false;
    }
    if route.channel == Channel::Debug && !cfg!(feature = "debug-channel") {
        return false;
    }
    match *state.handshake.lock().unwrap() {
        Handshake::Failed => false,
        Handshake::Pending => route.name == HANDSHAKE,
        Handshake::Ok => true,
    }
}

pub fn unknown(command: &str) -> String {
    format!("Command {command} not found")
}

/// source 只能来自原生传输层，不能从 body 或前端自定义头中取。
pub fn dispatch(
    state: &HostState,
    table: &[Route],
    command: &str,
    source: &str,
    token: Option<&str>,
    body: &InvokeBody,
) -> Result<Value, String> {
    let route = table
        .iter()
        .find(|r| r.name == command)
        .ok_or_else(|| unknown(command))?;
    if !allowed(route, state, source, token) {
        return Err(unknown(command));
    }
    (route.handler)(state, body)
}

/// boot 握手：构建身份、RPM 摘要及发行版本都须与原生常量一致；失败即关闭全部路由（A2、P2）。
fn handshake(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let v = match body {
        InvokeBody::Json(v) => v,
        InvokeBody::Raw(_) => &Value::Null,
    };
    let ok = state.self_check_ok
        && v.get("buildId").and_then(Value::as_str) == Some(consts::BUILD_ID)
        && v.get("manifestHash").and_then(Value::as_str) == Some(consts::MANIFEST_HASH)
        && v.get("frameworkVersion").and_then(Value::as_str) == Some(consts::FRAMEWORK_VERSION);
    let mut h = state.handshake.lock().unwrap();
    if *h == Handshake::Failed || !ok {
        *h = Handshake::Failed;
        return Err("产物与宿主不符".into());
    }
    *h = Handshake::Ok;
    Ok(
        json!({ "tier": if cfg!(mobile) { "tauri-mobile" } else { "tauri-desktop" }, "channel": consts::BUILD_CHANNEL, "frameworkVersion": consts::FRAMEWORK_VERSION }),
    )
}

/// 已暂存、尚未被 import 取走的包内模块（漏洞审计报告 P1-03）。
///
/// 每次暂存发一个一次性地址，advmod 取走即删；同一份字节再装载时拿到新地址、得到新的模块实例，与网页端
/// 每次新建 blob URL 一致。暂存后始终没被取走的，总量超过单包上限（TBD 15，1 GiB）时先淘汰最早的。
pub struct StagedModules {
    entries: HashMap<String, Vec<u8>>,
    order: VecDeque<String>,
    bytes: usize,
    cap: usize,
}

impl Default for StagedModules {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            cap: limits::PACK_BYTES as usize,
        }
    }
}

impl StagedModules {
    pub fn insert(&mut self, id: String, bytes: Vec<u8>) {
        // 调用方复用地址时先撤销旧值及其 FIFO 记录，避免覆盖造成总量虚增或旧记录重复淘汰。
        if let Some(old) = self.entries.remove(&id) {
            self.bytes = self.bytes.saturating_sub(old.len());
            self.order.retain(|item| item != &id);
        }
        self.bytes = self.bytes.saturating_add(bytes.len());
        self.order.push_back(id.clone());
        self.entries.insert(id, bytes);
        while self.bytes > self.cap {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(old) = self.entries.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub(old.len());
            }
        }
    }

    pub fn take(&mut self, id: &str) -> Option<Vec<u8>> {
        let bytes = self.entries.remove(id)?;
        self.bytes -= bytes.len();
        self.order.retain(|x| x != id);
        Some(bytes)
    }
}

/// 暂存包内代码，交回 advmod 源上的一次性地址供前端 import()（§8.9 代价 2）。
fn stage_module(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let InvokeBody::Raw(bytes) = body else {
        return Err("模块内容须为二进制".into());
    };
    let id = crate::random_token();
    state
        .modules
        .lock()
        .unwrap()
        .insert(id.clone(), bytes.clone());
    Ok(Value::String(format!(
        "{}/{id}.js",
        crate::origin("advmod")
    )))
}

/// 只撤销 stage 发出的本机一次性地址；不是文件操作，也不接受替代来源（§15.3，P2）。
fn discard_module(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let invalid = || "模块撤销地址不合格".to_string();
    let InvokeBody::Json(value) = body else {
        return Err(invalid());
    };
    let fields = value.as_object().ok_or_else(invalid)?;
    if fields.len() != 1 {
        return Err(invalid());
    }
    let url = fields
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let prefix = format!("{}/", crate::origin("advmod"));
    let id = url
        .strip_prefix(&prefix)
        .and_then(|path| path.strip_suffix(".js"))
        .ok_or_else(invalid)?;
    if id.len() != 64
        || !id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(invalid());
    }
    // take 同时移除字节、FIFO 和计数；已取走或已撤销返回 false，方便失败清理重试。
    Ok(Value::Bool(
        state.modules.lock().unwrap().take(id).is_some(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_modules_are_taken_once_and_bounded() {
        let state = crate::tests::state();
        let url = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        let again = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        assert_ne!(url, again, "同一份字节每次拿到新地址");
        let id = url
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .trim_end_matches(".js")
            .to_string();
        assert_eq!(
            state.modules.lock().unwrap().take(&id).as_deref(),
            Some(b"export{}".as_slice())
        );
        assert_eq!(state.modules.lock().unwrap().take(&id), None, "取走即删");
        let mut staged = StagedModules {
            cap: 10,
            ..Default::default()
        };
        for name in ["a", "b", "c"] {
            staged.insert(name.into(), vec![0u8; 5]);
        }
        assert!(staged.take("a").is_none(), "超出总量先淘汰最早的");
        assert!(staged.take("b").is_some() && staged.take("c").is_some());
        assert_eq!(staged.bytes, 0);
    }

    #[test]
    fn discard_removes_only_the_staged_module_and_is_idempotent() {
        let state = crate::tests::state();
        let url = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        let other = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        let body = InvokeBody::Json(json!({"url": url}));
        assert_eq!(discard_module(&state, &body).unwrap(), Value::Bool(true));
        assert_eq!(discard_module(&state, &body).unwrap(), Value::Bool(false));
        let mut modules = state.modules.lock().unwrap();
        assert_eq!(modules.bytes, 8);
        assert_eq!(modules.order.len(), 1);
        assert_eq!(modules.entries.len(), 1);
        let id = other
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .trim_end_matches(".js");
        assert_eq!(modules.take(id).as_deref(), Some(b"export{}".as_slice()));
        assert_eq!(modules.bytes, 0);
        assert!(modules.order.is_empty());
    }

    #[test]
    fn discard_rejects_non_stage_addresses_and_extra_fields() {
        let state = crate::tests::state();
        let url = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        let valid = url.as_str().unwrap();
        for value in [
            Value::Null,
            json!({}),
            json!({"url": 1}),
            json!({"url": valid, "other": true}),
            json!({"url": format!("{valid}?query")}),
            json!({"url": format!("{valid}#fragment")}),
            json!({"url": format!("{}/../{}.js", crate::origin("advmod"), "a".repeat(64))}),
            json!({"url": format!("{}/{}.js", crate::origin("other"), "a".repeat(64))}),
            json!({"url": format!("{}/{}.js", crate::origin("advmod"), "A".repeat(64))}),
            json!({"url": format!("{}/{}.js", crate::origin("advmod"), "a".repeat(63))}),
        ] {
            assert!(discard_module(&state, &InvokeBody::Json(value)).is_err());
        }
        assert!(discard_module(&state, &InvokeBody::Raw(vec![])).is_err());
        assert_eq!(state.modules.lock().unwrap().entries.len(), 1);
        assert_eq!(state.modules.lock().unwrap().bytes, 8);
    }

    #[test]
    fn discard_requires_the_authenticated_shell_after_handshake() {
        let state = crate::tests::state();
        let routes = table();
        let url = stage_module(&state, &InvokeBody::Raw(b"export{}".to_vec())).unwrap();
        let body = InvokeBody::Json(json!({"url": url}));
        let command = "host.module.discard";
        assert_eq!(
            dispatch(
                &state,
                &routes,
                command,
                &crate::origin("tauri"),
                Some(&state.shell_token),
                &body
            )
            .unwrap_err(),
            unknown(command)
        );
        *state.handshake.lock().unwrap() = Handshake::Ok;
        for (source, token) in [
            (crate::origin("trust"), Some(state.trust_token.as_str())),
            (crate::origin("advmod"), Some(state.shell_token.as_str())),
            (crate::origin("tauri"), None),
            (crate::origin("tauri"), Some("wrong")),
        ] {
            assert_eq!(
                dispatch(&state, &routes, command, &source, token, &body).unwrap_err(),
                unknown(command)
            );
        }
        assert_eq!(state.modules.lock().unwrap().entries.len(), 1);
        assert_eq!(
            dispatch(
                &state,
                &routes,
                command,
                &crate::origin("tauri"),
                Some(&state.shell_token),
                &body
            )
            .unwrap(),
            Value::Bool(true)
        );
    }

    #[test]
    fn staged_module_replacement_keeps_fifo_and_byte_count_consistent() {
        let mut staged = StagedModules {
            cap: 10,
            ..Default::default()
        };
        staged.insert("a".into(), vec![0; 5]);
        staged.insert("b".into(), vec![0; 4]);
        staged.insert("a".into(), vec![0; 2]);
        assert_eq!(staged.bytes, 6);
        assert_eq!(staged.take("b").map(|bytes| bytes.len()), Some(4));
        assert_eq!(staged.take("a").map(|bytes| bytes.len()), Some(2));
        assert_eq!(staged.bytes, 0);
    }

    #[test]
    fn release_table_has_no_debug_routes() {
        let t = table();
        #[cfg(not(feature = "debug-channel"))]
        assert!(t
            .iter()
            .all(|r| r.channel == Channel::Release && !r.name.starts_with("host.debug.")));
        let mut names: Vec<_> = t.iter().map(|r| r.name).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), t.len(), "路由名重复");
    }

    #[test]
    fn trust_routes_are_trust_frame_only() {
        let mut online_count = 0usize;
        let mut registry_count = 0usize;
        for r in table() {
            if r.name.starts_with("host.online.") {
                online_count += 1;
            }
            if r.name.starts_with("host.registry.") {
                registry_count += 1;
            }
            if r.name.starts_with("host.trust.") || r.name.starts_with("host.online.") || r.name.starts_with("host.registry.") {
                assert_eq!(r.callers, Callers::TrustFrame, "{}", r.name);
                assert_eq!(r.channel, Channel::Release, "{}", r.name);
            }
        }
        assert_eq!(online_count, 17);
        assert_eq!(registry_count, 7);
    }

    #[test]
    fn shell_caller_cannot_invoke_registry_routes() {
        let state = crate::tests::state();
        *state.handshake.lock().unwrap() = Handshake::Ok;
        for cmd in ["host.registry.state.load", "host.registry.blob.download", "host.registry.meta.fetch"] {
            let err = dispatch(
                &state,
                &table(),
                cmd,
                &crate::origin("tauri"),
                Some(&state.shell_token),
                &InvokeBody::Json(json!({})),
            )
            .unwrap_err();
            assert_eq!(err, unknown(cmd));
        }
    }

    #[cfg(feature = "debug-channel")]
    #[test]
    fn debug_registry_root_is_trust_frame_and_debug_only() {
        let state = crate::tests::state();
        *state.handshake.lock().unwrap() = Handshake::Ok;
        let t = table();
        let route = t.iter().find(|r| r.name == "host.debug.registry.root").expect("调试根路由存在");
        assert_eq!(route.callers, Callers::TrustFrame);
        assert_eq!(route.channel, Channel::Debug);
        let err = dispatch(
            &state,
            &t,
            "host.debug.registry.root",
            &crate::origin("tauri"),
            Some(&state.shell_token),
            &InvokeBody::Json(json!({})),
        )
        .unwrap_err();
        assert_eq!(err, unknown("host.debug.registry.root"));
    }

    #[test]
    fn handshake_failure_closes_every_route_and_cannot_recover() {
        for body in [
            InvokeBody::Raw(vec![]),
            InvokeBody::Json(json!({"buildId": "wrong"})),
            InvokeBody::Json(
                json!({"buildId": consts::BUILD_ID, "manifestHash": consts::MANIFEST_HASH}),
            ),
            InvokeBody::Json(
                json!({"buildId": consts::BUILD_ID, "manifestHash": consts::MANIFEST_HASH, "frameworkVersion": format!("{}-mismatch", consts::FRAMEWORK_VERSION)}),
            ),
        ] {
            let state = crate::tests::state();
            let valid = InvokeBody::Json(
                json!({"buildId": consts::BUILD_ID, "manifestHash": consts::MANIFEST_HASH, "frameworkVersion": consts::FRAMEWORK_VERSION}),
            );
            assert!(handshake(&state, &body).is_err());
            assert!(handshake(&state, &valid).is_err());
            for route in table() {
                assert!(!allowed(
                    &route,
                    &state,
                    &crate::origin("tauri"),
                    Some(&state.shell_token)
                ));
                assert!(!allowed(
                    &route,
                    &state,
                    &crate::origin("trust"),
                    Some(&state.trust_token)
                ));
            }
        }
    }

    #[test]
    fn handshake_reports_the_native_framework_version() {
        let state = crate::tests::state();
        let valid = InvokeBody::Json(json!({
            "buildId": consts::BUILD_ID,
            "manifestHash": consts::MANIFEST_HASH,
            "frameworkVersion": consts::FRAMEWORK_VERSION,
        }));
        let result = handshake(&state, &valid).unwrap();
        assert_eq!(result["frameworkVersion"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn routes_require_handshake_and_their_own_caller_token() {
        let state = crate::tests::state();
        let t = table();
        for route in &t {
            assert_eq!(
                allowed(
                    route,
                    &state,
                    &crate::origin("tauri"),
                    Some(&state.shell_token)
                ),
                route.name == HANDSHAKE
            );
            assert!(!allowed(
                route,
                &state,
                &crate::origin("trust"),
                Some(&state.trust_token)
            ));
        }
        let valid = InvokeBody::Json(
            json!({"buildId": consts::BUILD_ID, "manifestHash": consts::MANIFEST_HASH, "frameworkVersion": consts::FRAMEWORK_VERSION}),
        );
        assert!(handshake(&state, &valid).is_ok());
        for route in &t {
            assert!(!allowed(route, &state, &crate::origin("tauri"), None));
            assert!(!allowed(
                route,
                &state,
                &crate::origin("tauri"),
                Some("wrong")
            ));
            assert_eq!(
                allowed(
                    route,
                    &state,
                    &crate::origin("tauri"),
                    Some(&state.shell_token)
                ),
                route.callers == Callers::Shell
            );
            assert_eq!(
                allowed(
                    route,
                    &state,
                    &crate::origin("trust"),
                    Some(&state.trust_token)
                ),
                route.callers == Callers::TrustFrame
            );
            assert!(!allowed(
                route,
                &state,
                &crate::origin("trust"),
                Some(&state.shell_token)
            ));
            assert!(!allowed(
                route,
                &state,
                &crate::origin("tauri"),
                Some(&state.trust_token)
            ));
            assert!(!allowed(route, &state, "", Some(&state.shell_token)));
            assert!(!allowed(route, &state, "", Some(&state.trust_token)));
        }
    }

    #[test]
    fn forged_payload_origin_does_not_override_native_source() {
        let state = crate::tests::state();
        *state.handshake.lock().unwrap() = Handshake::Ok;
        let command = "host.trust.load";
        let body = InvokeBody::Json(json!({"sourceOrigin": crate::origin("trust")}));
        let error = dispatch(
            &state,
            &table(),
            command,
            &crate::origin("tauri"),
            Some(&state.trust_token),
            &body,
        )
        .unwrap_err();
        assert_eq!(error, unknown(command));
    }
}
