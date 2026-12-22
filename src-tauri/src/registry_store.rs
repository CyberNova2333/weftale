// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Registry v1 宿主持有独立状态、白名单元数据抓取与受控归档下载（§15.3 / §16.10 商店 P3）。
//!
//! - 所有路由强制限定 `Callers::TrustFrame` 与 `Channel::Release`，外壳与扩展不可直接触达；
//! - `registry-state.json` 与个人 `trust-store.json` 物理隔离，跨进程文件锁 + `no_follow` + 独占随机 `.tmp` 原子 CAS；
//! - 远端商店下载禁用自动重定向，逐跳手工校验目标域名（仅限 github.com 与 GitHub 官方资产 CDN）、HTTPS、无内嵌凭据、精确字节数与 SHA-256。

use crate::{fsguard, HostState};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};
use tauri::ipc::InvokeBody;
use tauri::Url;

const VERIFIED_BLOB_CACHE_MAX: usize = 16;
const VERIFIED_BLOB_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq, Eq)]
struct BlobFileFingerprint {
    size: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    unix_id: (u64, u64, i64, i64),
}

impl BlobFileFingerprint {
    fn from_meta(meta: &fs::Metadata) -> Self {
        #[cfg(unix)]
        let unix_id = {
            use std::os::unix::fs::MetadataExt;
            (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
        };
        Self {
            size: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            unix_id,
        }
    }
}

struct VerifiedBlobEntry {
    fingerprint: BlobFileFingerprint,
    verified_at: Instant,
}

/// 已通过单句柄整文件 SHA-256 校验的本地归档指纹缓存（H-15）：
/// 避免 16 MiB 分块读每片重哈希整包（256 MiB 放大至 4 GiB），且不滞留任何 OS 文件句柄。
#[derive(Default)]
pub struct VerifiedBlobs {
    entries: HashMap<String, VerifiedBlobEntry>,
    #[cfg(test)]
    pub full_hash_count: u64,
}

impl VerifiedBlobs {
    fn is_valid(&self, hex: &str, fp: &BlobFileFingerprint) -> bool {
        self.entries
            .get(hex)
            .map(|e| e.fingerprint == *fp && e.verified_at.elapsed() < VERIFIED_BLOB_TTL)
            .unwrap_or(false)
    }

    fn record(&mut self, hex: String, fp: BlobFileFingerprint) {
        self.entries.retain(|_, v| v.verified_at.elapsed() < VERIFIED_BLOB_TTL);
        if self.entries.len() >= VERIFIED_BLOB_CACHE_MAX && !self.entries.contains_key(&hex) {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.verified_at)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(
            hex,
            VerifiedBlobEntry {
                fingerprint: fp,
                verified_at: Instant::now(),
            },
        );
    }

    fn invalidate(&mut self, hex: &str) {
        self.entries.remove(hex);
    }

    fn clear(&mut self) {
        self.entries.clear();
    }
}

pub const MAX_REGISTRY_STATE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_META_BYTES: u64 = 4 * 1024 * 1024;
const MAX_BLOB_BYTES: u64 = crate::limits::FILE_BYTES;
const MAX_BLOB_READ_CHUNK: u64 = 16 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);

const DEFAULT_META_BASE: &str = "https://shop.weftale.cbnv.me";
const DEFAULT_RELEASE_BASE: &str = "https://github.com/CyberNova2333/weftale-extension-shop/releases/download";
const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

fn map_body<'a>(body: &'a InvokeBody) -> Result<&'a Map<String, Value>, String> {
    match body {
        InvokeBody::Json(Value::Object(m)) => Ok(m),
        _ => Err("Registry 宿主请求体须为 JSON 对象".into()),
    }
}

fn required_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    map.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少必填字段：{key}"))
}

fn is_lower_hex_64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn normalize_sha256_hex(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix("sha256:").unwrap_or(trimmed);
    if !is_lower_hex_64(hex) {
        return Err("SHA-256 摘要格式无效，须为 64 位小写十六进制".into());
    }
    Ok(hex.to_string())
}

fn is_valid_package_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 3 || bytes.len() > 128 || id.contains("..") {
        return false;
    }
    let parts: Vec<&str> = id.split('.').collect();
    parts.len() >= 2
        && parts.iter().all(|seg| {
            !seg.is_empty()
                && seg.split('-').all(|sub| {
                    !sub.is_empty() && sub.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                })
        })
}

fn is_valid_meta_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 256 || path.contains('\\') || path.contains("..") || path.contains('?') || path.contains('#') {
        return false;
    }
    if path == "v1/head.json" || path == "v1/revocations.json" {
        return true;
    }
    if let Some(rest) = path.strip_prefix("v1/roots/") {
        if let Some(digits) = rest.strip_suffix(".json") {
            return !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) && !digits.starts_with('0');
        }
        return false;
    }
    if let Some(rest) = path.strip_prefix("v1/objects/sha256/") {
        if let Some(hex) = rest.strip_suffix(".json") {
            return is_lower_hex_64(hex);
        }
        return false;
    }
    if let Some(rest) = path.strip_prefix("v1/catalog/chunks/") {
        if let Some(hex) = rest.strip_suffix(".json") {
            return is_lower_hex_64(hex);
        }
        return false;
    }
    false
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower == "::1" || lower == "[::1]" {
        return true;
    }
    if let Ok(ip) = lower.parse::<std::net::Ipv4Addr>() {
        return ip.is_loopback();
    }
    false
}

fn validate_download_url(raw: &str, allowed_hosts: &[&str], allow_http_loopback: bool) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| "下载地址格式无效".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("下载地址不得包含内嵌凭据".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "下载地址缺少主机名".to_string())?
        .to_ascii_lowercase();
    let scheme = parsed.scheme();
    let scheme_ok = scheme == "https" || (allow_http_loopback && scheme == "http" && is_loopback_host(&host));
    if !scheme_ok {
        return Err("归档下载必须使用 HTTPS".into());
    }
    if !allow_http_loopback && (host.parse::<std::net::IpAddr>().is_ok() || is_loopback_host(&host)) {
        return Err("归档下载禁止直连 IP 或本机回环地址".into());
    }
    if !allowed_hosts.iter().any(|h| h.eq_ignore_ascii_case(&host)) {
        return Err(format!("归档下载域名不在允许白名单内：{host}"));
    }
    Ok(parsed)
}

fn read_state_unlocked(file: &Path) -> Result<Value, String> {
    match fs::symlink_metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(e) => return Err(e.to_string()),
        Ok(m) if m.file_type().is_symlink() => return Err("Registry 状态文件不得为符号链接".into()),
        Ok(_) => {}
    }
    let mut input = fsguard::no_follow(fs::OpenOptions::new().read(true))
        .open(file)
        .map_err(|e| e.to_string())?;
    fsguard::check_regular(&input)?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut input)
        .take(MAX_REGISTRY_STATE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_REGISTRY_STATE_BYTES {
        return Err("Registry 状态超出 16 MiB 上限".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Registry 状态文件已损坏".to_string())
}

fn with_state_lock<T>(
    file: &Path,
    mutex: &std::sync::Mutex<()>,
    f: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = mutex.lock().map_err(|_| "Registry 状态锁不可用".to_string())?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut lock_opts = fs::OpenOptions::new();
    lock_opts.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        lock_opts.mode(0o600);
    }
    let lock_file = fsguard::no_follow(&mut lock_opts)
        .open(file.with_extension("json.lock"))
        .map_err(|e| e.to_string())?;
    fsguard::check_regular(&lock_file)?;
    lock_file.lock().map_err(|e| e.to_string())?;
    f(file)
}

/// 读取独立持久化文件 `registry-state.json`（仅 TrustFrame）。
pub fn state_load(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let Some(file) = &state.registry_file else {
        return Err("取不到应用本地数据目录".into());
    };
    with_state_lock(file, &state.registry_lock, read_state_unlocked)
}

/// 原子 CAS 更新 `registry-state.json`（仅 TrustFrame）。
pub fn state_cas(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let map = map_body(body)?;
    let expected = map.get("expected").ok_or("缺少 expected 快照")?;
    let next = map.get("next").ok_or("缺少 next 快照")?;
    if next.get("format").and_then(Value::as_u64) != Some(1) {
        return Err("Registry 状态格式版本不受支持".into());
    }
    let Some(file) = &state.registry_file else {
        return Err("取不到应用本地数据目录".into());
    };
    with_state_lock(file, &state.registry_lock, |path| {
        let current = read_state_unlocked(path)?;
        if &current != expected {
            return Ok(Value::Bool(false));
        }
        let bytes = serde_json::to_vec(next).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_REGISTRY_STATE_BYTES {
            return Err("Registry 状态超出 16 MiB 上限".into());
        }
        let tmp = path.with_extension(format!("json.tmp.{}", crate::random_token()));
        let res = (|| -> std::io::Result<()> {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut out = fsguard::no_follow(&mut opts).open(&tmp)?;
            out.write_all(&bytes)?;
            out.sync_all()?;
            drop(out);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
            }
            fs::rename(&tmp, path)
        })();
        if let Err(e) = res {
            let _ = fs::remove_file(&tmp);
            return Err(e.to_string());
        }
        Ok(Value::Bool(true))
    })
}

fn meta_fetch_from_base(base_url: &str, path: &str) -> Result<Value, String> {
    if !is_valid_meta_path(path) {
        return Err("请求的 Registry 元数据路径不在允许白名单内".into());
    }
    let full_url = format!("{}/{}", base_url.trim_end_matches('/'), path);
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_global(Some(HTTP_TIMEOUT))
        .max_redirects(0)
        .http_status_as_error(false)
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let response = agent
        .get(&full_url)
        .header("Accept", "application/json")
        .call()
        .map_err(|e| match e {
            ureq::Error::Timeout(_) => "获取 Registry 元数据超时".to_string(),
            ureq::Error::Tls(_) => "Registry 元数据 TLS 校验失败".to_string(),
            _ => "无法连接 Registry 元数据站点".to_string(),
        })?;
    let status = response.status().as_u16();
    if (300..400).contains(&status) {
        return Err("静态 Registry 元数据端点禁止重定向".into());
    }
    let bytes = response
        .into_body()
        .with_config()
        .limit(MAX_META_BYTES)
        .read_to_vec()
        .map_err(|_| "读取 Registry 元数据失败或超出 4 MiB 上限".to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| "Registry 元数据不是合法 UTF-8".to_string())?;
    Ok(json!({ "status": status, "text": text }))
}

#[cfg(feature = "debug-channel")]
fn debug_loopback_base(env_name: &str) -> Result<Option<String>, String> {
    let Ok(raw) = std::env::var(env_name) else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed = Url::parse(trimmed).map_err(|_| "调试商店端点地址无效".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("调试商店端点不得包含凭据".into());
    }
    if parsed.scheme() != "http" {
        return Err("调试商店端点覆盖仅允许本机 http 回环地址".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "调试商店端点缺少主机名".to_string())?;
    if !is_loopback_host(host) {
        return Err("调试商店端点仅允许本机回环地址".into());
    }
    Ok(Some(trimmed.to_string()))
}

/// 代理获取官方扩展商店静态 `/v1/` 只读 JSON（仅 TrustFrame，不放宽 WebView CSP）。
pub fn meta_fetch(_state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let map = map_body(body)?;
    let path = required_str(map, "path")?;
    #[cfg(feature = "debug-channel")]
    if let Some(base) = debug_loopback_base("ADV_DEBUG_REGISTRY_META_BASE")? {
        return meta_fetch_from_base(&base, path);
    }
    meta_fetch_from_base(DEFAULT_META_BASE, path)
}

fn sha256_open_file_exact(f: &mut fs::File, expected_len: Option<u64>, expected_hex: &str) -> Result<u64, String> {
    let meta = f.metadata().map_err(|e| e.to_string())?;
    let len = meta.len();
    if len == 0 || len > MAX_BLOB_BYTES {
        return Err("归档大小超出限制".into());
    }
    if let Some(exp) = expected_len {
        if len != exp {
            return Err("归档长度与预期不符".into());
        }
    }
    f.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut hashed = 0u64;
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hashed = hashed.saturating_add(n as u64);
        if hashed > MAX_BLOB_BYTES {
            return Err("归档大小超出限制".into());
        }
        hasher.update(&buf[..n]);
    }
    if hashed != len {
        return Err("缓存归档在校验期间长度发生变化".into());
    }
    let actual_hex: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if actual_hex != expected_hex {
        return Err("缓存归档 SHA-256 校验未通过".into());
    }
    Ok(len)
}

fn sha256_file_exact(path: &Path, expected_len: Option<u64>, expected_hex: &str) -> Result<u64, String> {
    let mut f = fsguard::open_exact(path)?;
    sha256_open_file_exact(&mut f, expected_len, expected_hex)
}

fn download_verified_blob_inner(
    blobs_dir: &Path,
    initial_url: &str,
    expected_hex: &str,
    expected_bytes: u64,
    allowed_hosts: &[&str],
    allow_http_loopback: bool,
) -> Result<Value, String> {
    if expected_bytes == 0 || expected_bytes > MAX_BLOB_BYTES {
        return Err("归档预期字节数不合法或超出上限".into());
    }
    fs::create_dir_all(blobs_dir).map_err(|e| e.to_string())?;
    let dir_meta = fs::symlink_metadata(blobs_dir).map_err(|e| e.to_string())?;
    if fsguard::is_link(&dir_meta) || !dir_meta.is_dir() {
        return Err("归档存储目录不得为符号链接".into());
    }
    let canonical_dir = fs::canonicalize(blobs_dir).map_err(|e| e.to_string())?;
    let dir_handle = fsguard::open_dir_exact(&canonical_dir)?;

    let final_name = format!("{expected_hex}.zip");
    if let Some(existing) = fsguard::open_child(&canonical_dir, OsStr::new(&final_name))? {
        if !fsguard::is_link(&existing.meta) && existing.meta.is_file() {
            if sha256_file_exact(&existing.path, Some(expected_bytes), expected_hex).is_ok() {
                return Ok(json!({
                    "sha256": format!("sha256:{expected_hex}"),
                    "bytes": expected_bytes,
                    "cached": true,
                }));
            }
        }
        let _ = fsguard::remove_child(&dir_handle, &canonical_dir, OsStr::new(&final_name));
    }

    let agent = ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(15)))
            .timeout_global(Some(DOWNLOAD_TIMEOUT))
            .max_redirects(0)
            .http_status_as_error(false)
            .build(),
    );

    let mut current_url = validate_download_url(initial_url, allowed_hosts, allow_http_loopback)?;
    let mut final_response = None;
    for _hop in 0..=MAX_REDIRECT_HOPS {
        let resp = agent
            .get(current_url.as_str())
            .header("Accept", "application/zip, application/octet-stream")
            .call()
            .map_err(|e| match e {
                ureq::Error::Timeout(_) => "下载扩展归档超时".to_string(),
                ureq::Error::Tls(_) => "下载扩展归档 TLS 证书校验失败".to_string(),
                _ => "下载扩展归档连接失败".to_string(),
            })?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "下载重定向缺少 Location 头".to_string())?;
            let resolved = current_url.join(loc).map_err(|_| "下载重定向地址无效".to_string())?;
            current_url = validate_download_url(resolved.as_str(), allowed_hosts, allow_http_loopback)?;
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(format!("下载扩展归档失败：HTTP {status}"));
        }
        final_response = Some(resp);
        break;
    }
    let response = final_response.ok_or_else(|| "下载重定向次数超出上限".to_string())?;

    if let Some(cl) = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        if cl != expected_bytes {
            return Err(format!("归档响应长度（{cl}）与清单声明（{expected_bytes}）不符"));
        }
    }

    let part_name = format!(".tmp-{}.part", crate::random_token());
    let mut tmp_file = fsguard::create_file_in(&dir_handle, &canonical_dir, &[part_name.as_str()])?;
    let cleanup = |file_opt: Option<fs::File>| {
        drop(file_opt);
        let _ = fsguard::remove_child(&dir_handle, &canonical_dir, OsStr::new(&part_name));
    };

    let mut reader = response.into_body().into_reader();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;

    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                cleanup(Some(tmp_file));
                return Err(format!("读取归档流失败：{e}"));
            }
        };
        received = received.saturating_add(n as u64);
        if received > expected_bytes {
            cleanup(Some(tmp_file));
            return Err("下载归档实际大小超过清单声明".into());
        }
        if let Err(e) = tmp_file.write_all(&buf[..n]) {
            cleanup(Some(tmp_file));
            return Err(e.to_string());
        }
        hasher.update(&buf[..n]);
    }

    if let Err(e) = tmp_file.sync_all() {
        cleanup(Some(tmp_file));
        return Err(e.to_string());
    }
    drop(tmp_file);

    if received != expected_bytes {
        cleanup(None);
        return Err(format!("下载归档实际大小（{received}）与清单声明（{expected_bytes}）不符"));
    }

    let actual_hex: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if actual_hex != expected_hex {
        cleanup(None);
        return Err("下载归档 SHA-256 校验未通过，已清除暂存".into());
    }

    if let Err(e) = fsguard::rename_child_new(
        &dir_handle,
        &canonical_dir,
        OsStr::new(&part_name),
        &dir_handle,
        &canonical_dir,
        OsStr::new(&final_name),
    ) {
        cleanup(None);
        // 若并发竞态先落盘了同一内容寻址文件，核对既有文件确系有效后再放行
        if let Ok(Some(existing)) = fsguard::open_child(&canonical_dir, OsStr::new(&final_name)) {
            if !fsguard::is_link(&existing.meta)
                && existing.meta.is_file()
                && sha256_file_exact(&existing.path, Some(expected_bytes), expected_hex).is_ok()
            {
                return Ok(json!({
                    "sha256": format!("sha256:{expected_hex}"),
                    "bytes": expected_bytes,
                    "cached": true,
                }));
            }
        }
        return Err(e);
    }

    Ok(json!({
        "sha256": format!("sha256:{expected_hex}"),
        "bytes": expected_bytes,
        "cached": false,
    }))
}

/// 下载并校验官方 GitHub Release 归档至内容寻址缓存目录 `registry-blobs/<hex>.zip`（仅 TrustFrame）。
pub fn blob_download(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let map = map_body(body)?;
    let id = required_str(map, "id")?;
    if !is_valid_package_id(id) {
        return Err("扩展包 ID 格式无效".into());
    }
    let hex = normalize_sha256_hex(required_str(map, "sha256")?)?;
    let expected_bytes = map
        .get("expectedBytes")
        .and_then(Value::as_u64)
        .ok_or_else(|| "缺少有效的 expectedBytes".to_string())?;
    let Some(blobs_dir) = &state.registry_blobs_dir else {
        return Err("取不到应用本地归档缓存目录".into());
    };
    if let Ok(mut cache) = state.registry_verified_blobs.lock() {
        cache.invalidate(&hex);
    }
    #[cfg(feature = "debug-channel")]
    if let Some(base) = debug_loopback_base("ADV_DEBUG_REGISTRY_RELEASE_BASE")? {
        let url = format!("{}/ext-{id}-release/{hex}.zip", base.trim_end_matches('/'));
        return download_verified_blob_inner(
            blobs_dir,
            &url,
            &hex,
            expected_bytes,
            &["127.0.0.1", "localhost"],
            true,
        );
    }
    let url = format!("{DEFAULT_RELEASE_BASE}/ext-{id}-release/{hex}.zip");
    download_verified_blob_inner(blobs_dir, &url, &hex, expected_bytes, ALLOWED_DOWNLOAD_HOSTS, false)
}

fn base64_encode(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// 读取已验证内容寻址归档 `registry-blobs/<hex>.zip`（读前重核全文件 SHA-256；仅 TrustFrame）。
pub fn blob_read(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let map = map_body(body)?;
    let hex = normalize_sha256_hex(required_str(map, "sha256")?)?;
    let offset = map.get("offset").and_then(Value::as_u64).unwrap_or(0);
    let req_len = map.get("length").and_then(Value::as_u64).unwrap_or(MAX_BLOB_READ_CHUNK);
    if req_len > MAX_BLOB_READ_CHUNK {
        return Err("单次分块读取超过上限".into());
    }
    let Some(blobs_dir) = &state.registry_blobs_dir else {
        return Err("取不到应用本地归档缓存目录".into());
    };
    match fs::symlink_metadata(blobs_dir) {
        Ok(meta) => {
            if fsguard::is_link(&meta) || !meta.is_dir() {
                return Err("归档存储目录不得为符号链接".into());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err("缓存归档不存在".into());
        }
        Err(err) => return Err(format!("读取归档缓存目录失败：{err}")),
    }
    let canonical_dir = fs::canonicalize(blobs_dir).map_err(|err| format!("规范化归档缓存目录失败：{err}"))?;
    let target = canonical_dir.join(format!("{hex}.zip"));
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            if fsguard::is_link(&meta) || !meta.is_file() {
                return Err("缓存归档不得为符号链接".into());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err("缓存归档不存在".into());
        }
        Err(err) => return Err(format!("读取缓存归档失败：{err}")),
    }
    // 单句柄打开并在同一句柄上完成 SHA-256 校验与分块读取（消除二次 open TOCTOU 且避免分片重复全盘哈希，H-15）
    let mut f = fsguard::open_exact(&target)?;
    let meta = f.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("缓存归档须为普通文件".into());
    }
    let fp = BlobFileFingerprint::from_meta(&meta);
    let cache_hit = offset > 0
        && state
            .registry_verified_blobs
            .lock()
            .map(|c| c.is_valid(&hex, &fp))
            .unwrap_or(false);
    let total_size = if cache_hit {
        if fp.size == 0 || fp.size > MAX_BLOB_BYTES {
            return Err("归档大小超出限制".into());
        }
        fp.size
    } else {
        let verified_len = sha256_open_file_exact(&mut f, None, &hex)?;
        if let Ok(mut cache) = state.registry_verified_blobs.lock() {
            #[cfg(test)]
            {
                cache.full_hash_count += 1;
            }
            cache.record(hex.clone(), fp);
        }
        verified_len
    };
    if offset > total_size {
        return Err("读取偏移越界".into());
    }
    let read_len = req_len.min(total_size - offset);
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; read_len as usize];
    f.read_exact(&mut buf).map_err(|e| e.to_string())?;
    let eof = offset.saturating_add(read_len) >= total_size;
    Ok(json!({
        "sha256": format!("sha256:{hex}"),
        "size": total_size,
        "offset": offset,
        "bytes": base64_encode(&buf),
        "eof": eof,
    }))
}

/// 回收 `registry-blobs/` 中不再被 `keepSha256s` 引用的 `.zip` 与残余 `.tmp-*.part`（绝不触碰存档目录）。
pub fn blob_gc(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let map = map_body(body)?;
    let keep_arr = map
        .get("keepSha256s")
        .and_then(Value::as_array)
        .ok_or_else(|| "缺少 keepSha256s 数组".to_string())?;
    let mut keep_hex = std::collections::HashSet::with_capacity(keep_arr.len());
    for item in keep_arr {
        let raw = item.as_str().ok_or_else(|| "keepSha256s 元素须为字符串".to_string())?;
        keep_hex.insert(normalize_sha256_hex(raw)?);
    }
    let Some(blobs_dir) = &state.registry_blobs_dir else {
        return Err("取不到应用本地归档缓存目录".into());
    };
    if !blobs_dir.exists() {
        return Ok(json!({ "removed": 0, "kept": 0 }));
    }
    let dir_meta = fs::symlink_metadata(blobs_dir).map_err(|e| e.to_string())?;
    if fsguard::is_link(&dir_meta) || !dir_meta.is_dir() {
        return Err("归档存储目录不得为符号链接".into());
    }
    let canonical_dir = fs::canonicalize(blobs_dir).map_err(|e| e.to_string())?;
    let dir_handle = fsguard::open_dir_exact(&canonical_dir)?;

    let mut removed = 0u64;
    let mut kept = 0u64;
    for entry in fs::read_dir(&canonical_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else { continue };
        let Ok(Some(child)) = fsguard::open_child(&canonical_dir, &name) else { continue };
        if fsguard::is_link(&child.meta) || !child.meta.is_file() {
            continue;
        }
        if name_str.starts_with(".tmp-") && name_str.ends_with(".part") {
            drop(child);
            if fsguard::remove_child(&dir_handle, &canonical_dir, &name).is_ok() {
                removed += 1;
            }
            continue;
        }
        if let Some(hex) = name_str.strip_suffix(".zip") {
            if is_lower_hex_64(hex) {
                if keep_hex.contains(hex) {
                    kept += 1;
                } else {
                    drop(child);
                    if fsguard::remove_child(&dir_handle, &canonical_dir, &name).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    if removed > 0 {
        if let Ok(mut cache) = state.registry_verified_blobs.lock() {
            cache.clear();
        }
    }
    Ok(json!({ "removed": removed, "kept": kept }))
}

/// 一次性读取命令行传入的 `weftale://install?...` 深链安装意图（仅 TrustFrame）。
pub fn launch_intent_take(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let mut guard = state
        .registry_launch_intent
        .lock()
        .map_err(|_| "启动意图锁不可用".to_string())?;
    Ok(match guard.take() {
        Some(url) => Value::String(url),
        None => Value::Null,
    })
}

pub fn collect_launch_intent_from_args<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().skip(1).find(|arg| {
        arg.starts_with("weftale://install?")
            && arg.len() <= 2048
            && !arg.bytes().any(|b| b < 0x20 || b == 0x7f)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn sha256_bytes_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn spawn_http_once(responses: Vec<(String, Vec<u8>)>) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for (head, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap_or(0) > 0 {
                    if line == "\r\n" || line == "\n" {
                        break;
                    }
                    line.clear();
                }
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(&body).unwrap();
                stream.flush().unwrap();
            }
        });
        (format!("http://127.0.0.1:{}", addr.port()), handle)
    }

    #[test]
    fn cas_handles_concurrent_conflict_and_preserves_state() {
        let dir = std::env::temp_dir().join(format!("adv-reg-cas-{}", crate::random_token()));
        let file = dir.join("registry-state.json");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = (0..2)
            .map(|w| {
                let mut st = crate::tests::state();
                st.registry_file = Some(file.clone());
                let b = barrier.clone();
                std::thread::spawn(move || {
                    b.wait();
                    state_cas(
                        &st,
                        &InvokeBody::Json(json!({
                            "expected": Value::Null,
                            "next": { "format": 1, "writer": w }
                        })),
                    )
                    .unwrap()
                })
            })
            .collect();
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|v| **v == Value::Bool(true)).count(), 1);
        assert_eq!(results.iter().filter(|v| **v == Value::Bool(false)).count(), 1);
        let mut st = crate::tests::state();
        st.registry_file = Some(file.clone());
        let loaded = state_load(&st, &InvokeBody::Json(Value::Null)).unwrap();
        assert_eq!(loaded["format"], 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn meta_fetch_enforces_allowlist_and_blocks_redirects() {
        assert!(meta_fetch_from_base("https://shop.invalid", "../secrets.json").is_err());
        assert!(meta_fetch_from_base("https://shop.invalid", "v1/objects/sha256/xyz.json").is_err());
        let (base, h) = spawn_http_once(vec![
            ("HTTP/1.1 302 Found\r\nLocation: https://evil.example/x\r\nContent-Length: 0\r\n\r\n".to_string(), vec![]),
            ("HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n".to_string(), b"{\"ok\":\"good\"}".to_vec()),
        ]);
        assert!(meta_fetch_from_base(&base, "v1/head.json").is_err());
        let ok = meta_fetch_from_base(&base, "v1/head.json").unwrap();
        assert_eq!(ok["status"], 200);
        assert_eq!(ok["text"], "{\"ok\":\"good\"}");
        h.join().unwrap();
    }

    #[test]
    fn download_allows_allowlisted_redirect_rejects_bad_host_size_or_hash_and_cleans_tmp() {
        let dir = std::env::temp_dir().join(format!("adv-reg-dl-{}", crate::random_token()));
        let payload = b"PK\x03\x04valid-registry-zip-fixture".to_vec();
        let hex = sha256_bytes_hex(&payload);
        let len = payload.len() as u64;

        // 1. 允许域名的 302 跳转（localhost -> 127.0.0.1）+ 精确长度与 SHA-256 落盘，二次命中缓存
        let (cdn_base, cdn_h) = spawn_http_once(vec![(
            format!("HTTP/1.1 200 OK\r\nContent-Length: {len}\r\n\r\n"),
            payload.clone(),
        )]);
        let cdn_port: u16 = cdn_base.rsplit(':').next().unwrap().parse().unwrap();
        let (redir_base, redir_h) = spawn_http_once(vec![(
            format!("HTTP/1.1 302 Found\r\nLocation: http://localhost:{cdn_port}/asset.zip\r\nContent-Length: 0\r\n\r\n"),
            vec![],
        )]);
        let out1 = download_verified_blob_inner(
            &dir,
            &format!("{redir_base}/ext.zip"),
            &hex,
            len,
            &["127.0.0.1", "localhost"],
            true,
        )
        .unwrap();
        assert_eq!(out1["cached"], false);
        assert_eq!(out1["bytes"], len);
        redir_h.join().unwrap();
        cdn_h.join().unwrap();

        let out2 = download_verified_blob_inner(&dir, "https://unreachable.invalid/x.zip", &hex, len, ALLOWED_DOWNLOAD_HOSTS, false).unwrap();
        assert_eq!(out2["cached"], true);

        // 2. 拒绝非白名单跳转域名、错误长度与错误哈希，且不留 .part 临时文件
        let (bad_redir, bad_redir_h) = spawn_http_once(vec![(
            "HTTP/1.1 302 Found\r\nLocation: https://evil.attacker.invalid/x.zip\r\nContent-Length: 0\r\n\r\n".to_string(),
            vec![],
        )]);
        let other_bytes = b"PK\x03\x04other".to_vec();
        let other_hex = sha256_bytes_hex(&other_bytes);
        assert!(download_verified_blob_inner(&dir, &format!("{bad_redir}/a.zip"), &other_hex, other_bytes.len() as u64, &["127.0.0.1"], true).is_err());
        bad_redir_h.join().unwrap();

        let (wrong_bytes_srv, wb_h) = spawn_http_once(vec![
            (format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", other_bytes.len()), b"PK\x03\x04TAMPR".to_vec()),
        ]);
        assert!(download_verified_blob_inner(&dir, &format!("{wrong_bytes_srv}/b.zip"), &other_hex, other_bytes.len() as u64, &["127.0.0.1"], true).is_err());
        wb_h.join().unwrap();

        let leftover_parts: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
            .collect();
        assert!(leftover_parts.is_empty());

        // 3. blob_read 单句柄读取与多分片单次哈希（H-15）+ 篡改拦截，blob_gc 清理未引用归档
        let mut st = crate::tests::state();
        st.registry_blobs_dir = Some(dir.clone());
        let c0 = blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}"), "offset": 0, "length": 10 }))).unwrap();
        let c1 = blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}"), "offset": 10, "length": 10 }))).unwrap();
        let c2 = blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}"), "offset": 20, "length": 64 }))).unwrap();
        assert_eq!(c0["eof"], false);
        assert_eq!(c1["eof"], false);
        assert_eq!(c2["eof"], true);
        assert_eq!(c0["bytes"], base64_encode(&payload[..10]));
        assert_eq!(c1["bytes"], base64_encode(&payload[10..20]));
        assert_eq!(c2["bytes"], base64_encode(&payload[20..]));
        // 三片顺序读取仅执行一次全文件 SHA-256 哈希
        assert_eq!(st.registry_verified_blobs.lock().unwrap().full_hash_count, 1);

        let read_res = blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}") }))).unwrap();
        assert_eq!(read_res["size"], len);
        assert_eq!(read_res["bytes"], base64_encode(&payload));
        assert_eq!(st.registry_verified_blobs.lock().unwrap().full_hash_count, 2);
        assert!(blob_read(&st, &InvokeBody::Json(json!({ "sha256": "../trust-store.json" }))).is_err());

        // 篡改磁盘文件后 blob_read 立即拒绝（不论 offset=0 或变更后分片读）
        let mut tampered = payload.clone();
        tampered[0] ^= 1;
        fs::write(dir.join(format!("{hex}.zip")), &tampered).unwrap();
        assert!(blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}") }))).is_err());

        let gc_res = blob_gc(&st, &InvokeBody::Json(json!({ "keepSha256s": [] }))).unwrap();
        assert_eq!(gc_res["removed"], 1);
        assert!(!dir.join(format!("{hex}.zip")).exists());

        let missing_file_err =
            blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}") }))).unwrap_err();
        assert!(missing_file_err.contains("缓存归档不存在"), "{missing_file_err}");

        fs::remove_dir_all(&dir).unwrap();
        let missing_dir_err =
            blob_read(&st, &InvokeBody::Json(json!({ "sha256": format!("sha256:{hex}") }))).unwrap_err();
        assert!(missing_dir_err.contains("缓存归档不存在"), "{missing_dir_err}");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_state_lock() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!(
            "adv-reg-m3-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("registry-state.json");
        let decoy = dir.join("decoy.txt");
        fs::write(&decoy, "decoy").unwrap();
        let lock = file.with_extension("json.lock");
        symlink(&decoy, &lock).unwrap();
        let mut st = crate::tests::state();
        st.registry_file = Some(file);
        assert!(state_load(&st, &InvokeBody::Json(json!({}))).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
