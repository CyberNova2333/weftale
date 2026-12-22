// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Tauri 宿主（设计文稿 §15.7、§16.10、§22、TBD 1／3／16，doc-v1.5.1）。
//!
//! - **信任锚**：编译期常量记下前端 rpm.json 与 boot 模块的 SHA-256；启动时先自检内嵌资源，
//!   boot 握手上报 buildId／manifestHash，不符则关闭全部路由（A2）。
//! - **路由白名单**：前端只能调用 `routes.rs` 静态表里的路由；每条路由限定调用方（外壳源／信任页源）
//!   与渠道（release／debug）。口令每次启动随机生成，经初始化脚本只交给对应源。
//!   原生传输层单独提供真实来源，路由层同时核验来源、口令与握手（doc-v1.7.0）。
//! - **调试接口**：调试路由与开发者工具只在 `debug-channel` 特性下编译进来，release 里根本不存在。
//! - **信任页**：自定义协议 `trust` 提供独立源；信任存储由本侧持有，只有信任页源的路由可读写（TS1–TS3）。
//! - **包内代码**：经自定义协议 `advmod` 执行（§8.9 代价 2）。
//! - 能力配置不授予任何 Tauri 核心插件权限。

#[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod android;
// Android 桥的消息解析与限长：与平台无关，桌面上也编译以便测试
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod bridge_message;
#[cfg(feature = "debug-channel")]
mod debug;
mod fsguard;
mod limits;
mod online_vault;
mod owner;
mod pack_writer;
mod packs;
mod registry_store;
mod routes;
mod transport;
mod trust_store;

use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;
#[cfg(not(target_os = "android"))]
use std::sync::Arc;
#[cfg(target_os = "android")]
use std::sync::Arc;
use std::sync::{Mutex, OnceLock};
use tauri::{http, Manager};

pub mod consts {
    include!(concat!(env!("OUT_DIR"), "/build_consts.rs"));
}

/// 调用方口令所在的请求头。
pub const TOKEN_HEADER: &str = "adv-caller-token";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Handshake {
    Pending,
    Ok,
    Failed,
}

pub struct HostState {
    pub shell_token: String,
    pub trust_token: String,
    pub self_check_ok: bool,
    pub handshake: Mutex<Handshake>,
    pub trust_file: Option<PathBuf>,
    pub trust_write: Mutex<()>,
    /// Registry 独立持久化状态与归档缓存（仅 TrustFrame 路由可达，商店 P3）。
    pub registry_file: Option<PathBuf>,
    pub registry_lock: Mutex<()>,
    pub registry_blobs_dir: Option<PathBuf>,
    pub registry_verified_blobs: Mutex<registry_store::VerifiedBlobs>,
    pub registry_launch_intent: Mutex<Option<String>>,
    /// Online 宿主持有凭据保险库文件（仅 TrustFrame 路由可达，doc-v1.129.0）。
    pub online_vault_file: Option<PathBuf>,
    pub online_vault_lock: Arc<Mutex<()>>,
    /// Phase 5 第 2 批：热更新流式下载任务表（仅 TrustFrame 路由可达，doc-v1.130.0）。
    pub hotfix_downloads: Mutex<online_vault::HotfixDownloads>,
    /// Phase 5 第 4 批：支付秘密暂存与回环回调会话表（仅 TrustFrame 路由可达，doc-v1.132.0）。
    pub payment_sessions: Arc<Mutex<online_vault::PaymentSessions>>,
    /// 已暂存、尚未被 import 取走的包内模块（地址一次性，见 routes::StagedModules）。
    pub modules: Mutex<routes::StagedModules>,
    /// 应用数据目录下的 packs/（附录 D Q27）。
    pub packs_dir: Option<PathBuf>,
    /// 宿主发出的外部包句柄 → 路径；前端只拿句柄，不能传路径。
    pub pack_handles: Mutex<packs::Handles>,
    pub pack_writes: Mutex<HashMap<String, pack_writer::PendingPack>>,
    /// 原生文件选择器；桌面端由 setup 注入。
    pub picker: OnceLock<packs::Picker>,
}

pub fn sha256_tagged(bytes: &[u8]) -> String {
    format!(
        "sha256:{}",
        Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}

pub(crate) fn random_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("取不到系统随机数");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 自定义协议在各平台上的源：Windows 与 Android 为 http://<scheme>.localhost，其余为 <scheme>://localhost。
pub fn origin(scheme: &str) -> String {
    if cfg!(any(windows, target_os = "android")) {
        format!("http://{scheme}.localhost")
    } else {
        format!("{scheme}://localhost")
    }
}

/// 只在指定源（可选：只在顶层文档）留下口令的初始化脚本。立即执行，口令只出现在函数体里。
fn token_script(origin: &str, token: &str, top_only: bool) -> String {
    let o = serde_json::to_string(origin).unwrap();
    let top = if top_only {
        "if(window.top!==window)return;"
    } else {
        ""
    };
    format!("(function(){{{top}if(location.origin!=={o})return;Object.defineProperty(window,'__ADV_CALLER_TOKEN__',{{value:'{token}'}});}})();")
}

fn bridge_script() -> String {
    #[cfg(target_os = "android")]
    let script = include_str!("android-bridge.js");
    #[cfg(not(target_os = "android"))]
    let script = include_str!("protocol-bridge.js");
    script
        .replace(
            "__SHELL_ORIGIN__",
            &serde_json::to_string(&origin("tauri")).unwrap(),
        )
        .replace(
            "__TRUST_ORIGIN__",
            &serde_json::to_string(&origin("trust")).unwrap(),
        )
        .replace(
            "__IPC_URL__",
            &serde_json::to_string(&format!("{}/invoke", origin("advipc"))).unwrap(),
        )
}

/// 启动自检：内嵌的 rpm.json 与 boot 模块必须与编译期记下的哈希一致（A2）。
fn self_check<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    let resolver = app.asset_resolver();
    let ok = |path: &str, expected: &str| {
        resolver
            .get(path.to_string())
            .is_some_and(|a| sha256_tagged(&a.bytes) == expected)
    };
    ok("rpm.json", consts::RPM_SHA256) && ok(consts::BOOT_PATH, consts::BOOT_SHA256)
}

fn respond(
    status: u16,
    mime: &str,
    body: Vec<u8>,
    extra: &[(&str, String)],
) -> http::Response<Cow<'static, [u8]>> {
    let mut builder = http::Response::builder()
        .status(status)
        .header("Content-Type", mime);
    for (k, v) in extra {
        builder = builder.header(*k, v.as_str());
    }
    builder.body(Cow::Owned(body)).unwrap()
}

fn not_found() -> http::Response<Cow<'static, [u8]>> {
    respond(404, "text/plain", Vec::new(), &[])
}

/// 信任页源：只提供 trust.html 及其 assets/ 下的资源（TBD 16 I2）。
fn serve_trust<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &http::Request<Vec<u8>>,
) -> http::Response<Cow<'static, [u8]>> {
    let path = request.uri().path();
    let asset = match path {
        "/" | "/trust.html" => "trust.html".to_string(),
        p if p.starts_with("/assets/") && !p.contains("..") => {
            p.trim_start_matches('/').to_string()
        }
        _ => return not_found(),
    };
    let resolver = app.asset_resolver();
    // get() 对缺失路径会回退到 index.html；独立信任源不能使用这个外壳回退。
    if !resolver
        .iter()
        .any(|(key, _)| key.as_ref() == format!("/{asset}"))
    {
        return not_found();
    }
    let Some(a) = resolver.get(asset) else {
        return not_found();
    };
    let shell = origin("tauri");
    let csp = format!("default-src 'self'; connect-src advipc: http://advipc.localhost; style-src 'self' 'unsafe-inline'; frame-ancestors {shell}");
    respond(
        200,
        &a.mime_type,
        a.bytes,
        &[
            ("Content-Security-Policy", csp),
            ("X-Content-Type-Options", "nosniff".to_string()),
            ("Cache-Control", "no-store".to_string()),
        ],
    )
}

/// 包内代码源：只提供经 host.module.stage 暂存的模块（§8.9 代价 2）。
fn serve_module<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &http::Request<Vec<u8>>,
) -> http::Response<Cow<'static, [u8]>> {
    let id = request
        .uri()
        .path()
        .trim_start_matches('/')
        .trim_end_matches(".js");
    let state = app.state::<HostState>();
    // 地址一次性：取走即从暂存表删除，字节随响应移交，不再复制（漏洞审计报告 P1-03）
    let Some(bytes) = state.modules.lock().unwrap().take(id) else {
        return not_found();
    };
    respond(
        200,
        "text/javascript",
        bytes,
        &[
            ("Access-Control-Allow-Origin", origin("tauri")),
            ("X-Content-Type-Options", "nosniff".to_string()),
            ("Cache-Control", "no-store".to_string()),
        ],
    )
}

/// 首次启动与 Android 系统回收页面后的重建使用相同的窗口、来源和初始化脚本。
fn create_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let state = app.state::<HostState>();
    let shell_script = token_script(&origin("tauri"), &state.shell_token, true);
    let trust_script = token_script(&origin("trust"), &state.trust_token, false);
    // 主窗口由这里创建（配置里 create: false），为的是挂上按源口令脚本
    let config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .expect("配置里缺主窗口");
    // 调试渠道在 Windows 上另开 WebView2 远程调试端口：test/host 下的冒烟与共用契约脚本经 CDP 连接（TBD 3 C3）
    #[cfg_attr(
        not(all(feature = "debug-channel", target_os = "windows")),
        allow(unused_mut)
    )]
    let mut window = tauri::WebviewWindowBuilder::from_config(app, &config)?
        .on_web_resource_request(|request, response| {
            if request.uri().path() == "/codec-sandbox.html" {
                *response.body_mut() =
                    Cow::Borrowed(include_bytes!("../../dist/codec-sandbox.html"));
                response.headers_mut().remove(http::header::CONTENT_LENGTH);
                response.headers_mut().insert(
                    http::header::CONTENT_SECURITY_POLICY,
                    http::HeaderValue::from_static(include_str!("../../dist/codec-sandbox.csp")),
                );
            }
        })
        .initialization_script(&shell_script)
        .initialization_script_for_all_frames(&trust_script)
        .initialization_script_for_all_frames(bridge_script());
    // 自定义参数会取代 wry 的默认值，故保留它默认关掉的三个组件
    #[cfg(all(feature = "debug-channel", target_os = "windows"))]
    {
        window = window.additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9437",
        );
    }
    window.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::init());
    #[cfg(not(target_os = "android"))]
    let builder = {
        // 异步协议：路由在固定大小的工作线程池里分派，原生对话框等阻塞调用不会卡住界面线程；
        // 排队已满即直接答「宿主繁忙」，不为每个请求新开线程（漏洞审计报告 P2-01）
        let pool = transport::Pool::new(Arc::new(routes::table()));
        builder.register_asynchronous_uri_scheme_protocol("advipc", move |ctx, request, responder| {
            pool.submit(ctx.app_handle().clone(), request, responder);
        })
    };
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    builder
        .register_uri_scheme_protocol("trust", |ctx, request| {
            serve_trust(ctx.app_handle(), &request)
        })
        .register_uri_scheme_protocol("advmod", |ctx, request| {
            serve_module(ctx.app_handle(), &request)
        })
        .setup(|app| {
            let self_check_ok = self_check(app.handle());
            if !self_check_ok {
                eprintln!("[宿主] 内嵌资源与编译期记录不符：拒绝启动，关闭全部路由");
            }
            let state = HostState {
                shell_token: random_token(),
                trust_token: random_token(),
                self_check_ok,
                handshake: Mutex::new(if self_check_ok {
                    Handshake::Pending
                } else {
                    Handshake::Failed
                }),
                trust_file: app
                    .path()
                    .app_local_data_dir()
                    .ok()
                    .map(|d| d.join("trust-store.json")),
                trust_write: Mutex::new(()),
                registry_file: app
                    .path()
                    .app_local_data_dir()
                    .ok()
                    .map(|d| d.join("registry-state.json")),
                registry_lock: Mutex::new(()),
                registry_blobs_dir: app
                    .path()
                    .app_local_data_dir()
                    .ok()
                    .map(|d| d.join("registry-blobs")),
                registry_verified_blobs: Mutex::default(),
                registry_launch_intent: Mutex::new(
                    registry_store::collect_launch_intent_from_args(std::env::args()),
                ),
                online_vault_file: app
                    .path()
                    .app_local_data_dir()
                    .ok()
                    .map(|d| d.join("online-vault.json")),
                online_vault_lock: Arc::new(Mutex::new(())),
                hotfix_downloads: Mutex::default(),
                payment_sessions: Arc::new(Mutex::default()),
                modules: Mutex::default(),
                packs_dir: app.path().app_local_data_dir().ok().map(|d| d.join("packs")),
                pack_handles: Mutex::default(),
                pack_writes: Mutex::new(HashMap::new()),
                picker: OnceLock::new(),
            };
            #[cfg(desktop)]
            {
                use tauri_plugin_dialog::DialogExt;
                let handle = app.handle().clone();
                let _ = state.picker.set(Box::new(move |form| {
                    let dialog = handle.dialog().file();
                    let picked = match form {
                        packs::Form::Directory => dialog.blocking_pick_folder(),
                        packs::Form::Zip => dialog.add_filter("ZIP", &["zip"]).blocking_pick_file(),
                    };
                    picked.and_then(|p| p.into_path().ok())
                }));
            }
            // 崩溃留下的暂存残留（附录 D Q48 修订、Q76）与上轮遗留热更新缓存文件：启动时同步收集名单，再另起线程安全清除
            if let Some(dir) = &state.packs_dir {
                let orphans = pack_writer::orphans(dir);
                let stale_hotfix = online_vault::stale_hotfix_files(dir);
                if !orphans.is_empty() {
                    std::thread::spawn(move || pack_writer::remove_orphans(orphans));
                }
                if !stale_hotfix.is_empty() {
                    std::thread::spawn(move || online_vault::remove_stale_hotfix_files(stale_hotfix));
                }
            }
            app.manage(state);
            create_main_window(app.handle())?;
            Ok(())
        })
        // 框架路由不在 Tauri 默认 IPC 中注册，不能绕到来源信息不完整的备用通道。
        .invoke_handler(|_| false)
        .run(tauri::generate_context!())
        .expect("Tauri 宿主启动失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn state() -> HostState {
        HostState {
            shell_token: random_token(),
            trust_token: random_token(),
            self_check_ok: true,
            handshake: Mutex::new(Handshake::Pending),
            trust_file: None,
            trust_write: Mutex::new(()),
            registry_file: None,
            registry_lock: Mutex::new(()),
            registry_blobs_dir: None,
            registry_verified_blobs: Mutex::default(),
            registry_launch_intent: Mutex::new(None),
            online_vault_file: None,
            online_vault_lock: Arc::new(Mutex::new(())),
            hotfix_downloads: Mutex::default(),
            payment_sessions: Arc::new(Mutex::default()),
            modules: Mutex::default(),
            packs_dir: None,
            pack_handles: Mutex::default(),
            pack_writes: Mutex::new(HashMap::new()),
            picker: OnceLock::new(),
        }
    }

    #[test]
    fn tokens_are_random_hex() {
        let (a, b) = (random_token(), random_token());
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn token_script_guards_origin() {
        let s = token_script("http://tauri.localhost", "ab12", true);
        assert!(
            s.contains(r#"location.origin!=="http://tauri.localhost""#),
            "{s}"
        );
        assert!(s.contains("window.top!==window"));
        let t = token_script("http://trust.localhost", "cd34", false);
        assert!(!t.contains("window.top"));
    }

    #[test]
    fn sha256_format() {
        assert_eq!(
            sha256_tagged(b""),
            "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn serve_responses_include_security_headers() {
        let resp = respond(
            200,
            "text/javascript",
            Vec::new(),
            &[
                ("X-Content-Type-Options", "nosniff".to_string()),
                ("Cache-Control", "no-store".to_string()),
            ],
        );
        assert_eq!(resp.headers().get("X-Content-Type-Options").unwrap(), "nosniff");
        assert_eq!(resp.headers().get("Cache-Control").unwrap(), "no-store");
    }
}
