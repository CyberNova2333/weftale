// 发布构建在 Windows 上不额外弹出控制台窗口；调试渠道保留，便于看输出。
#![cfg_attr(not(feature = "debug-channel"), windows_subsystem = "windows")]

fn main() {
    tauri_adv_framework_lib::run()
}
