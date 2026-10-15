//! 编译期核对前端产物（设计文稿 TBD 1，doc-v1.5.1）。
//!
//! 读取 `../dist/rpm.json`，把 buildChannel、manifestHash、buildId，以及 rpm.json 与 boot 模块的
//! SHA-256 编成 Rust 常量；buildChannel 与 Cargo 特性 `debug-channel` 不一致即拒绝编译。
use sha2::{Digest, Sha256};
use std::{env, fs, path::Path};

fn hex(bytes: &[u8]) -> String {
    format!(
        "sha256:{}",
        Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}

fn main() {
    let dist = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../dist");
    // 任一分块变化都要重新嵌入资源与计算启动常量，不能只跟踪 HTML 和 RPM。
    println!("cargo:rerun-if-changed={}", dist.display());
    let debug = env::var_os("CARGO_FEATURE_DEBUG_CHANNEL").is_some();

    let rpm_bytes = fs::read(dist.join("rpm.json"))
        .expect("缺少 dist/rpm.json：请先构建前端（npm run build:debug 或 build:release）");
    let rpm: serde_json::Value =
        serde_json::from_slice(&rpm_bytes).expect("dist/rpm.json 不是合法 JSON");
    let field = |k: &str| {
        rpm[k]
            .as_str()
            .unwrap_or_else(|| panic!("dist/rpm.json 缺少 {k}"))
            .to_string()
    };
    let channel = field("buildChannel");
    let manifest_hash = field("manifestHash");
    let build_id = field("buildId");
    match (channel.as_str(), debug) {
        ("debug", true) | ("release", false) => {}
        _ => panic!(
            "前端 buildChannel（{channel}）与 Cargo 特性 debug-channel（{debug}）不一致：拒绝编译"
        ),
    }

    // boot 模块：index.html 里唯一的 type=module 脚本
    let html = fs::read_to_string(dist.join("index.html")).expect("缺少 dist/index.html");
    let src = html
        .split("<script")
        .filter(|s| s.contains("type=\"module\""))
        .filter_map(|s| s.split("src=\"").nth(1).and_then(|r| r.split('"').next()))
        .next()
        .expect("dist/index.html 里找不到 boot 模块")
        .trim_start_matches('/')
        .to_string();
    let boot_bytes = fs::read(dist.join(&src)).unwrap_or_else(|_| panic!("读不到 boot 模块 {src}"));

    let consts = format!(
        "pub const BUILD_CHANNEL: &str = {channel:?};\n\
         pub const BUILD_ID: &str = {build_id:?};\n\
         pub const MANIFEST_HASH: &str = {manifest_hash:?};\n\
         pub const RPM_SHA256: &str = {:?};\n\
         pub const BOOT_PATH: &str = {src:?};\n\
         pub const BOOT_SHA256: &str = {:?};\n",
        hex(&rpm_bytes),
        hex(&boot_bytes),
    );
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("build_consts.rs"),
        consts,
    )
    .expect("写入编译期常量失败");
    tauri_build::build();
}
