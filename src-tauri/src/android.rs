// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Android 原生来源桥（TBD 3，doc-v1.7.0）。来源参数只能由 WebMessageListener 原生回调传入。
//!
//! 消息的解析与请求体限长在平台无关的 bridge_message.rs（桌面上也能测），这里只负责 JNI 与分派；
//! 超长或无法解析时也按消息开头的编号作答，前端不会永远等着（漏洞审计报告 P2-01／P2-17）。
#[cfg(target_os = "android")]
use crate::{bridge_message, routes, transport, HostState};
#[cfg(target_os = "android")]
use jni::{
    objects::{JObject, JString},
    sys::{jboolean, jstring, JNI_TRUE},
    JNIEnv,
};
#[cfg(target_os = "android")]
use serde_json::{json, Value};
#[cfg(target_os = "android")]
use std::sync::{Mutex, OnceLock};
#[cfg(target_os = "android")]
use tauri::Manager;

#[cfg(target_os = "android")]
static HOST: OnceLock<tauri::AppHandle> = OnceLock::new();

/// 配置变化由 Wry 原地重建；这里只协调被系统释放的主窗口。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Recovery {
    window_removed: bool,
    activity_ready: bool,
}

const MAX_RESTORE_RETRIES: u8 = 3;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum DestroyAction {
    None,
    ExitHeadless,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum RestoreOutcome {
    Done,
    RetryNow,
    WaitForActivity(u8),
    ExitError(u8),
}

struct RecoveryTracker {
    recovery: Option<Recovery>,
    restoring: bool,
    epoch: u64,
    failures: u8,
}

impl RecoveryTracker {
    const fn new() -> Self {
        Self {
            recovery: None,
            restoring: false,
            epoch: 0,
            failures: 0,
        }
    }

    fn should_schedule(&self) -> bool {
        !self.restoring
            && self
                .recovery
                .is_some_and(|s| s.window_removed && s.activity_ready)
    }

    fn begin_restore(&mut self) -> Option<u64> {
        if self.restoring {
            return None;
        }
        self.recovery
            .take_if(|s| s.window_removed && s.activity_ready)?;
        self.restoring = true;
        Some(self.epoch)
    }

    fn finish_restore(&mut self, attempt_epoch: u64, ok: bool) -> RestoreOutcome {
        self.restoring = false;
        if ok {
            self.failures = 0;
            return RestoreOutcome::Done;
        }
        self.failures = self.failures.saturating_add(1);
        if let Some(state) = self.recovery.as_mut() {
            // 建窗期间页面又被回收时，此次没有窗口会再发出退出事件。
            state.window_removed = true;
            if state.activity_ready {
                if self.failures >= MAX_RESTORE_RETRIES {
                    return RestoreOutcome::ExitError(self.failures);
                }
                return RestoreOutcome::RetryNow;
            }
            return RestoreOutcome::WaitForActivity(self.failures);
        }
        if self.epoch != attempt_epoch {
            // 建窗期间 Activity 已被结束（finishing = true），不复活已退出的窗口。
            return RestoreOutcome::Done;
        }
        if self.failures < MAX_RESTORE_RETRIES {
            // 同步建窗失败而当前 Activity 仍存活就绪：须保持 activity_ready = true 以便立即继续重试。
            self.recovery = Some(Recovery {
                window_removed: true,
                activity_ready: true,
            });
            RestoreOutcome::RetryNow
        } else {
            RestoreOutcome::ExitError(self.failures)
        }
    }

    fn on_exit_requested(&mut self) -> (bool, bool) {
        if let Some(state) = self.recovery.as_mut() {
            state.window_removed = true;
            (true, self.should_schedule())
        } else {
            (false, false)
        }
    }

    fn on_activity_created(&mut self) -> bool {
        if let Some(state) = self.recovery.as_mut() {
            state.activity_ready = true;
        }
        self.should_schedule()
    }

    fn on_activity_destroyed(&mut self, finishing: bool) -> DestroyAction {
        self.epoch = self.epoch.wrapping_add(1);
        if finishing {
            // 新页面还没来得及建窗就被关闭时，旧窗口的退出事件可能已经处理完毕。
            let headless = self.recovery.take().is_some_and(|s| s.window_removed) || self.restoring;
            if headless {
                DestroyAction::ExitHeadless
            } else {
                DestroyAction::None
            }
        } else {
            self.recovery
                .get_or_insert(Recovery {
                    window_removed: false,
                    activity_ready: false,
                })
                .activity_ready = false;
            DestroyAction::None
        }
    }
}

#[cfg(target_os = "android")]
static TRACKER: Mutex<RecoveryTracker> = Mutex::new(RecoveryTracker::new());

#[cfg(target_os = "android")]
fn restore_when_ready(app: &tauri::AppHandle) {
    if !TRACKER.lock().unwrap().should_schedule() {
        return;
    }
    // 退出事件仍持有插件锁。另投一次事件，在运行时释放旧窗口后再创建新窗口。
    let app = app.clone();
    std::thread::spawn(move || {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(epoch) = TRACKER.lock().unwrap().begin_restore() else {
                return;
            };
            match crate::create_main_window(&handle) {
                Ok(()) => {
                    TRACKER.lock().unwrap().finish_restore(epoch, true);
                }
                Err(error) => match TRACKER.lock().unwrap().finish_restore(epoch, false) {
                    RestoreOutcome::Done => {}
                    RestoreOutcome::RetryNow => restore_when_ready(&handle),
                    RestoreOutcome::WaitForActivity(failures) => {
                        eprintln!("[宿主] 恢复 Android 主窗口失败，等待下次 Activity 就绪（第 {failures} 次）：{error}");
                    }
                    RestoreOutcome::ExitError(failures) => {
                        eprintln!("[宿主] 连续 {failures} 次恢复 Android 主窗口失败：{error}");
                        handle.exit(1);
                    }
                },
            }
        });
    });
}

#[cfg(target_os = "android")]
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
                let (prevent, schedule) = TRACKER.lock().unwrap().on_exit_requested();
                if prevent {
                    api.prevent_exit();
                }
                if schedule {
                    restore_when_ready(app);
                }
            }
        })
        .build()
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_io_weftale_app_MainActivity_nativeActivityCreated(
    _env: JNIEnv,
    _this: JObject,
) {
    let schedule = TRACKER.lock().unwrap().on_activity_created();
    if schedule {
        if let Some(app) = HOST.get() {
            restore_when_ready(app);
        }
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_io_weftale_app_MainActivity_nativeActivityDestroyed(
    _env: JNIEnv,
    _this: JObject,
    finishing: jboolean,
) {
    let action = TRACKER
        .lock()
        .unwrap()
        .on_activity_destroyed(finishing == JNI_TRUE);
    if action == DestroyAction::ExitHeadless {
        if let Some(app) = HOST.get() {
            app.exit(0);
        }
    }
}

#[cfg(target_os = "android")]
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
#[cfg(target_os = "android")]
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_restore_keeps_activity_ready_and_retries_until_success_or_limit() {
        let mut tracker = RecoveryTracker::new();
        assert_eq!(tracker.on_activity_destroyed(false), DestroyAction::None);
        assert_eq!(tracker.on_exit_requested(), (true, false));
        assert!(tracker.on_activity_created());

        // 第 1 次建窗同步失败：Activity 仍就绪，必须保留 activity_ready = true 并允许重试
        let e1 = tracker.begin_restore().unwrap();
        assert_eq!(tracker.finish_restore(e1, false), RestoreOutcome::RetryNow);
        assert!(tracker.should_schedule());

        // 第 2 次重试后恢复成功：清零连续失败计数
        let e2 = tracker.begin_restore().unwrap();
        assert_eq!(tracker.finish_restore(e2, true), RestoreOutcome::Done);
        assert!(!tracker.should_schedule());
        assert_eq!(tracker.failures, 0);

        // 连续达到 MAX_RESTORE_RETRIES 次失败后明确退出，不无限投递任务
        assert_eq!(tracker.on_activity_destroyed(false), DestroyAction::None);
        assert_eq!(tracker.on_exit_requested(), (true, false));
        assert!(tracker.on_activity_created());
        for _ in 0..(MAX_RESTORE_RETRIES - 1) {
            let e = tracker.begin_restore().unwrap();
            assert_eq!(tracker.finish_restore(e, false), RestoreOutcome::RetryNow);
        }
        let last = tracker.begin_restore().unwrap();
        assert_eq!(
            tracker.finish_restore(last, false),
            RestoreOutcome::ExitError(MAX_RESTORE_RETRIES)
        );
    }

    #[test]
    fn destroy_during_failed_restore_waits_for_next_activity_or_finishes() {
        let mut tracker = RecoveryTracker::new();
        tracker.on_activity_destroyed(false);
        tracker.on_exit_requested();
        assert!(tracker.on_activity_created());

        // 建窗过程中又触发了非结束销毁：失败后等待下次 onCreate
        let e1 = tracker.begin_restore().unwrap();
        assert_eq!(tracker.on_activity_destroyed(false), DestroyAction::None);
        assert_eq!(
            tracker.finish_restore(e1, false),
            RestoreOutcome::WaitForActivity(1)
        );
        assert!(!tracker.should_schedule());
        assert!(tracker.on_activity_created());

        // 建窗过程中触发正常退出（finishing = true）：报告无窗退出，且失败后不复活
        let e2 = tracker.begin_restore().unwrap();
        assert_eq!(tracker.on_activity_destroyed(true), DestroyAction::ExitHeadless);
        assert_eq!(tracker.finish_restore(e2, false), RestoreOutcome::Done);
        assert!(!tracker.should_schedule());
    }
}
