// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Android 原生来源桥（TBD 3，doc-v1.7.0）。来源参数只能由 WebMessageListener 原生回调传入。
//!
//! 消息的解析与请求体限长在平台无关的 bridge_message.rs（桌面上也能测），这里只负责 JNI 与分派；
//! 超长或无法解析时也按消息开头的编号作答，前端不会永远等着（漏洞审计报告 P2-01／P2-17）。
use crate::{bridge_message, routes, transport, HostState};
use jni::{
    objects::{JObject, JString},
    sys::{jboolean, jstring, JNI_TRUE},
    JNIEnv,
};
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

static HOST: OnceLock<tauri::AppHandle> = OnceLock::new();

/// 配置变化由 Wry 原地重建；这里只协调被系统释放的主窗口。
struct Recovery {
    window_removed: bool,
    activity_ready: bool,
}

static RECOVERY: Mutex<Option<Recovery>> = Mutex::new(None);

fn restore_when_ready(app: &tauri::AppHandle) {
    let ready = |state: &Recovery| state.window_removed && state.activity_ready;
    if !RECOVERY.lock().unwrap().as_ref().is_some_and(ready) {
        return;
    }
    // 退出事件仍持有插件锁。另投一次事件，在运行时释放旧窗口后再创建新窗口。
    let app = app.clone();
    std::thread::spawn(move || {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if RECOVERY.lock().unwrap().take_if(|s| ready(s)).is_none() {
                return;
            }
            if let Err(error) = crate::create_main_window(&handle) {
                // 建窗期间页面又被回收时，此次没有窗口会再发出退出事件。
                // 保留下一次返回的机会，等最新的 Activity 和窗口状态都就绪。
                let mut recovery = RECOVERY.lock().unwrap();
                if let Some(state) = recovery.as_mut() {
                    state.window_removed = true;
                    drop(recovery);
                    restore_when_ready(&handle);
                } else {
                    drop(recovery);
                    eprintln!("[宿主] 无法恢复 Android 主窗口：{error}");
                    handle.exit(1);
                }
            }
        });
    });
}

pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("host-bridge")
        .setup(|app, _| {
            let _ = HOST.set(app.clone());
            Ok(())
        })
        .on_event(|app, event| {
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                if let Some(state) = RECOVERY.lock().unwrap().as_mut() {
                    api.prevent_exit();
                    state.window_removed = true;
                }
                restore_when_ready(app);
            }
        })
        .build()
}

#[no_mangle]
pub extern "system" fn Java_io_weftale_app_MainActivity_nativeActivityCreated(
    _env: JNIEnv,
    _this: JObject,
) {
    if let Some(state) = RECOVERY.lock().unwrap().as_mut() {
        state.activity_ready = true;
    }
    if let Some(app) = HOST.get() {
        restore_when_ready(app);
    }
}

#[no_mangle]
pub extern "system" fn Java_io_weftale_app_MainActivity_nativeActivityDestroyed(
    _env: JNIEnv,
    _this: JObject,
    finishing: jboolean,
) {
    let mut recovery = RECOVERY.lock().unwrap();
    if finishing == JNI_TRUE {
        // 新页面还没来得及建窗就被关闭时，旧窗口的退出事件可能已经处理完毕。
        let headless = recovery.take().is_some_and(|s| s.window_removed);
        drop(recovery);
        if headless {
            if let Some(app) = HOST.get() {
                app.exit(0);
            }
        }
    } else {
        recovery
            .get_or_insert(Recovery {
                window_removed: false,
                activity_ready: false,
            })
            .activity_ready = false;
    }
}

fn dispatch(source: &str, message: &str) -> Value {
    let request = match bridge_message::parse(message) {
        Ok(request) => request,
        Err(error) => {
            return json!({"id": bridge_message::leading_id(message), "ok": false, "error": error})
        }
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
pub extern "system" fn Java_io_weftale_app_HostBridge_nativeInvoke(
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
