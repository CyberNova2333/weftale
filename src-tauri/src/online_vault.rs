// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Online 宿主持有凭据保险库与受控鉴权／支付代理（设计文稿 §18 Online、§32.2 #6，doc-v1.132.0）。
//!
//! - 仅接受来自 `Callers::TrustFrame` 的静态路由调用（见 routes.rs），外壳与扩展脚本无权直接触达；
//! - 会话令牌、刷新令牌原子保存于应用本地数据目录 `online-vault.json`（Unix 0600 权限、no_follow、跨进程文件锁），
//!   支付回调秘钥与票据原文仅暂存于进程内受锁内存表，完成后立即销毁，任何响应绝不透传凭据或回执密文；
//! - 所有出站请求禁用自动重定向（`max_redirects(0)`）、强制 `X-Api-Version: 1`、校验响应版本兼容，
//!   release 构建禁止任何明文 `http://`，且带鉴权／支付请求严格校验目标源与已绑定 `apiOrigin` 一致。

use crate::{fsguard, limits, packs, HostState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsStr;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::InvokeBody;
use tauri::Url;

const VAULT_FORMAT: u32 = 1;
const PROTOCOL_VERSION: u32 = 1;
const MAX_VAULT_BYTES: u64 = 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 15_000;
const MAX_TIMEOUT_MS: u64 = 30_000;
const MAX_CONCURRENT_DOWNLOADS: usize = 4;
const MAX_TRACKED_DOWNLOADS: usize = 32;
const DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS: u64 = 120_000;
const MAX_DOWNLOAD_TIMEOUT_MS: u64 = 600_000;
const MAX_TRACKED_PAYMENTS: usize = 32;
const MAX_CONCURRENT_PAYMENT_CALLBACKS: usize = 4;
const MAX_PAYMENT_HEADER_LINE_BYTES: usize = 8 * 1024;
const MAX_PAYMENT_HEADER_BYTES: usize = 32 * 1024;
const MAX_PAYMENT_CALLBACK_BYTES: usize = 64 * 1024;
const DEFAULT_PAYMENT_CALLBACK_TIMEOUT_MS: u64 = 120_000;
const MAX_PAYMENT_CALLBACK_TIMEOUT_MS: u64 = 300_000;
const PAYMENT_SECRET_TTL_MS: u64 = 900_000;

const FORBIDDEN_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "host",
    "origin",
    "referer",
    "content-type",
    "accept",
    "content-length",
    "transfer-encoding",
    "connection",
    "x-api-version",
    "x-http-method-override",
    "idempotency-key",
    "adv-caller-token",
    "adv-command",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct RealnameRecord {
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    age_bracket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verified_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultRecord {
    format: u32,
    api_origin: String,
    account_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
    access_token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    realname: Option<RealnameRecord>,
    updated_at: u64,
}

#[derive(Clone, Debug)]
struct VaultError {
    code: String,
    message: String,
    status: u16,
    retry_after_sec: Option<u64>,
}

impl VaultError {
    fn new(code: &str, message: impl Into<String>, status: u16) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            status,
            retry_after_sec: None,
        }
    }

    fn with_retry_after(mut self, sec: Option<u64>) -> Self {
        self.retry_after_sec = sec;
        self
    }

    fn to_error_value(&self) -> Value {
        let mut err = Map::new();
        err.insert("code".into(), Value::String(self.code.clone()));
        err.insert("message".into(), Value::String(self.message.clone()));
        err.insert("status".into(), Value::Number(self.status.into()));
        if let Some(sec) = self.retry_after_sec {
            err.insert("retryAfterSec".into(), Value::Number(sec.into()));
        }
        Value::Object(err)
    }

    fn to_envelope(&self) -> Value {
        json!({ "ok": false, "error": self.to_error_value() })
    }
}

fn ok_envelope(data: Value) -> Result<Value, String> {
    Ok(json!({ "ok": true, "data": data }))
}

fn finish(res: Result<Value, VaultError>) -> Result<Value, String> {
    match res {
        Ok(data) => ok_envelope(data),
        Err(err) => Ok(err.to_envelope()),
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn json_body<'a>(body: &'a InvokeBody) -> Result<&'a Map<String, Value>, VaultError> {
    match body {
        InvokeBody::Json(Value::Object(map)) => Ok(map),
        _ => Err(VaultError::new(
            "ONLINE_INVALID_REQUEST",
            "在线保险库请求体须为 JSON 对象",
            400,
        )),
    }
}

fn required_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<&'a str, VaultError> {
    map.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            VaultError::new(
                "ONLINE_INVALID_REQUEST",
                format!("缺少必填字段：{key}"),
                400,
            )
        })
}

fn optional_str<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn validate_idempotency_key(raw: &str) -> Result<&str, VaultError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || raw.bytes().any(|b| b < 0x20 || b == 0x7f)
        || !trimmed.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return Err(VaultError::new(
            "ONLINE_INVALID_REQUEST",
            "幂等键 Idempotency-Key 格式无效",
            400,
        ));
    }
    Ok(trimmed)
}

fn optional_idempotency_key<'a>(map: &'a Map<String, Value>) -> Result<Option<&'a str>, VaultError> {
    match map.get("idempotencyKey") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
                return Err(VaultError::new(
                    "ONLINE_INVALID_REQUEST",
                    "幂等键 Idempotency-Key 格式无效",
                    400,
                ));
            }
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            validate_idempotency_key(raw).map(Some)
        }
        Some(_) => Err(VaultError::new(
            "ONLINE_INVALID_REQUEST",
            "幂等键 Idempotency-Key 须为字符串",
            400,
        )),
    }
}

fn timeout_from(map: &Map<String, Value>) -> Duration {
    let ms = map
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(1_000, MAX_TIMEOUT_MS);
    Duration::from_millis(ms)
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host)
}

fn is_loopback_host(host: &str) -> bool {
    let clean = strip_ipv6_brackets(host).trim_end_matches('.').to_ascii_lowercase();
    if clean == "localhost" || clean == "::1" {
        return true;
    }
    if let Ok(ip) = clean.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => v6.is_loopback(),
        };
    }
    false
}

fn is_forbidden_ipv4(v4: Ipv4Addr, allow_loopback: bool) -> bool {
    if !allow_loopback && v4.is_loopback() {
        return true;
    }
    if v4.is_private()
        || v4.is_link_local()
        || v4.is_unspecified()
        || v4.is_broadcast()
        || v4.is_multicast()
        || v4.is_documentation()
    {
        return true;
    }
    let o = v4.octets();
    if o[0] == 0 {
        return true;
    }
    // 100.64.0.0/10 (CGNAT)
    if o[0] == 100 && (o[1] & 0b1100_0000) == 64 {
        return true;
    }
    // 192.0.0.0/24 (IETF 协议保留)
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return true;
    }
    // 198.18.0.0/15 (基准测试网络)
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return true;
    }
    // 240.0.0.0/4 (保留与受限广播)
    if o[0] >= 240 {
        return true;
    }
    false
}

fn is_forbidden_ipv6(v6: Ipv6Addr, allow_loopback: bool) -> bool {
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_forbidden_ipv4(mapped, allow_loopback);
    }
    if !v6.is_loopback() && !v6.is_unspecified() {
        if let Some(compat) = v6.to_ipv4() {
            return is_forbidden_ipv4(compat, allow_loopback);
        }
    }
    if !allow_loopback && v6.is_loopback() {
        return true;
    }
    if v6.is_unspecified() || v6.is_multicast() {
        return true;
    }
    let seg0 = v6.segments()[0];
    // ULA fc00::/7 与 link-local fe80::/10、site-local fec0::/10
    if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 || (seg0 & 0xffc0) == 0xfec0 {
        return true;
    }
    false
}

fn is_forbidden_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_ipv4(v4, allow_loopback),
        IpAddr::V6(v6) => is_forbidden_ipv6(v6, allow_loopback),
    }
}

fn is_forbidden_socket_addr(
    addr: &SocketAddr,
    allow_loopback: bool,
    blocked_loopback_ports: &[u16],
) -> bool {
    if is_forbidden_ip(addr.ip(), allow_loopback) {
        return true;
    }
    if blocked_loopback_ports.contains(&addr.port()) {
        let is_lb = match addr.ip() {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => {
                v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
            }
        };
        if is_lb {
            return true;
        }
    }
    false
}

fn allow_loopback_http() -> bool {
    cfg!(any(test, feature = "debug-channel"))
}

fn validate_url_with_loopback(raw: &str, allow_loopback: bool) -> Result<(String, String), VaultError> {
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "端点地址包含非法控制字符",
            0,
        ));
    }
    let parsed = Url::parse(raw)
        .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点地址格式无效", 0))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "端点地址不得包含内嵌凭据",
            0,
        ));
    }
    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点缺少主机名", 0))?;
    let host_is_loopback = is_loopback_host(host);
    let allowed = match scheme {
        "https" => allow_loopback || !host_is_loopback,
        "http" => allow_loopback && host_is_loopback,
        _ => false,
    };
    if !allowed {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            if scheme == "http" {
                "生产端点必须使用 https，拒绝明文 http"
            } else if scheme == "https" {
                "生产环境禁止向本机回环地址发起在线请求"
            } else {
                "不支持的端点协议"
            },
            0,
        ));
    }
    if let Ok(ip) = strip_ipv6_brackets(host).parse::<IpAddr>() {
        if is_forbidden_ip(ip, allow_loopback && host_is_loopback) {
            return Err(VaultError::new(
                "ONLINE_ENDPOINT_INVALID",
                "安全策略禁止向内网、链路本地或非法回环 IP 发起在线请求",
                0,
            ));
        }
    }
    let origin = parsed.origin().ascii_serialization();
    if origin == "null" {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "端点缺少有效源",
            0,
        ));
    }
    Ok((parsed.into(), origin))
}

fn validate_url(raw: &str) -> Result<(String, String), VaultError> {
    validate_url_with_loopback(raw, allow_loopback_http())
}

fn sanitize_headers(map: &Map<String, Value>) -> Vec<(String, String)> {
    let Some(Value::Object(raw)) = map.get("headers") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (k, v) in raw {
        if out.len() >= 24 {
            break;
        }
        let Some(val) = v.as_str() else { continue };
        let key = k.trim();
        if key.is_empty()
            || key.len() > 64
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            continue;
        }
        if FORBIDDEN_HEADERS
            .iter()
            .any(|f| f.eq_ignore_ascii_case(key))
        {
            continue;
        }
        if val.len() > 1024 || val.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
            continue;
        }
        out.push((key.to_string(), val.trim().to_string()));
    }
    out
}

fn vault_file(state: &HostState) -> Result<&Path, VaultError> {
    state.online_vault_file.as_deref().ok_or_else(|| {
        VaultError::new(
            "ONLINE_VAULT_UNSUPPORTED",
            "无法定位应用本地数据目录，凭据保险库不可用",
            0,
        )
    })
}

fn read_vault_unlocked(file: &Path) -> Result<Option<VaultRecord>, VaultError> {
    match fs::symlink_metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0)),
        Ok(_) => {}
    }
    let mut input = fsguard::no_follow(fs::OpenOptions::new().read(true))
        .open(file)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    fsguard::check_regular(&input)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e, 0))?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut input)
        .take(MAX_VAULT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    if bytes.len() as u64 > MAX_VAULT_BYTES {
        return Err(VaultError::new(
            "ONLINE_VAULT_LOCKED",
            "凭据保险库超过大小上限",
            0,
        ));
    }
    let record: VaultRecord = serde_json::from_slice(&bytes)
        .map_err(|_| VaultError::new("ONLINE_VAULT_LOCKED", "凭据保险库文件已损坏", 0))?;
    if record.format != VAULT_FORMAT || record.access_token.trim().is_empty() {
        return Err(VaultError::new(
            "ONLINE_VAULT_LOCKED",
            "凭据保险库格式不受支持",
            0,
        ));
    }
    Ok(Some(record))
}

fn with_vault_lock_path<T>(
    file: &Path,
    lock: &Mutex<()>,
    f: impl FnOnce(&Path) -> Result<T, VaultError>,
) -> Result<T, VaultError> {
    let _guard = lock
        .lock()
        .map_err(|_| VaultError::new("ONLINE_VAULT_LOCKED", "凭据保险库锁不可用", 0))?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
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
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    fsguard::check_regular(&lock_file)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e, 0))?;
    lock_file
        .lock()
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    f(file)
}

fn with_vault_lock<T>(
    state: &HostState,
    f: impl FnOnce(&Path) -> Result<T, VaultError>,
) -> Result<T, VaultError> {
    let file = vault_file(state)?;
    with_vault_lock_path(file, &state.online_vault_lock, f)
}

fn clear_vault_if_token_matches(
    file: &Path,
    lock: &Mutex<()>,
    sessions: &Mutex<PaymentSessions>,
    expected_token: &str,
) {
    let cleared = with_vault_lock_path(file, lock, |p| {
        if let Ok(Some(cur)) = read_vault_unlocked(p) {
            if cur.access_token == expected_token {
                clear_vault_unlocked(p);
                return Ok(true);
            }
        }
        Ok(false)
    })
    .unwrap_or(false);
    if cleared {
        sessions.lock().unwrap().clear_all();
    }
}

fn clear_if_revoked(state: &HostState, expected_token: &str) {
    if let Ok(file) = vault_file(state) {
        clear_vault_if_token_matches(file, &state.online_vault_lock, &state.payment_sessions, expected_token);
    }
}

fn write_vault_unlocked(file: &Path, record: &VaultRecord) -> Result<(), VaultError> {
    let bytes = serde_json::to_vec(record)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    let tmp = file.with_extension(format!("json.tmp.{}", crate::random_token()));
    let write_res = (|| -> std::io::Result<()> {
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
        fs::rename(&tmp, file)
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0));
    }
    Ok(())
}

fn clear_vault_unlocked(file: &Path) {
    let _ = fs::remove_file(file);
}

/// 严格按白名单输出脱敏后的会话摘要，绝不携带任何令牌或密钥。
fn sanitize_summary(record: Option<&VaultRecord>) -> Value {
    match record {
        None => json!({
            "authenticated": false,
            "vaultIsolation": "host-native",
            "updatedAt": now_ms(),
        }),
        Some(r) => {
            let mut obj = Map::new();
            obj.insert("authenticated".into(), Value::Bool(true));
            obj.insert("accountId".into(), Value::String(r.account_id.clone()));
            if let Some(name) = &r.display_name {
                obj.insert("displayName".into(), Value::String(name.clone()));
            }
            if let Some(exp) = r.expires_at {
                obj.insert("expiresAt".into(), Value::Number(exp.into()));
            }
            obj.insert("apiOrigin".into(), Value::String(r.api_origin.clone()));
            if let Some(rn) = &r.realname {
                obj.insert("realname".into(), sanitize_realname_value(rn));
            }
            obj.insert("vaultIsolation".into(), Value::String("host-native".into()));
            obj.insert("updatedAt".into(), Value::Number(r.updated_at.into()));
            Value::Object(obj)
        }
    }
}

fn sanitize_realname_value(rn: &RealnameRecord) -> Value {
    let mut obj = Map::new();
    obj.insert("status".into(), Value::String(rn.status.clone()));
    if let Some(b) = &rn.age_bracket {
        obj.insert("ageBracket".into(), Value::String(b.clone()));
    }
    if let Some(v) = rn.verified_at {
        obj.insert("verifiedAt".into(), Value::Number(v.into()));
    }
    if let Some(reason) = &rn.reason {
        obj.insert("reason".into(), Value::String(reason.clone()));
    }
    Value::Object(obj)
}

fn parse_realname(raw: &Value) -> RealnameRecord {
    let obj = raw.as_object();
    let status = obj
        .and_then(|m| m.get("status"))
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "unverified" | "pending" | "verified" | "rejected"))
        .unwrap_or("unverified")
        .to_string();
    let age_bracket = obj
        .and_then(|m| m.get("ageBracket"))
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "adult" | "minor" | "unknown"))
        .map(str::to_string);
    let verified_at = obj.and_then(|m| m.get("verifiedAt")).and_then(Value::as_u64);
    let reason = obj
        .and_then(|m| m.get("reason"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect());
    RealnameRecord {
        status,
        age_bracket,
        verified_at,
        reason,
    }
}

fn status_to_code(status: u16, body_code: Option<&str>) -> String {
    if let Some(code) = body_code {
        if matches!(
            code,
            "AUTH_INVALID_CREDENTIAL"
                | "AUTH_TOKEN_EXPIRED"
                | "AUTH_TOKEN_REVOKED"
                | "AUTH_LOCKED"
                | "AUTH_TRANSFER_INVALID"
                | "AUTH_TRANSFER_EXPIRED"
                | "AUTH_REALNAME_REQUIRED"
                | "AUTH_REALNAME_REJECTED"
                | "PROTOCOL_VERSION_UNSUPPORTED"
                | "RATE_LIMITED"
                | "ONLINE_INVALID_REQUEST"
                | "ONLINE_ENDPOINT_INVALID"
                | "ONLINE_OFFLINE"
                | "ONLINE_TIMEOUT"
                | "ONLINE_SERVER_ERROR"
                | "ONLINE_VAULT_UNSUPPORTED"
                | "ONLINE_VAULT_LOCKED"
                | "ONLINE_CONFLICT"
                | "ONLINE_NOT_FOUND"
                | "HOTFIX_FORBIDDEN_TARGET"
                | "HOTFIX_HASH_MISMATCH"
                | "HOTFIX_MANIFEST_INVALID"
                | "HOTFIX_CANCELLED"
                | "LIVEOPS_MAIL_ALREADY_CLAIMED"
                | "LIVEOPS_MAIL_EXPIRED"
                | "SOCIAL_USER_BLOCKED"
                | "SOCIAL_LIMIT_REACHED"
                | "GACHA_POOL_CLOSED"
                | "GACHA_INSUFFICIENT_CURRENCY"
                | "PAYMENT_CANCELLED"
                | "PAYMENT_VERIFY_FAILED"
                | "PAYMENT_PROVIDER_UNSUPPORTED"
        ) {
            return code.to_string();
        }
    }
    match status {
        400 => "ONLINE_INVALID_REQUEST",
        401 => "AUTH_INVALID_CREDENTIAL",
        403 => "AUTH_REALNAME_REQUIRED",
        404 => "ONLINE_NOT_FOUND",
        406 | 426 => "PROTOCOL_VERSION_UNSUPPORTED",
        408 | 504 => "ONLINE_TIMEOUT",
        409 => "ONLINE_CONFLICT",
        410 => "AUTH_TRANSFER_EXPIRED",
        422 => "AUTH_REALNAME_REJECTED",
        423 => "AUTH_LOCKED",
        429 => "RATE_LIMITED",
        _ => "ONLINE_SERVER_ERROR",
    }
    .to_string()
}

struct HttpReply {
    status: u16,
    headers: HashMap<String, String>,
    body: Value,
}

#[derive(Debug)]
struct SafeResolver {
    allow_loopback: bool,
    blocked_loopback_ports: Vec<u16>,
}

impl ureq::unversioned::resolver::Resolver for SafeResolver {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        config: &ureq::config::Config,
        timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let addrs =
            ureq::unversioned::resolver::DefaultResolver::default().resolve(uri, config, timeout)?;
        if addrs
            .iter()
            .any(|addr| is_forbidden_socket_addr(addr, self.allow_loopback, &self.blocked_loopback_ports))
        {
            return Err(ureq::Error::Io(std::io::Error::new(
                ErrorKind::PermissionDenied,
                "目标地址解析到被安全策略禁止的内网或本机回环 IP",
            )));
        }
        Ok(addrs)
    }
}

fn build_http_agent(
    config: ureq::config::Config,
    raw_url: &str,
    blocked_loopback_ports: &[u16],
) -> Result<ureq::Agent, VaultError> {
    let parsed = Url::parse(raw_url)
        .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点地址格式无效", 0))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点缺少主机名", 0))?;
    let allow_loopback = allow_loopback_http() && is_loopback_host(host);
    Ok(ureq::Agent::with_parts(
        config,
        ureq::unversioned::transport::DefaultConnector::default(),
        SafeResolver {
            allow_loopback,
            blocked_loopback_ports: blocked_loopback_ports.to_vec(),
        },
    ))
}

fn send_http(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    bearer: Option<&str>,
    idempotency_key: Option<&str>,
    json_payload: Option<&Value>,
    timeout: Duration,
    blocked_loopback_ports: &[u16],
) -> Result<HttpReply, VaultError> {
    let checked_idem = match idempotency_key {
        Some(raw) => Some(validate_idempotency_key(raw)?),
        None => None,
    };
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(10).min(timeout)))
        .timeout_global(Some(timeout))
        .max_redirects(0)
        .http_status_as_error(false)
        .build();
    let agent = build_http_agent(config, url, blocked_loopback_ports)?;

    let result = match method {
        "GET" => {
            let mut req = agent
                .get(url)
                .header("Accept", "application/json")
                .header("X-Api-Version", &PROTOCOL_VERSION.to_string());
            if let Some(tok) = bearer {
                req = req.header("Authorization", &format!("Bearer {tok}"));
            }
            if let Some(key) = checked_idem {
                req = req.header("Idempotency-Key", key);
            }
            for (k, v) in headers {
                req = req.header(k.as_str(), v.as_str());
            }
            req.call()
        }
        "POST" => {
            let mut req = agent
                .post(url)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .header("X-Api-Version", &PROTOCOL_VERSION.to_string());
            if let Some(tok) = bearer {
                req = req.header("Authorization", &format!("Bearer {tok}"));
            }
            if let Some(key) = checked_idem {
                req = req.header("Idempotency-Key", key);
            }
            for (k, v) in headers {
                req = req.header(k.as_str(), v.as_str());
            }
            match json_payload {
                Some(payload) => req.send_json(payload),
                None => req.send_empty(),
            }
        }
        _ => {
            return Err(VaultError::new(
                "ONLINE_INVALID_REQUEST",
                "仅支持 GET 或 POST 方法",
                400,
            ));
        }
    };

    let response = result.map_err(|e| match e {
        ureq::Error::Timeout(_) => VaultError::new("ONLINE_TIMEOUT", "在线请求超时", 504),
        ureq::Error::Tls(_) => {
            VaultError::new("ONLINE_ENDPOINT_INVALID", "TLS 握手或证书校验失败", 0)
        }
        ureq::Error::Io(io_err) if io_err.kind() == ErrorKind::PermissionDenied => {
            VaultError::new(
                "ONLINE_ENDPOINT_INVALID",
                "目标地址解析到被安全策略禁止的内网或本机回环地址",
                0,
            )
        }
        _ => VaultError::new("ONLINE_OFFLINE", "网络不可达或连接被中断", 0),
    })?;

    let status = response.status().as_u16();
    let mut resp_headers = HashMap::new();
    for (k, v) in response.headers() {
        if let Ok(val) = v.to_str() {
            resp_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }

    // 重定向绝不跟随，直接判为端点异常防止凭据跨源泄露
    if (300..400).contains(&status) {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "安全策略禁止鉴权或协议端点自动重定向",
            status,
        ));
    }

    if let Some(ver) = resp_headers.get("x-api-version") {
        let major = ver.trim().split('.').next().unwrap_or("");
        if major.parse::<u32>().ok() != Some(PROTOCOL_VERSION) {
            return Err(VaultError::new(
                "PROTOCOL_VERSION_UNSUPPORTED",
                format!("服务端协议版本 X-Api-Version={ver} 不兼容 v{PROTOCOL_VERSION}"),
                426,
            ));
        }
    }

    let bytes = response
        .into_body()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .read_to_vec()
        .map_err(|_| VaultError::new("ONLINE_SERVER_ERROR", "读取响应体失败或超出大小上限", 502))?;

    let body = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };

    Ok(HttpReply {
        status,
        headers: resp_headers,
        body,
    })
}

fn check_reply_ok(reply: &HttpReply) -> Result<(), VaultError> {
    if (200..300).contains(&reply.status) {
        return Ok(());
    }
    let err_obj = reply
        .body
        .get("error")
        .and_then(Value::as_object)
        .or_else(|| reply.body.as_object());
    let body_code = err_obj.and_then(|m| m.get("code")).and_then(Value::as_str);
    let body_msg = err_obj
        .and_then(|m| m.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("在线请求失败");
    let retry_after = reply
        .headers
        .get("retry-after")
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|s| s.min(3600));
    Err(VaultError::new(
        &status_to_code(reply.status, body_code),
        body_msg,
        reply.status,
    )
    .with_retry_after(retry_after))
}

fn parse_auth_vault_record(body: &Value, origin: String, fallback_account: Option<&str>) -> Result<VaultRecord, VaultError> {
    let token = body
        .get("token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            VaultError::new("ONLINE_SERVER_ERROR", "服务端未返回有效会话令牌", 502)
        })?
        .to_string();
    let refresh_token = body
        .get("refreshToken")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let expires_at = body.get("expiresAt").and_then(Value::as_u64);
    let account_obj = body.get("account").and_then(Value::as_object);
    let account_id = account_obj
        .and_then(|m| m.get("id").or_else(|| m.get("accountId")))
        .and_then(Value::as_str)
        .or_else(|| body.get("accountId").and_then(Value::as_str))
        .or(fallback_account)
        .unwrap_or("account")
        .trim()
        .chars()
        .take(128)
        .collect::<String>();
    let display_name = account_obj
        .and_then(|m| m.get("displayName"))
        .and_then(Value::as_str)
        .or_else(|| body.get("displayName").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(128).collect());
    let realname = account_obj
        .and_then(|m| m.get("realname"))
        .or_else(|| body.get("realname"))
        .filter(|v| v.is_object())
        .map(parse_realname);
    Ok(VaultRecord {
        format: VAULT_FORMAT,
        api_origin: origin,
        account_id,
        display_name,
        access_token: token,
        refresh_token,
        expires_at,
        realname,
        updated_at: now_ms(),
    })
}

fn require_bound_session(file: &Path, target_origin: &str) -> Result<VaultRecord, VaultError> {
    let Some(vault) = read_vault_unlocked(file)? else {
        return Err(VaultError::new(
            "AUTH_TOKEN_EXPIRED",
            "尚未登录或本地会话已清空",
            401,
        ));
    };
    if vault.api_origin != target_origin {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "拒绝向与已登录会话不同源的地址发送会话凭据",
            0,
        ));
    }
    Ok(vault)
}

/// 读取当前已保存的脱敏会话摘要（绝不返回令牌）。
pub fn status(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    finish(with_vault_lock(state, |file| {
        let vault = read_vault_unlocked(file)?;
        Ok(sanitize_summary(vault.as_ref()))
    }))
}

/// 账号密码登录：凭据直达 Rust，令牌落盘于宿主保险库，只回传脱敏摘要。
pub fn login(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/login")?;
        let username = required_str(map, "username")?;
        let password = required_str(map, "password")?;
        let device_id = required_str(map, "deviceId")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let payload = json!({
            "username": username,
            "password": password,
            "deviceId": device_id,
        });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            None,
            None,
            Some(&payload),
            timeout,
            &blocked_ports,
        )?;
        check_reply_ok(&reply)?;
        let record = parse_auth_vault_record(&reply.body, origin, Some(username))?;
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &record)?;
            Ok(sanitize_summary(Some(&record)))
        }).inspect(|_| {
            state.payment_sessions.lock().unwrap().clear_all();
        })
    })())
}

/// 校验并同步当前会话状态（携带宿主持有 Bearer 令牌）。
pub fn session(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/session")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let snap_token = vault.access_token.clone();
        let snap_account = vault.account_id.clone();
        let reply = send_http(
            "GET",
            &url,
            &headers,
            Some(&snap_token),
            None,
            None,
            timeout,
            &blocked_ports,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                clear_if_revoked(state, &snap_token);
            }
            return Err(err);
        }
        let account_obj = reply.body.get("account").and_then(Value::as_object);
        with_vault_lock(state, |file| {
            let mut cur = require_bound_session(file, &origin)?;
            if cur.access_token != snap_token || cur.account_id != snap_account {
                return Err(VaultError::new("AUTH_TOKEN_EXPIRED", "会话已在请求期间变更", 401));
            }
            if let Some(id) = account_obj
                .and_then(|m| m.get("id").or_else(|| m.get("accountId")))
                .and_then(Value::as_str)
                .or_else(|| reply.body.get("accountId").and_then(Value::as_str))
            {
                if !id.trim().is_empty() {
                    cur.account_id = id.trim().chars().take(128).collect();
                }
            }
            if let Some(name) = account_obj
                .and_then(|m| m.get("displayName"))
                .and_then(Value::as_str)
                .or_else(|| reply.body.get("displayName").and_then(Value::as_str))
            {
                let t = name.trim();
                if !t.is_empty() {
                    cur.display_name = Some(t.chars().take(128).collect());
                }
            }
            if let Some(exp) = reply.body.get("expiresAt").and_then(Value::as_u64) {
                cur.expires_at = Some(exp);
            }
            if let Some(rn) = account_obj
                .and_then(|m| m.get("realname"))
                .or_else(|| reply.body.get("realname"))
                .filter(|v| v.is_object())
            {
                cur.realname = Some(parse_realname(rn));
            }
            cur.updated_at = now_ms();
            write_vault_unlocked(file, &cur)?;
            Ok(sanitize_summary(Some(&cur)))
        })
    })())
}

/// 使用宿主持有的 refreshToken 刷新会话令牌。
pub fn refresh(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/refresh")?;
        let headers = sanitize_headers(map);
        let idempotency_key = optional_idempotency_key(map)?;
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let snap_token = vault.access_token.clone();
        let snap_account = vault.account_id.clone();
        let Some(refresh_token) = vault.refresh_token.clone() else {
            return Err(VaultError::new(
                "AUTH_TOKEN_EXPIRED",
                "当前会话没有可用的刷新令牌，请重新登录",
                401,
            ));
        };
        let payload = json!({ "refreshToken": refresh_token });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            Some(&snap_token),
            idempotency_key,
            Some(&payload),
            timeout,
            &blocked_ports,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                clear_if_revoked(state, &snap_token);
            }
            return Err(err);
        }
        let next_token = reply
            .body
            .get("token")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                VaultError::new("ONLINE_SERVER_ERROR", "刷新接口未返回新的会话令牌", 502)
            })?
            .to_string();
        let next_refresh = reply
            .body
            .get("refreshToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let next_exp = reply.body.get("expiresAt").and_then(Value::as_u64);
        with_vault_lock(state, |file| {
            let mut cur = require_bound_session(file, &origin)?;
            if cur.access_token != snap_token || cur.account_id != snap_account {
                return Err(VaultError::new("AUTH_TOKEN_EXPIRED", "会话已在刷新期间变更，请重试", 401));
            }
            cur.access_token = next_token;
            if let Some(nr) = next_refresh {
                cur.refresh_token = Some(nr);
            }
            if let Some(exp) = next_exp {
                cur.expires_at = Some(exp);
            }
            cur.updated_at = now_ms();
            write_vault_unlocked(file, &cur)?;
            Ok(sanitize_summary(Some(&cur)))
        })
    })())
}

/// 登出：尽力通知服务端吊销会话，无论离线或远端失败均清空本地保险库。
pub fn logout(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let maybe_url = optional_str(map, "url").map(validate_url).transpose()?;
        if let Some((ref url, _)) = maybe_url {
            assert_exact_path(url, "/v1/account/logout")?;
        }
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let existing = with_vault_lock(state, |file| {
            let cur = read_vault_unlocked(file)?;
            clear_vault_unlocked(file);
            Ok(cur)
        })?;
        state.payment_sessions.lock().unwrap().clear_all();
        if let (Some(vault), Some((url, origin))) = (existing, maybe_url) {
            if vault.api_origin == origin {
                let _ = send_http(
                    "POST",
                    &url,
                    &headers,
                    Some(&vault.access_token),
                    None,
                    Some(&json!({})),
                    timeout,
                    &blocked_ports,
                );
            }
        }
        Ok(sanitize_summary(None))
    })())
}

/// 签发跨端引继码（鉴权由宿主附带；引继密码不落盘）。
pub fn issue_transfer(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/transfer/issue")?;
        let transfer_password = required_str(map, "transferPassword")?;
        let idempotency_key = optional_idempotency_key(map)?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let snap_token = vault.access_token.clone();
        let payload = json!({ "transferPassword": transfer_password });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            Some(&snap_token),
            idempotency_key,
            Some(&payload),
            timeout,
            &blocked_ports,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                clear_if_revoked(state, &snap_token);
            }
            return Err(err);
        }
        let code = reply
            .body
            .get("transferCode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                VaultError::new("ONLINE_SERVER_ERROR", "服务端未返回有效引继码", 502)
            })?;
        let expires_at = reply
            .body
            .get("expiresAt")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        Ok(json!({
            "transferCode": code,
            "expiresAt": expires_at,
        }))
    })())
}

/// 核销引继码并换取新会话（凭据留存宿主保险库，仅返回脱敏摘要）。
pub fn redeem_transfer(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/transfer/redeem")?;
        let transfer_code = required_str(map, "transferCode")?;
        let transfer_password = required_str(map, "transferPassword")?;
        let device_id = required_str(map, "deviceId")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let payload = json!({
            "transferCode": transfer_code,
            "transferPassword": transfer_password,
            "deviceId": device_id,
        });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            None,
            None,
            Some(&payload),
            timeout,
            &blocked_ports,
        )?;
        check_reply_ok(&reply)?;
        let record = parse_auth_vault_record(&reply.body, origin, None)?;
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &record)?;
            Ok(sanitize_summary(Some(&record)))
        }).inspect(|_| {
            state.payment_sessions.lock().unwrap().clear_all();
        })
    })())
}

/// 查询实名核验状态（返回脱敏结果，绝不返回证件号）。
pub fn realname_status(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/realname")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let snap_token = vault.access_token.clone();
        let snap_account = vault.account_id.clone();
        let reply = send_http(
            "GET",
            &url,
            &headers,
            Some(&snap_token),
            None,
            None,
            timeout,
            &blocked_ports,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                clear_if_revoked(state, &snap_token);
            }
            return Err(err);
        }
        let rn = parse_realname(&reply.body);
        let _ = with_vault_lock(state, |file| {
            if let Ok(Some(mut cur)) = read_vault_unlocked(file) {
                if cur.access_token == snap_token && cur.account_id == snap_account && cur.api_origin == origin {
                    cur.realname = Some(rn.clone());
                    cur.updated_at = now_ms();
                    write_vault_unlocked(file, &cur)?;
                }
            }
            Ok(())
        });
        Ok(sanitize_realname_value(&rn))
    })())
}

/// 提交实名核验：证件号仅直传远端，不写入本地保险库也不回传前端。
pub fn realname_submit(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        assert_exact_path(&url, "/v1/account/realname")?;
        let legal_name = required_str(map, "legalName")?;
        let id_number = required_str(map, "idNumber")?;
        let id_type = optional_str(map, "idType").unwrap_or("national_id");
        let idempotency_key = optional_idempotency_key(map)?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let snap_token = vault.access_token.clone();
        let snap_account = vault.account_id.clone();
        let payload = json!({
            "legalName": legal_name,
            "idNumber": id_number,
            "idType": id_type,
        });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            Some(&snap_token),
            idempotency_key,
            Some(&payload),
            timeout,
            &blocked_ports,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                clear_if_revoked(state, &snap_token);
            }
            return Err(err);
        }
        let rn = parse_realname(&reply.body);
        let _ = with_vault_lock(state, |file| {
            if let Ok(Some(mut cur)) = read_vault_unlocked(file) {
                if cur.access_token == snap_token && cur.account_id == snap_account && cur.api_origin == origin {
                    cur.realname = Some(rn.clone());
                    cur.updated_at = now_ms();
                    write_vault_unlocked(file, &cur)?;
                }
            }
            Ok(())
        });
        Ok(sanitize_realname_value(&rn))
    })())
}

/// 公开非鉴权协议请求（如 GET /v1/routes、GET /v1/trust/signing-list、GET /v1/hotfix/manifest、GET /v1/liveops/schedule），绝不附加本地会话令牌。
pub fn public_request(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let method = required_str(map, "method")?;
        let (url, _origin) = validate_url(required_str(map, "url")?)?;
        let headers = sanitize_headers(map);
        let idempotency_key = optional_idempotency_key(map)?;
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let payload = map.get("body").filter(|v| !v.is_null());
        let reply = send_http(
            method,
            &url,
            &headers,
            None,
            idempotency_key,
            payload,
            timeout,
            &blocked_ports,
        )?;
        Ok(json!({
            "status": reply.status,
            "headers": reply.headers,
            "body": reply.body,
        }))
    })())
}

fn is_safe_path_shape(path: &str) -> bool {
    if !path.starts_with('/') {
        return false;
    }
    if path.contains("..")
        || path.contains('\\')
        || path.contains('%')
        || path.contains(';')
        || path.contains("//")
        || path.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return false;
    }
    true
}

fn assert_exact_path(url: &str, expected: &str) -> Result<(), VaultError> {
    let parsed = Url::parse(url)
        .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点地址格式无效", 0))?;
    let path = parsed.path();
    if !is_safe_path_shape(path) || path != expected {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            format!("请求路径与账号端点声明不匹配：{path}"),
            0,
        ));
    }
    Ok(())
}

fn is_allowed_authed_path(path: &str) -> bool {
    is_safe_path_shape(path)
        && (path.starts_with("/v1/liveops/")
            || path.starts_with("/v1/social/")
            || path.starts_with("/v1/gacha/"))
}

fn is_allowed_payment_path(path: &str) -> bool {
    is_safe_path_shape(path) && path.starts_with("/v1/payment/")
}

fn strip_credential_keys(body: Value) -> Value {
    match body {
        Value::Array(arr) => Value::Array(arr.into_iter().map(strip_credential_keys).collect()),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if matches!(
                    k.as_str(),
                    "token" | "accessToken" | "refreshToken" | "password"
                ) {
                    continue;
                }
                out.insert(k, strip_credential_keys(v));
            }
            Value::Object(out)
        }
        other => other,
    }
}

fn strip_payment_secrets(body: Value) -> Value {
    match body {
        Value::Array(arr) => Value::Array(arr.into_iter().map(strip_payment_secrets).collect()),
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if matches!(
                    k.as_str(),
                    "token"
                        | "accessToken"
                        | "refreshToken"
                        | "password"
                        | "clientSecret"
                        | "callbackSecret"
                        | "webhookSecret"
                        | "providerToken"
                        | "receiptRaw"
                        | "providerSignature"
                        | "callbackPayload"
                ) {
                    continue;
                }
                out.insert(k, strip_payment_secrets(v));
            }
            Value::Object(out)
        }
        other => other,
    }
}

/// 第 3 批受限鉴权代理（doc-v1.132.0）：
/// 仅放行 GET/POST 与 `/v1/liveops/`、`/v1/social/`、`/v1/gacha/` 前缀（绝不放行 `/v1/payment/`），
/// 强绑定已登录 `apiOrigin`，自动注入 Bearer 与可选 `Idempotency-Key`，遇 401 `AUTH_TOKEN_REVOKED` 自动清库。
pub fn authed_request(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let method = required_str(map, "method")?;
        if method != "GET" && method != "POST" {
            return Err(VaultError::new(
                "ONLINE_INVALID_REQUEST",
                "受限鉴权代理仅支持 GET 或 POST 方法",
                400,
            ));
        }
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let parsed = Url::parse(&url)
            .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点地址格式无效", 0))?;
        if !is_allowed_authed_path(parsed.path()) {
            return Err(VaultError::new(
                "ONLINE_ENDPOINT_INVALID",
                format!("受限鉴权路由拒绝未列入白名单的路径：{}", parsed.path()),
                0,
            ));
        }
        let headers = sanitize_headers(map);
        let idempotency_key = optional_idempotency_key(map)?;
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let empty_obj = json!({});
        let payload = if method == "POST" {
            Some(map.get("body").filter(|v| !v.is_null()).unwrap_or(&empty_obj))
        } else {
            None
        };
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let reply = send_http(
            method,
            &url,
            &headers,
            Some(&vault.access_token),
            idempotency_key,
            payload,
            timeout,
            &blocked_ports,
        )?;
        if reply.status == 401 {
            let err_obj = reply
                .body
                .get("error")
                .and_then(Value::as_object)
                .or_else(|| reply.body.as_object());
            if err_obj
                .and_then(|m| m.get("code"))
                .and_then(Value::as_str)
                == Some("AUTH_TOKEN_REVOKED")
            {
                clear_if_revoked(state, &vault.access_token);
            }
        }
        Ok(json!({
            "status": reply.status,
            "headers": reply.headers,
            "body": strip_credential_keys(reply.body),
        }))
    })())
}

// ============================================================================
// Phase 5 第 4 批：支付专属宿主路由与一次性本地回环 HMAC-SHA256 回调验签（doc-v1.132.0）
// ============================================================================

#[derive(Clone, Debug)]
struct PendingOrderSecrets {
    origin: String,
    account_id: String,
    callback_secret: Option<String>,
    provider_token: Option<String>,
    created_ms: u64,
}

#[derive(Clone, Debug)]
enum CallbackPhase {
    Pending,
    Verifying,
    Paid {
        order: Option<Value>,
        balances: Option<Value>,
    },
    Failed(VaultError),
    Cancelled,
    Expired,
}

struct PaymentCallbackJob {
    callback_id: String,
    order_id: String,
    account_id: String,
    expires_at: u64,
    cancel: AtomicBool,
    phase: Mutex<CallbackPhase>,
}

#[derive(Default)]
pub struct PaymentSessions {
    pending_secrets: HashMap<String, PendingOrderSecrets>,
    secret_order: VecDeque<String>,
    callbacks: HashMap<String, Arc<PaymentCallbackJob>>,
    callback_order: VecDeque<String>,
    callback_ports: HashMap<String, u16>,
}

impl PaymentSessions {
    fn active_ports(&self) -> Vec<u16> {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for &port in self.callback_ports.values() {
            if seen.insert(port) {
                out.push(port);
            }
        }
        out
    }

    fn active_count(&self) -> usize {
        self.callbacks
            .values()
            .filter(|j| {
                matches!(
                    *j.phase.lock().unwrap(),
                    CallbackPhase::Pending | CallbackPhase::Verifying
                )
            })
            .count()
    }

    fn sweep(&mut self, now: u64) {
        self.pending_secrets
            .retain(|_, v| now.saturating_sub(v.created_ms) <= PAYMENT_SECRET_TTL_MS);
        self.secret_order
            .retain(|k| self.pending_secrets.contains_key(k));
        while self.pending_secrets.len() >= MAX_TRACKED_PAYMENTS {
            let Some(oldest) = self.secret_order.pop_front() else {
                break;
            };
            self.pending_secrets.remove(&oldest);
        }
        // 已过期的空闲 Pending 会话转为 Expired，避免长期占满队列和阻止淘汰
        for job in self.callbacks.values() {
            if now >= job.expires_at {
                let mut g = job.phase.lock().unwrap();
                if matches!(*g, CallbackPhase::Pending) {
                    *g = CallbackPhase::Expired;
                }
            }
        }
        let mut idx = 0usize;
        while self.callbacks.len() >= MAX_TRACKED_PAYMENTS && idx < self.callback_order.len() {
            let id = self.callback_order[idx].clone();
            let active = self.callbacks.get(&id).is_some_and(|j| {
                matches!(
                    *j.phase.lock().unwrap(),
                    CallbackPhase::Pending | CallbackPhase::Verifying
                )
            });
            if active {
                idx += 1;
                continue;
            }
            self.callback_order.remove(idx);
            self.callbacks.remove(&id);
        }
    }

    pub fn clear_all(&mut self) {
        self.pending_secrets.clear();
        self.secret_order.clear();
        self.callback_ports.clear();
        for job in self.callbacks.values() {
            job.cancel.store(true, Ordering::Relaxed);
            let mut g = job.phase.lock().unwrap();
            if matches!(*g, CallbackPhase::Pending) {
                *g = CallbackPhase::Cancelled;
            }
        }
    }
}

fn active_callback_ports(state: &HostState) -> Vec<u16> {
    state.payment_sessions.lock().unwrap().active_ports()
}

struct CallbackPortGuard {
    sessions: Arc<Mutex<PaymentSessions>>,
    callback_id: String,
}

impl Drop for CallbackPortGuard {
    fn drop(&mut self) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.callback_ports.remove(&self.callback_id);
        }
    }
}

fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    let mut key_block = [0u8; 64];
    if secret.len() > 64 {
        let hashed = Sha256::digest(secret);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    let final_digest = outer.finalize();
    final_digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn normalize_sig_hex(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_prefix = trimmed
        .strip_prefix("sha256=")
        .or_else(|| trimmed.strip_prefix("SHA256="))
        .unwrap_or(trimmed);
    without_prefix.trim().to_ascii_lowercase()
}

fn extract_order_secrets(body: &Value) -> Option<(String, Option<String>, Option<String>)> {
    let order = body.get("order").filter(|v| v.is_object()).unwrap_or(body);
    let obj = order.as_object()?;
    let order_id = obj
        .get("orderId")
        .or_else(|| obj.get("id"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if order_id.is_empty() {
        return None;
    }
    let callback_secret = obj
        .get("callbackSecret")
        .or_else(|| body.get("callbackSecret"))
        .or_else(|| obj.get("webhookSecret"))
        .or_else(|| body.get("webhookSecret"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let provider_token = obj
        .get("providerToken")
        .or_else(|| body.get("providerToken"))
        .or_else(|| obj.get("clientSecret"))
        .or_else(|| body.get("clientSecret"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if callback_secret.is_some() || provider_token.is_some() {
        Some((order_id, callback_secret, provider_token))
    } else {
        None
    }
}

/// 第 4 批支付专属宿主请求路由（`host.online.payment.request`）：
/// 严格仅放行 `/v1/payment/` 前缀，截留回调密钥并剥离全部高敏字段后回传脱敏摘要。
pub fn payment_request(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let method = required_str(map, "method")?;
        if method != "GET" && method != "POST" {
            return Err(VaultError::new(
                "ONLINE_INVALID_REQUEST",
                "支付宿主路由仅支持 GET 或 POST 方法",
                400,
            ));
        }
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let parsed = Url::parse(&url)
            .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "端点地址格式无效", 0))?;
        if !is_allowed_payment_path(parsed.path()) {
            return Err(VaultError::new(
                "ONLINE_ENDPOINT_INVALID",
                format!("支付宿主路由拒绝未列入白名单的路径：{}", parsed.path()),
                0,
            ));
        }
        let headers = sanitize_headers(map);
        let idempotency_key = optional_idempotency_key(map)?;
        let timeout = timeout_from(map);
        let blocked_ports = active_callback_ports(state);
        let empty_obj = json!({});
        let payload = if method == "POST" {
            Some(map.get("body").filter(|v| !v.is_null()).unwrap_or(&empty_obj))
        } else {
            None
        };
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let reply = send_http(
            method,
            &url,
            &headers,
            Some(&vault.access_token),
            idempotency_key,
            payload,
            timeout,
            &blocked_ports,
        )?;
        if reply.status == 401 {
            let err_obj = reply
                .body
                .get("error")
                .and_then(Value::as_object)
                .or_else(|| reply.body.as_object());
            if err_obj
                .and_then(|m| m.get("code"))
                .and_then(Value::as_str)
                == Some("AUTH_TOKEN_REVOKED")
            {
                clear_if_revoked(state, &vault.access_token);
            }
        }
        if (200..300).contains(&reply.status) {
            if let Some((order_id, callback_secret, provider_token)) =
                extract_order_secrets(&reply.body)
            {
                let now = now_ms();
                let mut sessions = state.payment_sessions.lock().unwrap();
                sessions.sweep(now);
                sessions.secret_order.retain(|k| k != &order_id);
                sessions.secret_order.push_back(order_id.clone());
                sessions.pending_secrets.insert(
                    order_id,
                    PendingOrderSecrets {
                        origin,
                        account_id: vault.account_id.clone(),
                        callback_secret,
                        provider_token,
                        created_ms: now,
                    },
                );
            }
        }
        Ok(json!({
            "status": reply.status,
            "headers": reply.headers,
            "body": strip_payment_secrets(reply.body),
        }))
    })())
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<String, (u16, &'static str)> {
    let mut buf = Vec::new();
    let read = reader
        .take((max_bytes + 1) as u64)
        .read_until(b'\n', &mut buf)
        .map_err(|_| (400u16, "malformed header"))?;
    if read == 0 {
        return Err((400, "empty request"));
    }
    if buf.len() > max_bytes {
        return Err((431, "header too large"));
    }
    String::from_utf8(buf).map_err(|_| (400, "invalid utf8"))
}

fn read_loopback_http_request_from<R: BufRead>(
    reader: &mut R,
) -> Result<(String, String, HashMap<String, String>, Vec<u8>), (u16, &'static str)> {
    let request_line = read_bounded_line(reader, MAX_PAYMENT_HEADER_LINE_BYTES)?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let raw_target = parts.next().unwrap_or("");
    let path = raw_target.split('?').next().unwrap_or("").to_string();

    let mut headers = HashMap::new();
    let mut content_len: usize = 0;
    let mut total_header_bytes: usize = 0;
    let mut saw_blank = false;
    for _ in 0..64 {
        let line = match read_bounded_line(reader, MAX_PAYMENT_HEADER_LINE_BYTES) {
            Ok(l) => l,
            Err((400, "empty request")) => return Err((400, "malformed header")),
            Err(e) => return Err(e),
        };
        total_header_bytes = total_header_bytes.saturating_add(line.len());
        if total_header_bytes > MAX_PAYMENT_HEADER_BYTES {
            return Err((431, "headers too large"));
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            saw_blank = true;
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_len = val.parse::<usize>().map_err(|_| (400u16, "bad length"))?;
                if content_len > MAX_PAYMENT_CALLBACK_BYTES {
                    return Err((413, "payload too large"));
                }
            }
            headers.insert(key, val);
        }
    }
    if !saw_blank {
        return Err((431, "too many headers"));
    }
    let mut body = vec![0u8; content_len];
    if content_len > 0 && reader.read_exact(&mut body).is_err() {
        return Err((400, "incomplete body"));
    }
    Ok((method, path, headers, body))
}

fn read_loopback_http_request(
    stream: &mut TcpStream,
) -> Result<(String, String, HashMap<String, String>, Vec<u8>), (u16, &'static str)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut reader = BufReader::new(stream.try_clone().map_err(|_| (500u16, "internal"))?);
    read_loopback_http_request_from(&mut reader)
}

fn write_loopback_http_response(stream: &mut TcpStream, status: u16, json_body: &str) {
    let reason = match status {
        200 => "OK",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        431 => "Request Header Fields Too Large",
        _ => "Bad Request",
    };
    let raw = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json_body}",
        json_body.len()
    );
    let _ = stream.write_all(raw.as_bytes());
    let _ = stream.flush();
}

/// 启动一次性 Rust 本地回环支付回调接收器（`host.online.payment.callback.start`）：
/// 绝不向 WebView 透传秘钥或票据原文，收到回调后用 HMAC-SHA256 验签并直连服务端 `/v1/payment/orders/verify`。
pub fn payment_callback_start(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let order_id = required_str(map, "orderId")?.trim().to_string();
        if order_id.is_empty() || order_id.len() > 128 {
            return Err(VaultError::new(
                "ONLINE_INVALID_REQUEST",
                "缺少合法的订单标识 orderId",
                400,
            ));
        }
        let (verify_url, origin) = validate_url(required_str(map, "verifyUrl")?)?;
        let parsed_verify = Url::parse(&verify_url)
            .map_err(|_| VaultError::new("ONLINE_ENDPOINT_INVALID", "核验地址格式无效", 0))?;
        if !is_safe_path_shape(parsed_verify.path())
            || parsed_verify.path() != "/v1/payment/orders/verify"
        {
            return Err(VaultError::new(
                "ONLINE_ENDPOINT_INVALID",
                "支付回调仅允许直连 /v1/payment/orders/verify",
                0,
            ));
        }
        let headers = sanitize_headers(map);
        let timeout_ms = map
            .get("timeoutMs")
            .and_then(Value::as_u64)
            .unwrap_or(DEFAULT_PAYMENT_CALLBACK_TIMEOUT_MS)
            .clamp(5_000, MAX_PAYMENT_CALLBACK_TIMEOUT_MS);

        let vault_path = vault_file(state)?.to_path_buf();
        let initial_vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let expected_account = initial_vault.account_id;

        let started_ms = now_ms();
        {
            let mut sessions = state.payment_sessions.lock().unwrap();
            sessions.sweep(started_ms);
            if sessions.active_count() >= MAX_CONCURRENT_PAYMENT_CALLBACKS {
                return Err(VaultError::new(
                    "RATE_LIMITED",
                    "并发支付回调监听已达上限，请稍后重试",
                    429,
                ));
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| {
            VaultError::new(
                "PAYMENT_PROVIDER_UNSUPPORTED",
                format!("无法绑定本地支付回调监听端口：{e}"),
                0,
            )
        })?;
        let port = listener
            .local_addr()
            .map_err(|e| VaultError::new("PAYMENT_PROVIDER_UNSUPPORTED", e.to_string(), 0))?
            .port();
        listener.set_nonblocking(true).map_err(|e| {
            VaultError::new("PAYMENT_PROVIDER_UNSUPPORTED", e.to_string(), 0)
        })?;

        let callback_id = crate::random_token()[..32].to_string();
        let callback_nonce = crate::random_token()[..32].to_string();
        let callback_url = format!("http://127.0.0.1:{port}/payment-callback/{callback_id}");
        let expires_at = started_ms.saturating_add(timeout_ms);

        let job = Arc::new(PaymentCallbackJob {
            callback_id: callback_id.clone(),
            order_id: order_id.clone(),
            account_id: expected_account.clone(),
            expires_at,
            cancel: AtomicBool::new(false),
            phase: Mutex::new(CallbackPhase::Pending),
        });
        let pending_secret = {
            let mut sessions = state.payment_sessions.lock().unwrap();
            sessions.sweep(started_ms);
            if sessions.active_count() >= MAX_CONCURRENT_PAYMENT_CALLBACKS {
                return Err(VaultError::new(
                    "RATE_LIMITED",
                    "并发支付回调监听已达上限，请稍后重试",
                    429,
                ));
            }
            let matched = sessions
                .pending_secrets
                .get(&order_id)
                .is_some_and(|s| s.origin == origin && s.account_id == expected_account);
            let secret = if matched {
                sessions.pending_secrets.get(&order_id).cloned()
            } else {
                None
            };
            sessions.callback_ports.insert(callback_id.clone(), port);
            sessions.callback_order.push_back(callback_id.clone());
            sessions.callbacks.insert(callback_id.clone(), job.clone());
            secret
        };
        let callback_secret = pending_secret
            .as_ref()
            .and_then(|s| s.callback_secret.clone());
        let provider_token = pending_secret
            .as_ref()
            .and_then(|s| s.provider_token.clone());

        let job_bg = job.clone();
        let cb_id_bg = callback_id.clone();
        let cb_nonce_bg = callback_nonce.clone();
        let order_id_bg = order_id.clone();
        let origin_bg = origin.clone();
        let expected_account_bg = expected_account;
        let vault_lock_bg = state.online_vault_lock.clone();
        let payment_sessions_bg = state.payment_sessions.clone();
        std::thread::spawn(move || {
            let _port_guard = CallbackPortGuard {
                sessions: payment_sessions_bg.clone(),
                callback_id: cb_id_bg.clone(),
            };
            let listener = listener;
            let expected_path = format!("/payment-callback/{cb_id_bg}");
            loop {
                if job_bg.cancel.load(Ordering::Relaxed) {
                    let mut g = job_bg.phase.lock().unwrap();
                    if matches!(*g, CallbackPhase::Pending) {
                        *g = CallbackPhase::Cancelled;
                    }
                    break;
                }
                if now_ms() >= expires_at {
                    let mut g = job_bg.phase.lock().unwrap();
                    if matches!(*g, CallbackPhase::Pending) {
                        *g = CallbackPhase::Expired;
                    }
                    break;
                }
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let parsed = match read_loopback_http_request(&mut stream) {
                            Ok(v) => v,
                            Err((st, msg)) => {
                                write_loopback_http_response(
                                    &mut stream,
                                    st,
                                    &json!({ "error": msg }).to_string(),
                                );
                                continue;
                            }
                        };
                        let (method, req_path, cb_headers, raw_body) = parsed;
                        if method != "POST" || req_path != expected_path {
                            write_loopback_http_response(
                                &mut stream,
                                if method != "POST" { 405 } else { 404 },
                                &json!({ "error": "invalid callback target" }).to_string(),
                            );
                            continue;
                        }
                        let cb_json: Value = serde_json::from_slice(&raw_body).unwrap_or(Value::Null);
                        let got_nonce = cb_json
                            .get("nonce")
                            .or_else(|| cb_json.get("callbackNonce"))
                            .and_then(Value::as_str)
                            .or_else(|| {
                                cb_headers.get("x-payment-nonce").map(String::as_str)
                            })
                            .unwrap_or("")
                            .trim();
                        let got_order = cb_json
                            .get("orderId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        if !constant_time_eq(got_nonce.as_bytes(), cb_nonce_bg.as_bytes())
                            || got_order != Some(order_id_bg.as_str())
                        {
                            write_loopback_http_response(
                                &mut stream,
                                403,
                                &json!({ "error": { "code": "PAYMENT_VERIFY_FAILED" } }).to_string(),
                            );
                            *job_bg.phase.lock().unwrap() = CallbackPhase::Failed(VaultError::new(
                                "PAYMENT_VERIFY_FAILED",
                                "支付回调防重放口令或订单标识校验失败",
                                422,
                            ));
                            break;
                        }
                        let secret = match callback_secret.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            Some(s) => s,
                            None => {
                                write_loopback_http_response(
                                    &mut stream,
                                    403,
                                    &json!({ "error": { "code": "PAYMENT_VERIFY_FAILED" } })
                                        .to_string(),
                                );
                                *job_bg.phase.lock().unwrap() = CallbackPhase::Failed(
                                    VaultError::new(
                                        "PAYMENT_VERIFY_FAILED",
                                        "缺少支付回调验签秘钥，拒绝未验签回调",
                                        403,
                                    ),
                                );
                                break;
                            }
                        };
                        let provided_sig = cb_headers
                            .get("x-payment-signature")
                            .map(|s| normalize_sig_hex(s))
                            .unwrap_or_default();
                        let mut signing_bytes = Vec::with_capacity(
                            cb_id_bg.len() + order_id_bg.len() + cb_nonce_bg.len() + 3 + raw_body.len(),
                        );
                        signing_bytes.extend_from_slice(cb_id_bg.as_bytes());
                        signing_bytes.push(b':');
                        signing_bytes.extend_from_slice(order_id_bg.as_bytes());
                        signing_bytes.push(b':');
                        signing_bytes.extend_from_slice(cb_nonce_bg.as_bytes());
                        signing_bytes.push(b':');
                        signing_bytes.extend_from_slice(&raw_body);
                        let expected_sig = hmac_sha256_hex(secret.as_bytes(), &signing_bytes);
                        if !constant_time_eq(provided_sig.as_bytes(), expected_sig.as_bytes()) {
                            write_loopback_http_response(
                                &mut stream,
                                403,
                                &json!({ "error": { "code": "PAYMENT_VERIFY_FAILED" } })
                                    .to_string(),
                            );
                            *job_bg.phase.lock().unwrap() = CallbackPhase::Failed(
                                VaultError::new(
                                    "PAYMENT_VERIFY_FAILED",
                                    "支付回调 HMAC-SHA256 签名校验未通过",
                                    422,
                                ),
                            );
                            break;
                        }

                        *job_bg.phase.lock().unwrap() = CallbackPhase::Verifying;
                        let mut verify_body = Map::new();
                        verify_body.insert("orderId".into(), Value::String(order_id_bg.clone()));
                        verify_body
                            .insert("callbackId".into(), Value::String(cb_id_bg.clone()));
                        verify_body
                            .insert("callbackNonce".into(), Value::String(cb_nonce_bg.clone()));
                        if let Some(r) = cb_json.get("receiptRaw").filter(|v| !v.is_null()) {
                            verify_body.insert("receiptRaw".into(), r.clone());
                        }
                        if let Some(s) = cb_json.get("providerSignature").filter(|v| !v.is_null()) {
                            verify_body.insert("providerSignature".into(), s.clone());
                        }
                        if let Some(ref ptok) = provider_token {
                            verify_body.insert("providerToken".into(), Value::String(ptok.clone()));
                        }

                        let vault_res = with_vault_lock_path(&vault_path, &vault_lock_bg, |file| {
                            if job_bg.cancel.load(Ordering::SeqCst) {
                                return Err(VaultError::new("PAYMENT_CANCELLED", "支付回调会话已取消", 409));
                            }
                            let v = require_bound_session(file, &origin_bg)?;
                            if v.account_id != expected_account_bg {
                                return Err(VaultError::new("AUTH_TOKEN_EXPIRED", "当前登录账号已变更，拒绝跨账号核验支付回调", 401));
                            }
                            Ok(v)
                        });
                        let verify_outcome = (|| -> Result<(Option<Value>, Option<Value>), VaultError> {
                            let vault = vault_res?;
                            let snap_token = vault.access_token.clone();
                            let idem = format!("pay-verify-{}", &cb_id_bg[..16]);
                            let blocked_ports = payment_sessions_bg.lock().unwrap().active_ports();
                            let reply = send_http(
                                "POST",
                                &verify_url,
                                &headers,
                                Some(&snap_token),
                                Some(&idem),
                                Some(&Value::Object(verify_body)),
                                Duration::from_millis(15_000),
                                &blocked_ports,
                            )?;
                            if let Err(err) = check_reply_ok(&reply) {
                                if err.code == "AUTH_TOKEN_REVOKED" {
                                    clear_vault_if_token_matches(
                                        &vault_path,
                                        &vault_lock_bg,
                                        &payment_sessions_bg,
                                        &snap_token,
                                    );
                                }
                                return Err(err);
                            }
                            let clean = strip_payment_secrets(reply.body);
                            let order_val = clean.get("order").cloned();
                            let balances_val = clean.get("balances").cloned();
                            Ok((order_val, balances_val))
                        })();

                        payment_sessions_bg
                            .lock()
                            .unwrap()
                            .pending_secrets
                            .remove(&order_id_bg);
                        match verify_outcome {
                            Ok((order, balances)) => {
                                write_loopback_http_response(
                                    &mut stream,
                                    200,
                                    &json!({ "ok": true }).to_string(),
                                );
                                *job_bg.phase.lock().unwrap() =
                                    CallbackPhase::Paid { order, balances };
                            }
                            Err(err) => {
                                write_loopback_http_response(
                                    &mut stream,
                                    if err.status >= 400 { err.status } else { 422 },
                                    &json!({ "error": err.to_error_value() }).to_string(),
                                );
                                *job_bg.phase.lock().unwrap() = CallbackPhase::Failed(err);
                            }
                        }
                        break;
                    }
                    Err(err) if err.kind() == ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(err) => {
                        *job_bg.phase.lock().unwrap() = CallbackPhase::Failed(VaultError::new(
                            "PAYMENT_PROVIDER_UNSUPPORTED",
                            format!("支付回调监听异常：{err}"),
                            0,
                        ));
                        break;
                    }
                }
            }
        });

        Ok(json!({
            "callbackId": callback_id,
            "callbackUrl": callback_url,
            "callbackNonce": callback_nonce,
            "channelKind": "host-loopback",
            "expiresAt": expires_at,
        }))
    })())
}

/// 轮询或取消支付回调监听（`host.online.payment.callback.poll`）：绝不回传任何秘钥或票据原文。
pub fn payment_callback_poll(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let callback_id = required_str(map, "callbackId")?.trim().to_string();
        let action = optional_str(map, "action").unwrap_or("poll");
        let job = state
            .payment_sessions
            .lock()
            .unwrap()
            .callbacks
            .get(&callback_id)
            .cloned()
            .ok_or_else(|| {
                VaultError::new("ONLINE_NOT_FOUND", "未找到对应的支付回调会话", 404)
            })?;
        let cur_account = with_vault_lock(state, |f| Ok(read_vault_unlocked(f)?.map(|v| v.account_id)))?;
        if cur_account.as_deref() != Some(job.account_id.as_str()) {
            return Err(VaultError::new("ONLINE_NOT_FOUND", "未找到对应的支付回调会话", 404));
        }

        if action == "cancel" {
            job.cancel.store(true, Ordering::Relaxed);
            let mut g = job.phase.lock().unwrap();
            if matches!(*g, CallbackPhase::Pending) {
                *g = CallbackPhase::Cancelled;
            }
            state
                .payment_sessions
                .lock()
                .unwrap()
                .pending_secrets
                .remove(&job.order_id);
        }

        let phase = job.phase.lock().unwrap().clone();
        let mut out = Map::new();
        out.insert("callbackId".into(), Value::String(job.callback_id.clone()));
        out.insert("orderId".into(), Value::String(job.order_id.clone()));
        match phase {
            CallbackPhase::Pending => {
                out.insert("status".into(), Value::String("pending".into()));
            }
            CallbackPhase::Verifying => {
                out.insert("status".into(), Value::String("verifying".into()));
            }
            CallbackPhase::Paid { order, balances } => {
                out.insert("status".into(), Value::String("paid".into()));
                if let Some(o) = order {
                    out.insert("order".into(), o);
                }
                if let Some(b) = balances {
                    out.insert("balances".into(), b);
                }
            }
            CallbackPhase::Failed(err) => {
                out.insert("status".into(), Value::String("failed".into()));
                out.insert("error".into(), err.to_error_value());
            }
            CallbackPhase::Cancelled => {
                out.insert("status".into(), Value::String("cancelled".into()));
            }
            CallbackPhase::Expired => {
                out.insert("status".into(), Value::String("expired".into()));
            }
        }
        Ok(Value::Object(out))
    })())
}

// ============================================================================
// Phase 5 第 2 批：热更新二进制归档流式下载（doc-v1.130.0）
// - 复用 ureq = "=3.5.2"，绝不附带本地会话令牌，禁用自动重定向；
// - 流式写入 packs-staging/hotfix-<token>.zip.part 并增量计算 SHA-256、强制 PACK_BYTES 上限；
// - 校验通过后经 fsguard::rename_child_new 原子发布至 packs/hotfix-<token>.zip 并登记为不透明包句柄；
// - 校验不符或取消立即删除 .part，绝不在 packs/ 残留坏包。
// ============================================================================

#[derive(Clone, Debug)]
enum DownloadPhase {
    Running,
    Verifying,
    Ready {
        path: PathBuf,
        name: String,
        sha256: String,
        size: u64,
        modified_at: Option<u64>,
    },
    Completed {
        result: Value,
    },
    Cancelled,
    Error(VaultError),
}

struct DownloadProgressState {
    phase: DownloadPhase,
    received_bytes: u64,
    total_bytes: Option<u64>,
}

struct DownloadJob {
    url: String,
    cancel: AtomicBool,
    progress: Mutex<DownloadProgressState>,
}

impl DownloadJob {
    fn is_active(&self) -> bool {
        let g = self.progress.lock().unwrap();
        matches!(g.phase, DownloadPhase::Running | DownloadPhase::Verifying)
    }
}

#[derive(Default)]
pub struct HotfixDownloads {
    jobs: HashMap<String, Arc<DownloadJob>>,
    order: VecDeque<String>,
}

impl HotfixDownloads {
    fn sweep(&mut self) {
        let mut idx = 0usize;
        while self.jobs.len() >= MAX_TRACKED_DOWNLOADS && idx < self.order.len() {
            let id = self.order[idx].clone();
            if self.jobs.get(&id).is_some_and(|j| j.is_active()) {
                idx += 1;
                continue;
            }
            self.order.remove(idx);
            self.jobs.remove(&id);
        }
    }

    fn active_count(&self) -> usize {
        self.jobs.values().filter(|j| j.is_active()).count()
    }
}

struct StaleHotfixGroup {
    held: fs::File,
    dir: PathBuf,
    names: Vec<std::ffi::OsString>,
}

/// 启动时同步采集到的上轮遗留热更新文件快照，交由后台线程逐项清理。
#[derive(Default)]
pub struct StaleHotfixFiles {
    groups: Vec<StaleHotfixGroup>,
}

impl StaleHotfixFiles {
    pub fn is_empty(&self) -> bool {
        self.groups.is_empty()
    }
}

fn collect_stale_hotfix(raw_dir: &Path, suffix: &str) -> Option<StaleHotfixGroup> {
    let meta = fs::symlink_metadata(raw_dir).ok()?;
    if fsguard::is_link(&meta) || !meta.is_dir() {
        return None;
    }
    let dir = fs::canonicalize(raw_dir).ok()?;
    let held = fsguard::open_dir_exact(&dir).ok()?;
    let entries = fs::read_dir(&dir).ok()?;
    let mut names = Vec::new();
    for item in entries.flatten() {
        let file_name = item.file_name();
        let Ok(Some(child)) = fsguard::open_child(&dir, &file_name) else {
            continue;
        };
        if fsguard::is_link(&child.meta) || !child.meta.is_file() {
            continue;
        }
        let Some(name_str) = child.path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name_str.to_ascii_lowercase();
        if lower.starts_with("hotfix-") && lower.ends_with(suffix) {
            names.push(file_name);
        }
    }
    if names.is_empty() {
        None
    } else {
        Some(StaleHotfixGroup { held, dir, names })
    }
}

/// 启动时同步采集上轮遗留的 `packs/hotfix-*.zip` 与 `packs-staging/hotfix-*.zip.part`，不跟随符号链接。
pub fn stale_hotfix_files(packs_dir: &Path) -> StaleHotfixFiles {
    let mut groups = Vec::new();
    if let Some(group) = collect_stale_hotfix(packs_dir, ".zip") {
        groups.push(group);
    }
    if let Some(parent) = packs_dir.parent() {
        if let Some(group) = collect_stale_hotfix(&parent.join("packs-staging"), ".zip.part") {
            groups.push(group);
        }
    }
    StaleHotfixFiles { groups }
}

/// 异步删除启动快照里的遗留热更新缓存文件；快照之后新建的下载或成品不受影响。
pub fn remove_stale_hotfix_files(list: StaleHotfixFiles) {
    for group in list.groups {
        for name in group.names {
            let Ok(Some(child)) = fsguard::open_child(&group.dir, &name) else {
                continue;
            };
            if fsguard::is_link(&child.meta) || !child.meta.is_file() {
                continue;
            }
            let _ = fsguard::remove_child(&group.held, &group.dir, &name);
        }
    }
}

/// 启动时清除上次会话遗留的 `packs/hotfix-*.zip` 与 `packs-staging/hotfix-*.zip.part`，不跟随符号链接。
#[cfg_attr(not(test), allow(dead_code))]
pub fn cleanup_stale_hotfix_files(packs_dir: &Path) {
    remove_stale_hotfix_files(stale_hotfix_files(packs_dir));
}

fn is_valid_sha256_tag(raw: &str) -> bool {
    raw.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn ensure_dir_no_link(path: &Path) -> Result<PathBuf, VaultError> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => match fs::create_dir(path) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0)),
        },
        Err(e) => return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0)),
        Ok(_) => {}
    }
    let meta = fs::symlink_metadata(path)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    if !meta.is_dir() || fsguard::is_link(&meta) {
        return Err(VaultError::new(
            "ONLINE_VAULT_LOCKED",
            "包目录或暂存目录不存在或为符号链接",
            0,
        ));
    }
    fs::canonicalize(path).map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))
}

fn ensure_hotfix_dirs(state: &HostState) -> Result<(PathBuf, PathBuf), VaultError> {
    let packs_dir = state.packs_dir.as_ref().ok_or_else(|| {
        VaultError::new(
            "ONLINE_VAULT_UNSUPPORTED",
            "无法定位应用包目录，无法落地热更新归档",
            0,
        )
    })?;
    let parent = packs_dir.parent().ok_or_else(|| {
        VaultError::new("ONLINE_VAULT_LOCKED", "应用包目录缺少父目录", 0)
    })?;
    fs::create_dir_all(parent)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    let destination_root = ensure_dir_no_link(packs_dir)?;
    let staging_root = ensure_dir_no_link(&parent.join("packs-staging"))?;
    Ok((staging_root, destination_root))
}

fn run_download_job(
    job: &Arc<DownloadJob>,
    url: &str,
    headers: &[(String, String)],
    expected_sha256: &str,
    expected_size: Option<u64>,
    max_bytes: u64,
    timeout: Duration,
    staging_root: &Path,
    destination_root: &Path,
    blocked_loopback_ports: &[u16],
) -> Result<DownloadPhase, VaultError> {
    if job.cancel.load(Ordering::SeqCst) {
        return Ok(DownloadPhase::Cancelled);
    }

    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15).min(timeout)))
        .timeout_global(Some(timeout))
        .max_redirects(0)
        .http_status_as_error(false)
        .build();
    let agent = build_http_agent(config, url, blocked_loopback_ports)?;

    let mut req = agent
        .get(url)
        .header("Accept", "application/zip, application/octet-stream")
        .header("X-Api-Version", &PROTOCOL_VERSION.to_string());
    for (k, v) in headers {
        req = req.header(k.as_str(), v.as_str());
    }

    let response = req.call().map_err(|e| {
        if job.cancel.load(Ordering::SeqCst) {
            return VaultError::new("HOTFIX_CANCELLED", "热更新下载已取消", 0);
        }
        match e {
            ureq::Error::Timeout(_) => VaultError::new("ONLINE_TIMEOUT", "热更新下载超时", 504),
            ureq::Error::Tls(_) => {
                VaultError::new("ONLINE_ENDPOINT_INVALID", "TLS 握手或证书校验失败", 0)
            }
            ureq::Error::Io(io_err) if io_err.kind() == ErrorKind::PermissionDenied => {
                VaultError::new(
                    "ONLINE_ENDPOINT_INVALID",
                    "目标地址解析到被安全策略禁止的内网或本机回环地址",
                    0,
                )
            }
            _ => VaultError::new("ONLINE_OFFLINE", "下载连接失败或网络不可达", 0),
        }
    })?;

    if job.cancel.load(Ordering::SeqCst) {
        return Ok(DownloadPhase::Cancelled);
    }

    let status = response.status().as_u16();
    let mut resp_headers = HashMap::new();
    for (k, v) in response.headers() {
        if let Ok(val) = v.to_str() {
            resp_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }

    if (300..400).contains(&status) {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            "安全策略禁止热更新下载地址自动重定向",
            status,
        ));
    }

    if let Some(ver) = resp_headers.get("x-api-version") {
        let major = ver.trim().split('.').next().unwrap_or("");
        if major.parse::<u32>().ok() != Some(PROTOCOL_VERSION) {
            return Err(VaultError::new(
                "PROTOCOL_VERSION_UNSUPPORTED",
                format!("服务端协议版本 X-Api-Version={ver} 不兼容 v{PROTOCOL_VERSION}"),
                426,
            ));
        }
    }

    if !(200..300).contains(&status) {
        let err_bytes = response
            .into_body()
            .with_config()
            .limit(64 * 1024)
            .read_to_vec()
            .unwrap_or_default();
        let body = serde_json::from_slice::<Value>(&err_bytes).unwrap_or(Value::Null);
        let reply = HttpReply {
            status,
            headers: resp_headers,
            body,
        };
        check_reply_ok(&reply)?;
        return Err(VaultError::new(
            &status_to_code(status, None),
            "热更新下载响应异常",
            status,
        ));
    }

    let content_length = resp_headers
        .get("content-length")
        .and_then(|s| s.trim().parse::<u64>().ok());
    if let Some(cl) = content_length {
        if cl > max_bytes {
            return Err(VaultError::new(
                "HOTFIX_MANIFEST_INVALID",
                "热更新归档体积超出单包上限",
                0,
            ));
        }
        if let Some(exp) = expected_size {
            if cl != exp {
                return Err(VaultError::new(
                    "HOTFIX_HASH_MISMATCH",
                    "下载归档响应体积与清单声明不一致",
                    0,
                ));
            }
        }
    }
    {
        let mut g = job.progress.lock().unwrap();
        g.total_bytes = content_length.or(expected_size);
    }

    let staging_dir = fsguard::open_dir_exact(staging_root)
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e, 0))?;
    let part_name = format!("hotfix-{}.zip.part", crate::random_token());
    let mut file = fsguard::create_file_in(&staging_dir, staging_root, &[part_name.as_str()])
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e, 0))?;
    let cleanup_part = |f: Option<fs::File>| {
        drop(f);
        let _ = fsguard::remove_child(&staging_dir, staging_root, OsStr::new(&part_name));
    };

    let mut reader = response.into_body().into_reader();
    let mut buf = vec![0u8; DOWNLOAD_CHUNK_BYTES];
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;

    loop {
        if job.cancel.load(Ordering::SeqCst) {
            cleanup_part(Some(file));
            return Ok(DownloadPhase::Cancelled);
        }
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                cleanup_part(Some(file));
                if job.cancel.load(Ordering::SeqCst) {
                    return Ok(DownloadPhase::Cancelled);
                }
                if e.kind() == ErrorKind::TimedOut {
                    return Err(VaultError::new("ONLINE_TIMEOUT", "热更新流式读取超时", 504));
                }
                return Err(VaultError::new(
                    "ONLINE_OFFLINE",
                    format!("热更新下载中断：{e}"),
                    0,
                ));
            }
        };
        received = received.saturating_add(n as u64);
        if received > max_bytes {
            cleanup_part(Some(file));
            return Err(VaultError::new(
                "HOTFIX_MANIFEST_INVALID",
                "热更新下载字节超出单包上限",
                0,
            ));
        }
        if let Err(e) = file.write_all(&buf[..n]) {
            cleanup_part(Some(file));
            return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0));
        }
        hasher.update(&buf[..n]);
        {
            let mut g = job.progress.lock().unwrap();
            g.received_bytes = received;
        }
    }

    {
        let mut g = job.progress.lock().unwrap();
        g.phase = DownloadPhase::Verifying;
        g.received_bytes = received;
        g.total_bytes = Some(received);
    }

    if job.cancel.load(Ordering::SeqCst) {
        cleanup_part(Some(file));
        return Ok(DownloadPhase::Cancelled);
    }

    if let Err(e) = file.sync_all() {
        cleanup_part(Some(file));
        return Err(VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0));
    }
    drop(file);

    if let Some(exp) = expected_size {
        if received != exp {
            cleanup_part(None);
            return Err(VaultError::new(
                "HOTFIX_HASH_MISMATCH",
                format!("下载归档实际大小（{received}）与声明（{exp}）不符"),
                0,
            ));
        }
    }

    let actual_sha256 = format!(
        "sha256:{}",
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    if actual_sha256 != expected_sha256 {
        cleanup_part(None);
        return Err(VaultError::new(
            "HOTFIX_HASH_MISMATCH",
            "下载归档 SHA-256 校验未通过，已自动清理暂存文件",
            0,
        ));
    }

    let dest_dir = fsguard::open_dir_exact(destination_root)
        .map_err(|e| {
            cleanup_part(None);
            VaultError::new("ONLINE_VAULT_LOCKED", e, 0)
        })?;
    let final_name = format!("hotfix-{}.zip", crate::random_token());
    if let Err(e) = fsguard::rename_child_new(
        &staging_dir,
        staging_root,
        OsStr::new(&part_name),
        &dest_dir,
        destination_root,
        OsStr::new(&final_name),
    ) {
        cleanup_part(None);
        return Err(VaultError::new("ONLINE_VAULT_LOCKED", e, 0));
    }

    let published = match fsguard::open_child(destination_root, OsStr::new(&final_name)) {
        Ok(Some(c)) if !fsguard::is_link(&c.meta) && c.meta.is_file() => c,
        _ => {
            let _ = fsguard::remove_child(&dest_dir, destination_root, OsStr::new(&final_name));
            return Err(VaultError::new(
                "ONLINE_VAULT_LOCKED",
                "热更新归档发布核验未通过",
                0,
            ));
        }
    };
    let modified_at = published
        .meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);

    Ok(DownloadPhase::Ready {
        path: published.path,
        name: final_name,
        sha256: actual_sha256,
        size: received,
        modified_at,
    })
}

/// 启动后台流式下载任务（`host.online.download.start`，仅 TrustFrame 源可达）。
pub fn download_start(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, _origin) = validate_url(required_str(map, "url")?)?;
        let expected_sha256 = required_str(map, "expectedSha256")?.to_ascii_lowercase();
        if !is_valid_sha256_tag(&expected_sha256) {
            return Err(VaultError::new(
                "HOTFIX_MANIFEST_INVALID",
                "缺少合法的 expectedSha256 校验值",
                400,
            ));
        }
        let max_bytes = map
            .get("maxBytes")
            .and_then(Value::as_u64)
            .unwrap_or(limits::PACK_BYTES)
            .clamp(1, limits::PACK_BYTES);
        let expected_size = match map.get("expectedSize") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let n = v.as_u64().ok_or_else(|| {
                    VaultError::new("HOTFIX_MANIFEST_INVALID", "expectedSize 须为正整数", 400)
                })?;
                if n == 0 || n > max_bytes {
                    return Err(VaultError::new(
                        "HOTFIX_MANIFEST_INVALID",
                        "expectedSize 超出单包上限",
                        400,
                    ));
                }
                Some(n)
            }
        };
        let timeout_ms = map
            .get("timeoutMs")
            .and_then(Value::as_u64)
            .unwrap_or(DEFAULT_DOWNLOAD_TIMEOUT_MS)
            .clamp(5_000, MAX_DOWNLOAD_TIMEOUT_MS);
        let timeout = Duration::from_millis(timeout_ms);
        let headers = sanitize_headers(map);
        let (staging_root, destination_root) = ensure_hotfix_dirs(state)?;

        let id = crate::random_token();
        let job = Arc::new(DownloadJob {
            url: url.clone(),
            cancel: AtomicBool::new(false),
            progress: Mutex::new(DownloadProgressState {
                phase: DownloadPhase::Running,
                received_bytes: 0,
                total_bytes: expected_size,
            }),
        });
        {
            let mut table = state.hotfix_downloads.lock().unwrap();
            table.sweep();
            if table.active_count() >= MAX_CONCURRENT_DOWNLOADS {
                return Err(VaultError::new(
                    "RATE_LIMITED",
                    "并发热更新下载任务已达上限，请稍后重试",
                    429,
                ));
            }
            table.order.push_back(id.clone());
            table.jobs.insert(id.clone(), job.clone());
        }

        let blocked_ports = active_callback_ports(state);
        std::thread::spawn(move || {
            let outcome = run_download_job(
                &job,
                &url,
                &headers,
                &expected_sha256,
                expected_size,
                max_bytes,
                timeout,
                &staging_root,
                &destination_root,
                &blocked_ports,
            );
            let mut g = job.progress.lock().unwrap();
            match outcome {
                Ok(phase) => g.phase = phase,
                Err(err) => {
                    if job.cancel.load(Ordering::SeqCst) || err.code == "HOTFIX_CANCELLED" {
                        g.phase = DownloadPhase::Cancelled;
                    } else {
                        g.phase = DownloadPhase::Error(err);
                    }
                }
            }
        });

        Ok(json!({ "downloadId": id }))
    })())
}

/// 轮询热更新下载进度并在首次完成后向 packs::register 登记不透明 ZIP 句柄。
pub fn download_poll(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let id = required_str(map, "downloadId")?;
        let job = state
            .hotfix_downloads
            .lock()
            .unwrap()
            .jobs
            .get(id)
            .cloned()
            .ok_or_else(|| VaultError::new("ONLINE_NOT_FOUND", "未找到对应的下载任务", 404))?;

        let (phase, received_bytes, total_bytes) = {
            let g = job.progress.lock().unwrap();
            (g.phase.clone(), g.received_bytes, g.total_bytes)
        };

        let mut out = Map::new();
        out.insert("receivedBytes".into(), Value::Number(received_bytes.into()));
        if let Some(total) = total_bytes {
            out.insert("totalBytes".into(), Value::Number(total.into()));
        }

        match phase {
            DownloadPhase::Running => {
                out.insert("status".into(), Value::String("running".into()));
            }
            DownloadPhase::Verifying => {
                out.insert("status".into(), Value::String("verifying".into()));
            }
            DownloadPhase::Ready {
                path,
                name,
                sha256,
                size,
                modified_at,
            } => {
                let reg = packs::register(state, path, packs::Form::Zip)
                    .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e, 0))?;
                let handle = reg["handle"]
                    .as_str()
                    .ok_or_else(|| VaultError::new("ONLINE_VAULT_LOCKED", "登记热更新包句柄失败", 0))?
                    .to_string();
                let mut res = Map::new();
                res.insert("kind".into(), Value::String("host-pack".into()));
                res.insert("handle".into(), Value::String(handle));
                res.insert("name".into(), Value::String(name));
                res.insert("form".into(), Value::String("zip".into()));
                res.insert("sha256".into(), Value::String(sha256));
                res.insert("size".into(), Value::Number(size.into()));
                res.insert("url".into(), Value::String(job.url.clone()));
                if let Some(ms) = modified_at {
                    res.insert("modifiedAt".into(), Value::Number(ms.into()));
                }
                let result = Value::Object(res);
                {
                    let mut g = job.progress.lock().unwrap();
                    g.phase = DownloadPhase::Completed {
                        result: result.clone(),
                    };
                }
                out.insert("status".into(), Value::String("complete".into()));
                out.insert("result".into(), result);
            }
            DownloadPhase::Completed { result } => {
                out.insert("status".into(), Value::String("complete".into()));
                out.insert("result".into(), result);
            }
            DownloadPhase::Cancelled => {
                out.insert("status".into(), Value::String("cancelled".into()));
            }
            DownloadPhase::Error(err) => {
                out.insert("status".into(), Value::String("error".into()));
                out.insert("error".into(), err.to_error_value());
            }
        }

        Ok(Value::Object(out))
    })())
}

/// 取消指定下载任务（立即置取消标记，工作线程将在下一块中断并清理 .part）。
pub fn download_cancel(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let id = required_str(map, "downloadId")?;
        if let Some(job) = state.hotfix_downloads.lock().unwrap().jobs.get(id).cloned() {
            job.cancel.store(true, Ordering::SeqCst);
            Ok(json!({ "cancelled": true }))
        } else {
            Ok(json!({ "cancelled": false }))
        }
    })())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    struct CapturedRequest {
        request_line: String,
        headers: HashMap<String, String>,
        body: String,
    }

    fn spawn_mock_server(
        handler: impl Fn(CapturedRequest) -> (u16, Vec<(String, String)>, String) + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<CapturedRequest>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = seen.clone();
        let handler = Arc::new(handler);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
                    continue;
                }
                let mut headers = HashMap::new();
                let mut content_len = 0usize;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() {
                        break;
                    }
                    let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = trimmed.split_once(':') {
                        let key = k.trim().to_ascii_lowercase();
                        let val = v.trim().to_string();
                        if key == "content-length" {
                            content_len = val.parse().unwrap_or(0);
                        }
                        headers.insert(key, val);
                    }
                }
                let mut body_bytes = vec![0u8; content_len];
                if content_len > 0 {
                    let _ = reader.read_exact(&mut body_bytes);
                }
                let body = String::from_utf8_lossy(&body_bytes).to_string();
                let captured = CapturedRequest {
                    request_line: request_line.trim().to_string(),
                    headers,
                    body,
                };
                seen_clone.lock().unwrap().push(CapturedRequest {
                    request_line: captured.request_line.clone(),
                    headers: captured.headers.clone(),
                    body: captured.body.clone(),
                });
                let (status, resp_headers, resp_body) = handler(captured);
                let mut raw = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                    resp_body.len()
                );
                for (k, v) in resp_headers {
                    raw.push_str(&format!("{k}: {v}\r\n"));
                }
                raw.push_str("\r\n");
                raw.push_str(&resp_body);
                let mut writer = stream;
                let _ = writer.write_all(raw.as_bytes());
                let _ = writer.flush();
            }
        });
        (format!("http://127.0.0.1:{}", addr.port()), seen)
    }

    fn temp_vault_state() -> (HostState, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("adv-online-vault-{}", crate::random_token()));
        let mut state = crate::tests::state();
        state.online_vault_file = Some(dir.join("online-vault.json"));
        (state, dir)
    }

    #[test]
    fn login_refresh_transfer_realname_logout_never_leak_secrets_and_pin_origin() {
        let (base, seen) = spawn_mock_server(|req| {
            let line = req.request_line.as_str();
            if line.starts_with("POST /v1/account/login ") {
                assert_eq!(req.headers.get("x-api-version").map(String::as_str), Some("1"));
                assert!(!req.headers.contains_key("authorization"));
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "token": "secret-access-token-1",
                        "refreshToken": "secret-refresh-token-1",
                        "expiresAt": 1890000000,
                        "account": {
                            "id": "uid-1001",
                            "displayName": "织叙旅人",
                            "realname": { "status": "unverified" }
                        }
                    })
                    .to_string(),
                )
            } else if line.starts_with("GET /v1/account/session ") {
                assert_eq!(
                    req.headers.get("authorization").map(String::as_str),
                    Some("Bearer secret-access-token-1")
                );
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "account": {
                            "id": "uid-1001",
                            "displayName": "织叙旅人·已同步",
                            "realname": { "status": "unverified" }
                        },
                        "expiresAt": 1890000100
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/account/refresh ") {
                assert_eq!(
                    req.headers.get("idempotency-key").map(String::as_str),
                    Some("idem-refresh-1")
                );
                assert!(req.body.contains("secret-refresh-token-1"));
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "token": "secret-access-token-2",
                        "refreshToken": "secret-refresh-token-2",
                        "expiresAt": 1890009999
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/account/transfer/issue ") {
                assert_eq!(
                    req.headers.get("authorization").map(String::as_str),
                    Some("Bearer secret-access-token-2")
                );
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "transferCode": "TRF-8821-XYZ",
                        "expiresAt": 1890012345
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/account/realname ") {
                assert_eq!(
                    req.headers.get("authorization").map(String::as_str),
                    Some("Bearer secret-access-token-2")
                );
                assert!(req.body.contains("ID-999999"));
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "status": "verified",
                        "ageBracket": "adult",
                        "verifiedAt": 1890005555,
                        "idNumber": "ID-999999"
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/account/logout ") {
                assert_eq!(
                    req.headers.get("authorization").map(String::as_str),
                    Some("Bearer secret-access-token-2")
                );
                (200, vec![("X-Api-Version".into(), "1".into())], "{}".into())
            } else {
                (404, vec![], json!({"error": {"code": "ONLINE_NOT_FOUND"}}).to_string())
            }
        });

        let (state, dir) = temp_vault_state();

        // 1. 登录：返回脱敏摘要，绝不含令牌与密码
        let login_res = login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "traveler",
                "password": "super-secret-password",
                "deviceId": "dev-1",
                "headers": {
                    "X-Client-Trace": "t1",
                    "Authorization": "Bearer forged-should-drop"
                }
            })),
        )
        .unwrap();
        let serialized_login = login_res.to_string();
        assert_eq!(login_res["ok"], Value::Bool(true));
        assert_eq!(login_res["data"]["authenticated"], Value::Bool(true));
        assert_eq!(login_res["data"]["accountId"], "uid-1001");
        assert_eq!(login_res["data"]["vaultIsolation"], "host-native");
        assert!(!serialized_login.contains("secret-access-token-1"));
        assert!(!serialized_login.contains("secret-refresh-token-1"));
        assert!(!serialized_login.contains("super-secret-password"));

        // 2. 跨源请求不得携带已绑定会话的令牌
        let cross = session(
            &state,
            &InvokeBody::Json(json!({
                "url": "https://other.example.invalid/v1/account/session"
            })),
        )
        .unwrap();
        assert_eq!(cross["ok"], Value::Bool(false));
        assert_eq!(cross["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        // 3. 同步会话与刷新令牌
        let sess_res = session(
            &state,
            &InvokeBody::Json(json!({ "url": format!("{base}/v1/account/session") })),
        )
        .unwrap();
        assert_eq!(sess_res["data"]["displayName"], "织叙旅人·已同步");
        assert!(!sess_res.to_string().contains("secret-access-token-1"));

        let ref_res = refresh(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/refresh"),
                "idempotencyKey": "idem-refresh-1"
            })),
        )
        .unwrap();
        assert_eq!(ref_res["ok"], Value::Bool(true));
        assert_eq!(ref_res["data"]["expiresAt"], 1890009999);
        assert!(!ref_res.to_string().contains("secret-access-token-2"));
        assert!(!ref_res.to_string().contains("secret-refresh-token-2"));

        // 4. 签发引继码
        let trf_res = issue_transfer(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/transfer/issue"),
                "transferPassword": "trf-secret-password"
            })),
        )
        .unwrap();
        assert_eq!(trf_res["ok"], Value::Bool(true));
        assert_eq!(trf_res["data"]["transferCode"], "TRF-8821-XYZ");
        assert!(!trf_res.to_string().contains("trf-secret-password"));

        // 5. 提交实名：证件号绝不落盘也不回传
        let rn_res = realname_submit(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/realname"),
                "legalName": "示例姓名",
                "idNumber": "ID-999999",
                "idType": "national_id"
            })),
        )
        .unwrap();
        assert_eq!(rn_res["ok"], Value::Bool(true));
        assert_eq!(rn_res["data"]["status"], "verified");
        assert_eq!(rn_res["data"]["ageBracket"], "adult");
        assert!(!rn_res.to_string().contains("ID-999999"));
        let disk_vault = fs::read_to_string(dir.join("online-vault.json")).unwrap();
        assert!(!disk_vault.contains("ID-999999"));
        assert!(!disk_vault.contains("trf-secret-password"));

        // 6. 登出并清空本地保险库
        let out_res = logout(
            &state,
            &InvokeBody::Json(json!({ "url": format!("{base}/v1/account/logout") })),
        )
        .unwrap();
        assert_eq!(out_res["ok"], Value::Bool(true));
        assert_eq!(out_res["data"]["authenticated"], Value::Bool(false));
        assert!(!dir.join("online-vault.json").exists());

        let captured = seen.lock().unwrap();
        assert_eq!(captured.len(), 6);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_non_loopback_cleartext_http_redirects_and_version_mismatch() {
        let (state, dir) = temp_vault_state();
        let plain = login(
            &state,
            &InvokeBody::Json(json!({
                "url": "http://api.example.invalid/v1/account/login",
                "username": "u",
                "password": "p",
                "deviceId": "d"
            })),
        )
        .unwrap();
        assert_eq!(plain["ok"], Value::Bool(false));
        assert_eq!(plain["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        let (base, _) = spawn_mock_server(|req| {
            if req.request_line.starts_with("GET /v1/redirect ") {
                (
                    302,
                    vec![("Location".into(), "https://evil.example.invalid/steal".into())],
                    String::new(),
                )
            } else {
                (
                    200,
                    vec![("X-Api-Version".into(), "2".into())],
                    json!({"routes": []}).to_string(),
                )
            }
        });

        let redir = public_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "GET",
                "url": format!("{base}/v1/redirect")
            })),
        )
        .unwrap();
        assert_eq!(redir["ok"], Value::Bool(false));
        assert_eq!(redir["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        let ver = public_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "GET",
                "url": format!("{base}/v1/routes")
            })),
        )
        .unwrap();
        assert_eq!(ver["ok"], Value::Bool(false));
        assert_eq!(ver["error"]["code"], "PROTOCOL_VERSION_UNSUPPORTED");
        let _ = fs::remove_dir_all(&dir);
    }

    fn spawn_binary_mock_server(
        handler: impl Fn(CapturedRequest) -> (u16, Vec<(String, String)>, Vec<u8>, Option<Duration>)
            + Send
            + Sync
            + 'static,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let handler = handler.clone();
                thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut request_line = String::new();
                    if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
                        return;
                    }
                    let mut headers = HashMap::new();
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_err() {
                            break;
                        }
                        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
                        if trimmed.is_empty() {
                            break;
                        }
                        if let Some((k, v)) = trimmed.split_once(':') {
                            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                        }
                    }
                    let captured = CapturedRequest {
                        request_line: request_line.trim().to_string(),
                        headers,
                        body: String::new(),
                    };
                    let (status, resp_headers, payload, slow_delay) = handler(captured);
                    let mut head = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/zip\r\nContent-Length: {}\r\nConnection: close\r\n",
                        payload.len()
                    );
                    for (k, v) in resp_headers {
                        head.push_str(&format!("{k}: {v}\r\n"));
                    }
                    head.push_str("\r\n");
                    let mut writer = stream;
                    if writer.write_all(head.as_bytes()).is_err() {
                        return;
                    }
                    if let Some(delay) = slow_delay {
                        for chunk in payload.chunks(16 * 1024) {
                            if writer.write_all(chunk).is_err() {
                                return;
                            }
                            let _ = writer.flush();
                            thread::sleep(delay);
                        }
                    } else {
                        let _ = writer.write_all(&payload);
                        let _ = writer.flush();
                    }
                });
            }
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    #[test]
    fn hotfix_download_streams_verifies_sha256_registers_pack_and_cleans_on_mismatch_or_cancel() {
        let good_bytes = b"PK\x03\x04weftale-hotfix-sample-bytes".to_vec();
        let good_hash = crate::sha256_tagged(&good_bytes);
        let slow_bytes = vec![0x5Au8; 256 * 1024];
        let slow_hash = crate::sha256_tagged(&slow_bytes);
        let good_clone = good_bytes.clone();
        let slow_clone = slow_bytes.clone();

        let base = spawn_binary_mock_server(move |req| {
            // 热更新下载绝不附带会话令牌
            assert!(!req.headers.contains_key("authorization"));
            assert_eq!(req.headers.get("x-api-version").map(String::as_str), Some("1"));
            if req.request_line.starts_with("GET /packs/good.zip ") {
                (200, vec![("X-Api-Version".into(), "1".into())], good_clone.clone(), None)
            } else if req.request_line.starts_with("GET /packs/slow.zip ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    slow_clone.clone(),
                    Some(Duration::from_millis(25)),
                )
            } else {
                (404, vec![], b"{}".to_vec(), None)
            }
        });

        let (mut state, dir) = temp_vault_state();
        state.packs_dir = Some(dir.join("packs"));

        // 1. 正常下载：验哈希、原子发布至 packs/、登记为不透明 ZIP 句柄，且 packs-staging 无残留
        let started = download_start(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/packs/good.zip"),
                "expectedSha256": good_hash,
                "expectedSize": good_bytes.len(),
                "headers": { "Authorization": "Bearer forged-should-strip" }
            })),
        )
        .unwrap();
        assert_eq!(started["ok"], Value::Bool(true));
        let dl_id = started["data"]["downloadId"].as_str().unwrap().to_string();
        let mut final_poll = Value::Null;
        for _ in 0..200 {
            let p = download_poll(&state, &InvokeBody::Json(json!({ "downloadId": dl_id }))).unwrap();
            assert_eq!(p["ok"], Value::Bool(true));
            if p["data"]["status"] == "complete" {
                final_poll = p;
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(final_poll["data"]["status"], "complete");
        assert_eq!(final_poll["data"]["result"]["kind"], "host-pack");
        assert_eq!(final_poll["data"]["result"]["sha256"], good_hash);
        let handle = final_poll["data"]["result"]["handle"].as_str().unwrap();
        // 句柄可经 packs::archive 与 packs::range 正常读取
        let arch = packs::archive(&state, &InvokeBody::Json(json!({ "handle": handle }))).unwrap();
        assert_eq!(arch["size"], json!(good_bytes.len()));
        assert_eq!(fs::read_dir(dir.join("packs-staging")).unwrap().count(), 0);
        assert_eq!(fs::read_dir(dir.join("packs")).unwrap().count(), 1);

        // 2. SHA-256 不匹配：拒绝、删除暂存 .part、绝不污染 packs/
        let wrong_hash = "sha256:0000000000000000000000000000000000000000000000000000000000000000";
        let bad = download_start(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/packs/good.zip"),
                "expectedSha256": wrong_hash
            })),
        )
        .unwrap();
        let bad_id = bad["data"]["downloadId"].as_str().unwrap().to_string();
        let mut bad_poll = Value::Null;
        for _ in 0..200 {
            let p = download_poll(&state, &InvokeBody::Json(json!({ "downloadId": bad_id }))).unwrap();
            if p["data"]["status"] == "error" {
                bad_poll = p;
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(bad_poll["data"]["status"], "error");
        assert_eq!(bad_poll["data"]["error"]["code"], "HOTFIX_HASH_MISMATCH");
        assert_eq!(fs::read_dir(dir.join("packs-staging")).unwrap().count(), 0);
        assert_eq!(fs::read_dir(dir.join("packs")).unwrap().count(), 1);

        // 3. 中途取消：立即停止并清理 .part
        let slow = download_start(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/packs/slow.zip"),
                "expectedSha256": slow_hash
            })),
        )
        .unwrap();
        let slow_id = slow["data"]["downloadId"].as_str().unwrap().to_string();
        thread::sleep(Duration::from_millis(20));
        let cancelled = download_cancel(&state, &InvokeBody::Json(json!({ "downloadId": slow_id }))).unwrap();
        assert_eq!(cancelled["data"]["cancelled"], Value::Bool(true));
        let mut cancel_poll = Value::Null;
        for _ in 0..200 {
            let p = download_poll(&state, &InvokeBody::Json(json!({ "downloadId": slow_id }))).unwrap();
            if p["data"]["status"] == "cancelled" {
                cancel_poll = p;
                break;
            }
            thread::sleep(Duration::from_millis(15));
        }
        assert_eq!(cancel_poll["data"]["status"], "cancelled");
        assert_eq!(fs::read_dir(dir.join("packs-staging")).unwrap().count(), 0);
        assert_eq!(fs::read_dir(dir.join("packs")).unwrap().count(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn authed_request_enforces_origin_path_allowlist_and_revocation() {
        let (base, seen) = spawn_mock_server(|req| {
            if req.request_line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "token": "scoped-access-tok",
                        "refreshToken": "scoped-refresh-tok",
                        "account": { "id": "u-b3", "displayName": "三批旅人" }
                    })
                    .to_string(),
                )
            } else if req.request_line.starts_with("POST /v1/liveops/mail/claim ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "claimedIds": ["m-1"],
                        "token": "should-be-stripped",
                        "password": "secret"
                    })
                    .to_string(),
                )
            } else if req.request_line.starts_with("GET /v1/social/revoked ") {
                (
                    401,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "error": { "code": "AUTH_TOKEN_REVOKED", "message": "revoked" } })
                        .to_string(),
                )
            } else {
                (200, vec![("X-Api-Version".into(), "1".into())], json!({ "items": [] }).to_string())
            }
        });

        let (state, dir) = temp_vault_state();
        let l = login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "u-b3",
                "password": "pw",
                "deviceId": "dev-b3"
            })),
        )
        .unwrap();
        assert_eq!(l["ok"], Value::Bool(true));

        // 1. 允许的路径（/v1/liveops/mail/claim）：注入 Bearer 与 Idempotency-Key，且剥离响应中的意外凭据字段
        let claim = authed_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/liveops/mail/claim"),
                "idempotencyKey": "idem-mail-1",
                "body": { "mailId": "m-1" }
            })),
        )
        .unwrap();
        assert_eq!(claim["ok"], Value::Bool(true));
        assert_eq!(claim["data"]["status"], 200);
        assert_eq!(claim["data"]["body"]["claimedIds"], json!(["m-1"]));
        assert!(claim["data"]["body"].get("token").is_none());
        assert!(claim["data"]["body"].get("password").is_none());

        // 2. 非白名单路径（/v1/account/session）与路径穿越被立即拒绝，且不发出网络请求
        for bad_path in [
            "/v1/account/session",
            "/v1/liveops/../account/session",
            "/v1/social/%2e%2e/account/login",
            "/v1/payment/order",
        ] {
            let denied = authed_request(
                &state,
                &InvokeBody::Json(json!({
                    "method": "GET",
                    "url": format!("{base}{bad_path}")
                })),
            )
            .unwrap();
            assert_eq!(denied["ok"], Value::Bool(false), "{bad_path}");
            assert_eq!(denied["error"]["code"], "ONLINE_ENDPOINT_INVALID", "{bad_path}");
        }

        // 3. 跨源地址被拒绝，绝不向不同源发送 Bearer 令牌
        let cross = authed_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "GET",
                "url": "https://other.example.invalid/v1/social/friends"
            })),
        )
        .unwrap();
        assert_eq!(cross["ok"], Value::Bool(false));
        assert_eq!(cross["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        // 4. 401 AUTH_TOKEN_REVOKED 自动清空本地保险库
        let rev = authed_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "GET",
                "url": format!("{base}/v1/social/revoked")
            })),
        )
        .unwrap();
        assert_eq!(rev["ok"], Value::Bool(true));
        assert_eq!(rev["data"]["status"], 401);
        assert!(!dir.join("online-vault.json").exists());

        let captured = seen.lock().unwrap();
        // login + /v1/liveops/mail/claim + /v1/social/revoked = 3 次 HTTP
        assert_eq!(captured.len(), 3);
        assert_eq!(
            captured[1].headers.get("authorization").map(String::as_str),
            Some("Bearer scoped-access-tok")
        );
        assert_eq!(
            captured[1].headers.get("idempotency-key").map(String::as_str),
            Some("idem-mail-1")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn authed_request_allows_gacha_and_rejects_payment_prefix() {
        let (base, seen) = spawn_mock_server(|req| {
            if req.request_line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": "tok-gacha-scope", "account": { "id": "u-g1" } }).to_string(),
                )
            } else if req.request_line.starts_with("POST /v1/gacha/draw ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "draws": [{ "itemId": "card-1", "rarity": "SSR", "label": "星夜少女" }], "pity": { "count": 1, "maxPity": 90, "sparkPt": 10 }, "token": "leak" }).to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });
        let (state, dir) = temp_vault_state();
        login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "u-g1",
                "password": "pw",
                "deviceId": "dev-g1"
            })),
        )
        .unwrap();

        let gacha_res = authed_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/gacha/draw"),
                "idempotencyKey": "gacha-1",
                "body": { "poolId": "p-main", "count": 1 }
            })),
        )
        .unwrap();
        assert_eq!(gacha_res["ok"], Value::Bool(true));
        assert_eq!(gacha_res["data"]["body"]["draws"][0]["itemId"], "card-1");
        assert!(gacha_res["data"]["body"].get("token").is_none());

        let pay_denied = authed_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/payment/orders")
            })),
        )
        .unwrap();
        assert_eq!(pay_denied["ok"], Value::Bool(false));
        assert_eq!(pay_denied["error"]["code"], "ONLINE_ENDPOINT_INVALID");
        assert_eq!(seen.lock().unwrap().len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn payment_loopback_callback_verifies_hmac_and_never_leaks_secrets() {
        let (base, seen) = spawn_mock_server(|req| {
            let line = req.request_line.as_str();
            if line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": "pay-vault-bearer", "account": { "id": "u-pay" } }).to_string(),
                )
            } else if line.starts_with("POST /v1/payment/orders ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "order": {
                            "orderId": "ord-1001",
                            "productId": "prod-gem-60",
                            "status": "pending",
                            "priceMinor": 600,
                            "currency": "CNY",
                            "checkoutUrl": "https://pay.example.invalid/checkout/ord-1001",
                            "callbackSecret": "super-hmac-secret",
                            "providerToken": "provider-tok-xyz",
                            "clientSecret": "client-sec-123"
                        }
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/payment/orders/verify ") {
                let parsed: Value = serde_json::from_str(&req.body).unwrap();
                assert_eq!(parsed["orderId"], "ord-1001");
                assert_eq!(parsed["receiptRaw"], "raw-bank-receipt-999");
                assert_eq!(parsed["providerToken"], "provider-tok-xyz");
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "order": {
                            "orderId": "ord-1001",
                            "productId": "prod-gem-60",
                            "status": "paid",
                            "priceMinor": 600,
                            "currency": "CNY",
                            "serverReceiptId": "srv-pay-rcpt-1",
                            "receiptRaw": "should-never-reach-js"
                        },
                        "balances": [{ "currencyId": "gem", "amount": 60 }]
                    })
                    .to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });

        let (state, dir) = temp_vault_state();
        login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "u-pay",
                "password": "pw",
                "deviceId": "dev-pay"
            })),
        )
        .unwrap();

        // 1. 创建订单：秘钥截留在 Rust 内存，响应严格剥离一切高敏键
        let created = payment_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/payment/orders"),
                "idempotencyKey": "ord-idem-1",
                "body": { "productId": "prod-gem-60", "quantity": 1 }
            })),
        )
        .unwrap();
        assert_eq!(created["ok"], Value::Bool(true));
        let order_out = &created["data"]["body"]["order"];
        assert_eq!(order_out["orderId"], "ord-1001");
        assert!(order_out.get("callbackSecret").is_none());
        assert!(order_out.get("providerToken").is_none());
        assert!(order_out.get("clientSecret").is_none());

        // 2. 启动回调监听并发送错误签名：必须 403 且 poll 返回 failed / PAYMENT_VERIFY_FAILED
        let started_bad = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-1001",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let bad_cb_id = started_bad["data"]["callbackId"].as_str().unwrap().to_string();
        let bad_cb_url = started_bad["data"]["callbackUrl"].as_str().unwrap().to_string();
        let bad_nonce = started_bad["data"]["callbackNonce"].as_str().unwrap().to_string();
        let bad_payload = json!({
            "orderId": "ord-1001",
            "nonce": bad_nonce,
            "receiptRaw": "forged-receipt"
        })
        .to_string();
        let bad_http = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(&bad_cb_url)
            .header("X-Payment-Signature", "0000000000000000")
            .header("Content-Type", "application/json")
            .send(bad_payload.as_bytes())
            .unwrap();
        assert_eq!(bad_http.status().as_u16(), 403);
        let mut bad_poll = Value::Null;
        for _ in 0..40 {
            let p = payment_callback_poll(
                &state,
                &InvokeBody::Json(json!({ "callbackId": bad_cb_id })),
            )
            .unwrap();
            if p["data"]["status"] != "pending" {
                bad_poll = p;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(bad_poll["data"]["status"], "failed");
        assert_eq!(bad_poll["data"]["error"]["code"], "PAYMENT_VERIFY_FAILED");

        // 3. 重新下单并走正确 HMAC-SHA256 回调：Rust 直连服务端 verify 并向轮询方只返脱敏已支付订单
        let created2 = payment_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/payment/orders"),
                "idempotencyKey": "ord-idem-2",
                "body": { "productId": "prod-gem-60", "quantity": 1 }
            })),
        )
        .unwrap();
        assert_eq!(created2["ok"], Value::Bool(true));

        let started_ok = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-1001",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let ok_cb_id = started_ok["data"]["callbackId"].as_str().unwrap().to_string();
        let ok_cb_url = started_ok["data"]["callbackUrl"].as_str().unwrap().to_string();
        let ok_nonce = started_ok["data"]["callbackNonce"].as_str().unwrap().to_string();
        let ok_payload = json!({
            "orderId": "ord-1001",
            "nonce": ok_nonce,
            "receiptRaw": "raw-bank-receipt-999",
            "providerSignature": "sig-ext-999"
        })
        .to_string();
        let ok_sig = hmac_sha256_hex(
            b"super-hmac-secret",
            format!("{ok_cb_id}:ord-1001:{ok_nonce}:{ok_payload}").as_bytes(),
        );
        let ok_http = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(&ok_cb_url)
            .header("X-Payment-Signature", &ok_sig)
            .header("Content-Type", "application/json")
            .send(ok_payload.as_bytes())
            .unwrap();
        assert_eq!(ok_http.status().as_u16(), 200);

        let mut ok_poll = Value::Null;
        for _ in 0..40 {
            let p = payment_callback_poll(
                &state,
                &InvokeBody::Json(json!({ "callbackId": ok_cb_id })),
            )
            .unwrap();
            if p["data"]["status"] == "paid" {
                ok_poll = p;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(ok_poll["data"]["status"], "paid");
        assert_eq!(ok_poll["data"]["order"]["serverReceiptId"], "srv-pay-rcpt-1");
        assert!(ok_poll["data"]["order"].get("receiptRaw").is_none());
        assert_eq!(ok_poll["data"]["balances"][0]["amount"], 60);

        // 4. 取消测试：启动后立即 cancel
        let started_cancel = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-cancel",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let cancel_id = started_cancel["data"]["callbackId"].as_str().unwrap();
        let cancelled = payment_callback_poll(
            &state,
            &InvokeBody::Json(json!({ "callbackId": cancel_id, "action": "cancel" })),
        )
        .unwrap();
        assert_eq!(cancelled["data"]["status"], "cancelled");

        let captured = seen.lock().unwrap();
        assert!(captured.iter().any(|c| c.request_line.starts_with("POST /v1/payment/orders/verify ")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn strip_credential_keys_recurses_and_hotfix_cache_is_hidden_from_packs_list() {
        let dirty = json!({
            "items": [{ "accessToken": "secret-1", "name": "ok" }],
            "nested": { "refreshToken": "secret-2", "password": "pw", "keep": true }
        });
        let clean = strip_credential_keys(dirty);
        assert!(clean["items"][0].get("accessToken").is_none());
        assert_eq!(clean["items"][0]["name"], "ok");
        assert!(clean["nested"].get("refreshToken").is_none());
        assert!(clean["nested"].get("password").is_none());
        assert_eq!(clean["nested"]["keep"], true);

        let (mut state, dir) = temp_vault_state();
        let packs_dir = dir.join("packs");
        let staging_dir = dir.join("packs-staging");
        fs::create_dir_all(&packs_dir).unwrap();
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(packs_dir.join("hotfix-cached.zip"), b"PK\x03\x04cache").unwrap();
        fs::write(packs_dir.join("user-pack.zip"), b"PK\x03\x04user").unwrap();
        fs::write(staging_dir.join("hotfix-partial.zip.part"), b"part").unwrap();
        state.packs_dir = Some(packs_dir.clone());

        let listed = packs::list(&state, &InvokeBody::Json(Value::Null)).unwrap();
        let names: Vec<_> = listed.as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["user-pack.zip"]);

        cleanup_stale_hotfix_files(&packs_dir);
        assert!(!packs_dir.join("hotfix-cached.zip").exists());
        assert!(packs_dir.join("user-pack.zip").exists());
        assert!(!staging_dir.join("hotfix-partial.zip.part").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn payment_callback_invalidated_on_account_switch() {
        let (base, _seen) = spawn_mock_server(|req| {
            if req.request_line.starts_with("POST /v1/account/login ") {
                let b: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
                let user = b["username"].as_str().unwrap_or("u1");
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": format!("tok-{user}"), "account": { "id": user } }).to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });
        let (state, dir) = temp_vault_state();
        login(&state, &InvokeBody::Json(json!({ "url": format!("{base}/v1/account/login"), "username": "alice", "password": "pw", "deviceId": "d1" }))).unwrap();
        let cb = payment_callback_start(&state, &InvokeBody::Json(json!({ "orderId": "ord-1", "verifyUrl": format!("{base}/v1/payment/orders/verify"), "timeoutMs": 10_000 }))).unwrap();
        let cb_id = cb["data"]["callbackId"].as_str().unwrap();

        login(&state, &InvokeBody::Json(json!({ "url": format!("{base}/v1/account/login"), "username": "bob", "password": "pw", "deviceId": "d2" }))).unwrap();
        let poll = payment_callback_poll(&state, &InvokeBody::Json(json!({ "callbackId": cb_id }))).unwrap();
        assert_eq!(poll["ok"], Value::Bool(false));
        assert_eq!(poll["error"]["code"], "ONLINE_NOT_FOUND");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn issue_transfer_revoked_token_clears_vault_and_payment_sessions() {
        let (base, _seen) = spawn_mock_server(|req| {
            let line = req.request_line.as_str();
            if line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": "tok-revoked", "account": { "id": "u-revoke" } }).to_string(),
                )
            } else if line.starts_with("POST /v1/account/transfer/issue ") {
                (
                    401,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "error": { "code": "AUTH_TOKEN_REVOKED", "message": "revoked" } }).to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });
        let (state, dir) = temp_vault_state();
        login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "alice",
                "password": "pw",
                "deviceId": "dev-1"
            })),
        )
        .unwrap();
        let cb = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-rev-1",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let cb_id = cb["data"]["callbackId"].as_str().unwrap().to_string();

        let issued = issue_transfer(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/transfer/issue"),
                "transferPassword": "tpw"
            })),
        )
        .unwrap();
        assert_eq!(issued["ok"], Value::Bool(false));
        assert_eq!(issued["error"]["code"], "AUTH_TOKEN_REVOKED");

        let st = status(&state, &InvokeBody::Json(Value::Null)).unwrap();
        assert_eq!(st["data"]["authenticated"], Value::Bool(false));
        let poll = payment_callback_poll(&state, &InvokeBody::Json(json!({ "callbackId": cb_id }))).unwrap();
        assert_eq!(poll["ok"], Value::Bool(false));
        assert_eq!(poll["error"]["code"], "ONLINE_NOT_FOUND");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn payment_callback_enforces_concurrency_cap_and_sweep_expires_pending() {
        let (base, _seen) = spawn_mock_server(|req| {
            if req.request_line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": "tok-cap", "account": { "id": "u-cap" } }).to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });
        let (state, dir) = temp_vault_state();
        login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "alice",
                "password": "pw",
                "deviceId": "dev-cap"
            })),
        )
        .unwrap();

        let mut ids = Vec::new();
        for i in 0..MAX_CONCURRENT_PAYMENT_CALLBACKS {
            let started = payment_callback_start(
                &state,
                &InvokeBody::Json(json!({
                    "orderId": format!("ord-{i}"),
                    "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                    "timeoutMs": 10_000
                })),
            )
            .unwrap();
            assert_eq!(started["ok"], Value::Bool(true));
            ids.push(started["data"]["callbackId"].as_str().unwrap().to_string());
        }

        let blocked = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-over",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        assert_eq!(blocked["ok"], Value::Bool(false));
        assert_eq!(blocked["error"]["code"], "RATE_LIMITED");

        for id in &ids {
            let _ = payment_callback_poll(
                &state,
                &InvokeBody::Json(json!({ "callbackId": id, "action": "cancel" })),
            );
        }

        // sweep 须把已过期的空闲 Pending 回调转为 Expired 并释放容量
        let mut sessions = PaymentSessions::default();
        for i in 0..MAX_TRACKED_PAYMENTS {
            let id = format!("cb-exp-{i}");
            sessions.callback_order.push_back(id.clone());
            sessions.callbacks.insert(
                id.clone(),
                Arc::new(PaymentCallbackJob {
                    callback_id: id,
                    order_id: format!("ord-exp-{i}"),
                    account_id: "u".into(),
                    expires_at: 1_000,
                    cancel: AtomicBool::new(false),
                    phase: Mutex::new(CallbackPhase::Pending),
                }),
            );
        }
        sessions.sweep(1_000);
        assert!(sessions.callbacks.len() < MAX_TRACKED_PAYMENTS);
        assert_eq!(sessions.active_count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn loopback_http_request_bounds_line_and_header_bytes() {
        let mut long_req_line = "POST /".to_string();
        long_req_line.push_str(&"a".repeat(MAX_PAYMENT_HEADER_LINE_BYTES + 16));
        long_req_line.push_str(" HTTP/1.1\r\n\r\n");
        let mut reader = BufReader::new(long_req_line.as_bytes());
        assert_eq!(read_loopback_http_request_from(&mut reader).unwrap_err().0, 431);

        let mut total_exceeded = String::from("POST /cb HTTP/1.1\r\n");
        for i in 0..10 {
            total_exceeded.push_str(&format!("X-Pad-{i}: {}\r\n", "b".repeat(4096)));
        }
        total_exceeded.push_str("\r\n");
        let mut reader = BufReader::new(total_exceeded.as_bytes());
        assert_eq!(read_loopback_http_request_from(&mut reader).unwrap_err().0, 431);
    }

    #[test]
    fn stale_hotfix_snapshot_handles_canonical_paths_and_keeps_post_snapshot_files() {
        let dir = std::env::temp_dir().join(format!("adv-hotfix-snap-{}", crate::random_token()));
        let real = dir.join("real");
        let packs_dir = real.join("packs");
        let staging_dir = real.join("packs-staging");
        fs::create_dir_all(&packs_dir).unwrap();
        fs::create_dir_all(&staging_dir).unwrap();
        fs::write(packs_dir.join("hotfix-old.zip"), b"old-zip").unwrap();
        fs::write(packs_dir.join("user-pack.zip"), b"user").unwrap();
        fs::write(staging_dir.join("hotfix-old.zip.part"), b"old-part").unwrap();

        #[cfg(unix)]
        let query_packs = {
            let alias = dir.join("alias");
            std::os::unix::fs::symlink(&real, &alias).unwrap();
            alias.join("packs")
        };
        #[cfg(not(unix))]
        let query_packs = packs_dir.clone();

        // 启动前先采集快照；窗口启动后再落盘的新下载/热更新文件不应被删掉
        let snapshot = stale_hotfix_files(&query_packs);
        fs::write(packs_dir.join("hotfix-new.zip"), b"new-zip").unwrap();
        fs::write(staging_dir.join("hotfix-new.zip.part"), b"new-part").unwrap();
        remove_stale_hotfix_files(snapshot);

        assert!(!packs_dir.join("hotfix-old.zip").exists());
        assert!(!staging_dir.join("hotfix-old.zip.part").exists());
        assert!(packs_dir.join("user-pack.zip").exists());
        assert!(packs_dir.join("hotfix-new.zip").exists());
        assert!(staging_dir.join("hotfix-new.zip.part").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn p0_h4_h5_callback_fail_closed_retry_hmac_account_routes_ssrf_and_idempotency() {
        let verify_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let verify_calls_srv = verify_calls.clone();
        let (base, _seen) = spawn_mock_server(move |req| {
            let line = req.request_line.as_str();
            if line.starts_with("POST /v1/account/login ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({ "token": "tok-p0", "account": { "id": "u-p0" } }).to_string(),
                )
            } else if line.starts_with("POST /v1/payment/orders ") {
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "order": {
                            "orderId": "ord-p0-retry",
                            "productId": "prod-1",
                            "status": "pending",
                            "priceMinor": 100,
                            "currency": "CNY",
                            "checkoutUrl": "https://pay.example.invalid/checkout/ord-p0-retry",
                            "callbackSecret": "p0-hmac-secret"
                        }
                    })
                    .to_string(),
                )
            } else if line.starts_with("POST /v1/payment/orders/verify ") {
                verify_calls_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                (
                    200,
                    vec![("X-Api-Version".into(), "1".into())],
                    json!({
                        "order": {
                            "orderId": "ord-p0-retry",
                            "productId": "prod-1",
                            "status": "paid",
                            "priceMinor": 100,
                            "currency": "CNY"
                        },
                        "balances": [{ "currencyId": "gem", "amount": 10 }]
                    })
                    .to_string(),
                )
            } else {
                (404, vec![], "{}".into())
            }
        });

        let (state, dir) = temp_vault_state();
        login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/login"),
                "username": "u-p0",
                "password": "pw",
                "deviceId": "dev-p0"
            })),
        )
        .unwrap();

        // H-5: SSRF / release 回环限制与私有网段拒绝
        assert_eq!(validate_url_with_loopback("https://127.0.0.1/v1/routes", false).unwrap_err().code, "ONLINE_ENDPOINT_INVALID");
        assert_eq!(validate_url_with_loopback("https://localhost/v1/routes", false).unwrap_err().code, "ONLINE_ENDPOINT_INVALID");
        assert_eq!(validate_url_with_loopback("https://[::ffff:127.0.0.1]/v1/routes", false).unwrap_err().code, "ONLINE_ENDPOINT_INVALID");
        assert_eq!(validate_url("https://169.254.169.254/latest/meta-data").unwrap_err().code, "ONLINE_ENDPOINT_INVALID");
        assert_eq!(validate_url("https://10.0.0.1/v1/routes").unwrap_err().code, "ONLINE_ENDPOINT_INVALID");
        assert_eq!(validate_url("https://[::ffff:127.0.0.1]/v1/routes").unwrap_err().code, "ONLINE_ENDPOINT_INVALID");

        // H-5: 账号路由严格精确路径匹配与非法幂等键拒绝
        let bad_sess = session(&state, &InvokeBody::Json(json!({ "url": format!("{base}/v1/payment/orders") }))).unwrap();
        assert_eq!(bad_sess["error"]["code"], "ONLINE_ENDPOINT_INVALID");
        let bad_rn = realname_submit(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/realname;evil=1"),
                "legalName": "张三",
                "idNumber": "110101199001011234"
            })),
        )
        .unwrap();
        assert_eq!(bad_rn["error"]["code"], "ONLINE_ENDPOINT_INVALID");
        let bad_dbl = login(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account//login"),
                "username": "a",
                "password": "b",
                "deviceId": "c"
            })),
        )
        .unwrap();
        assert_eq!(bad_dbl["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        let bad_idem = issue_transfer(
            &state,
            &InvokeBody::Json(json!({
                "url": format!("{base}/v1/account/transfer/issue"),
                "transferPassword": "tp",
                "idempotencyKey": "bad-key\r\nX-Injected: 1"
            })),
        )
        .unwrap();
        assert_eq!(bad_idem["error"]["code"], "ONLINE_INVALID_REQUEST");

        // H-4: 无 secret 启动回调并投递必须 fail-closed 403 且 0 verify
        let no_sec = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-no-sec",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let no_sec_url = no_sec["data"]["callbackUrl"].as_str().unwrap().to_string();
        let no_sec_nonce = no_sec["data"]["callbackNonce"].as_str().unwrap().to_string();

        // H-5: public_request 尝试碰撞活跃回调回环端口时必须被 SafeResolver 阻止
        let active_probe = public_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": no_sec_url,
                "body": { "orderId": "ord-no-sec", "nonce": no_sec_nonce }
            })),
        )
        .unwrap();
        assert_eq!(active_probe["ok"], Value::Bool(false));
        assert_eq!(active_probe["error"]["code"], "ONLINE_ENDPOINT_INVALID");

        let no_sec_http = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(&no_sec_url)
            .header("Content-Type", "application/json")
            .send(json!({ "orderId": "ord-no-sec", "nonce": no_sec_nonce }).to_string().as_bytes())
            .unwrap();
        assert_eq!(no_sec_http.status().as_u16(), 403);
        assert_eq!(verify_calls.load(std::sync::atomic::Ordering::SeqCst), 0);

        // H-4: 下单取得 secret -> 首次缺 orderId 回调拒 403 -> 第二次重试回调保留秘钥（无签名拒 403）-> 第三次正确 HMAC 验签成功
        let created = payment_request(
            &state,
            &InvokeBody::Json(json!({
                "method": "POST",
                "url": format!("{base}/v1/payment/orders"),
                "idempotencyKey": "p0-idem-create",
                "body": { "productId": "prod-1", "quantity": 1 }
            })),
        )
        .unwrap();
        assert_eq!(created["ok"], Value::Bool(true));

        let cb1 = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-p0-retry",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let cb1_url = cb1["data"]["callbackUrl"].as_str().unwrap();
        let cb1_nonce = cb1["data"]["callbackNonce"].as_str().unwrap();
        let missing_order_res = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(cb1_url)
            .header("Content-Type", "application/json")
            .send(json!({ "nonce": cb1_nonce }).to_string().as_bytes())
            .unwrap();
        assert_eq!(missing_order_res.status().as_u16(), 403);
        assert_eq!(verify_calls.load(std::sync::atomic::Ordering::SeqCst), 0);

        let cb2 = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-p0-retry",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let cb2_url = cb2["data"]["callbackUrl"].as_str().unwrap();
        let cb2_nonce = cb2["data"]["callbackNonce"].as_str().unwrap();
        let unsigned_res = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(cb2_url)
            .header("Content-Type", "application/json")
            .send(json!({ "orderId": "ord-p0-retry", "nonce": cb2_nonce }).to_string().as_bytes())
            .unwrap();
        assert_eq!(unsigned_res.status().as_u16(), 403);
        assert_eq!(verify_calls.load(std::sync::atomic::Ordering::SeqCst), 0);

        let cb3 = payment_callback_start(
            &state,
            &InvokeBody::Json(json!({
                "orderId": "ord-p0-retry",
                "verifyUrl": format!("{base}/v1/payment/orders/verify"),
                "timeoutMs": 10_000
            })),
        )
        .unwrap();
        let cb3_id = cb3["data"]["callbackId"].as_str().unwrap();
        let cb3_url = cb3["data"]["callbackUrl"].as_str().unwrap();
        let cb3_nonce = cb3["data"]["callbackNonce"].as_str().unwrap();
        let ok_body = json!({ "orderId": "ord-p0-retry", "nonce": cb3_nonce }).to_string();
        let ok_sig = hmac_sha256_hex(
            b"p0-hmac-secret",
            format!("{cb3_id}:ord-p0-retry:{cb3_nonce}:{ok_body}").as_bytes(),
        );
        let ok_res = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .new_agent()
            .post(cb3_url)
            .header("Content-Type", "application/json")
            .header("X-Payment-Signature", &ok_sig)
            .send(ok_body.as_bytes())
            .unwrap();
        assert_eq!(ok_res.status().as_u16(), 200);
        assert_eq!(verify_calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_vault_lock() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!(
            "adv-vault-m3-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("online-vault.json");
        let decoy = dir.join("decoy.txt");
        fs::write(&decoy, "decoy").unwrap();
        let lock = file.with_extension("json.lock");
        symlink(&decoy, &lock).unwrap();
        let mut st = crate::tests::state();
        st.online_vault_file = Some(file);
        let res = status(&st, &InvokeBody::Json(json!({}))).unwrap();
        assert_eq!(res["ok"], false);
        fs::remove_dir_all(&dir).unwrap();
    }
}
