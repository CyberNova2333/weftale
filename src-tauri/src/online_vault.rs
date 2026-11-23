// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Online 宿主持有凭据保险库与受控鉴权代理（设计文稿 §18 Online、§32.2 #6，doc-v1.129.0）。
//!
//! - 仅接受来自 `Callers::TrustFrame` 的静态路由调用（见 routes.rs），外壳与扩展脚本无权直接触达；
//! - 会话令牌、刷新令牌原子保存于应用本地数据目录 `online-vault.json`（Unix 0600 权限、no_follow、跨进程文件锁），
//!   任何成功或失败响应绝不回传令牌、密码、引继密码或实名证件号原文；
//! - 所有出站请求禁用自动重定向（`max_redirects(0)`）、强制 `X-Api-Version: 1`、校验响应版本兼容，
//!   release 构建禁止任何明文 `http://`，且带鉴权请求严格校验目标源与已绑定 `apiOrigin` 一致。

use crate::{fsguard, HostState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::InvokeBody;
use tauri::Url;

const VAULT_FORMAT: u32 = 1;
const PROTOCOL_VERSION: u32 = 1;
const MAX_VAULT_BYTES: u64 = 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 15_000;
const MAX_TIMEOUT_MS: u64 = 30_000;

const FORBIDDEN_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "host",
    "origin",
    "referer",
    "content-length",
    "transfer-encoding",
    "connection",
    "x-api-version",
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

#[derive(Debug)]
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

    fn to_envelope(&self) -> Value {
        let mut err = Map::new();
        err.insert("code".into(), Value::String(self.code.clone()));
        err.insert("message".into(), Value::String(self.message.clone()));
        err.insert("status".into(), Value::Number(self.status.into()));
        if let Some(sec) = self.retry_after_sec {
            err.insert("retryAfterSec".into(), Value::Number(sec.into()));
        }
        json!({ "ok": false, "error": Value::Object(err) })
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

fn timeout_from(map: &Map<String, Value>) -> Duration {
    let ms = map
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(1_000, MAX_TIMEOUT_MS);
    Duration::from_millis(ms)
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

fn allow_loopback_http() -> bool {
    cfg!(any(test, feature = "debug-channel"))
}

fn validate_url(raw: &str) -> Result<(String, String), VaultError> {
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
    let allowed = scheme == "https"
        || (scheme == "http" && allow_loopback_http() && is_loopback_host(host));
    if !allowed {
        return Err(VaultError::new(
            "ONLINE_ENDPOINT_INVALID",
            if scheme == "http" {
                "生产端点必须使用 https，拒绝明文 http"
            } else {
                "不支持的端点协议"
            },
            0,
        ));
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

fn with_vault_lock<T>(
    state: &HostState,
    f: impl FnOnce(&Path) -> Result<T, VaultError>,
) -> Result<T, VaultError> {
    let file = vault_file(state)?;
    let _guard = state
        .online_vault_lock
        .lock()
        .map_err(|_| VaultError::new("ONLINE_VAULT_LOCKED", "凭据保险库锁不可用", 0))?;
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)
            .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    }
    let lock_file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(file.with_extension("json.lock"))
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    lock_file
        .lock()
        .map_err(|e| VaultError::new("ONLINE_VAULT_LOCKED", e.to_string(), 0))?;
    f(file)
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

fn send_http(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    bearer: Option<&str>,
    idempotency_key: Option<&str>,
    json_payload: Option<&Value>,
    timeout: Duration,
) -> Result<HttpReply, VaultError> {
    let config = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(10).min(timeout)))
        .timeout_global(Some(timeout))
        .max_redirects(0)
        .http_status_as_error(false)
        .build();
    let agent = ureq::Agent::new_with_config(config);

    let result = match method {
        "GET" => {
            let mut req = agent
                .get(url)
                .header("Accept", "application/json")
                .header("X-Api-Version", &PROTOCOL_VERSION.to_string());
            if let Some(tok) = bearer {
                req = req.header("Authorization", &format!("Bearer {tok}"));
            }
            if let Some(key) = idempotency_key {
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
            if let Some(key) = idempotency_key {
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
        let username = required_str(map, "username")?;
        let password = required_str(map, "password")?;
        let device_id = required_str(map, "deviceId")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let payload = json!({
            "username": username,
            "password": password,
            "deviceId": device_id,
        });
        let reply = send_http("POST", &url, &headers, None, None, Some(&payload), timeout)?;
        check_reply_ok(&reply)?;
        let record = parse_auth_vault_record(&reply.body, origin, Some(username))?;
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &record)?;
            Ok(sanitize_summary(Some(&record)))
        })
    })())
}

/// 校验并同步当前会话状态（携带宿主持有 Bearer 令牌）。
pub fn session(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let mut vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let reply = send_http(
            "GET",
            &url,
            &headers,
            Some(&vault.access_token),
            None,
            None,
            timeout,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                let _ = with_vault_lock(state, |file| {
                    clear_vault_unlocked(file);
                    Ok(())
                });
            }
            return Err(err);
        }
        let account_obj = reply.body.get("account").and_then(Value::as_object);
        if let Some(id) = account_obj
            .and_then(|m| m.get("id").or_else(|| m.get("accountId")))
            .and_then(Value::as_str)
            .or_else(|| reply.body.get("accountId").and_then(Value::as_str))
        {
            if !id.trim().is_empty() {
                vault.account_id = id.trim().chars().take(128).collect();
            }
        }
        if let Some(name) = account_obj
            .and_then(|m| m.get("displayName"))
            .and_then(Value::as_str)
            .or_else(|| reply.body.get("displayName").and_then(Value::as_str))
        {
            let t = name.trim();
            if !t.is_empty() {
                vault.display_name = Some(t.chars().take(128).collect());
            }
        }
        if let Some(exp) = reply.body.get("expiresAt").and_then(Value::as_u64) {
            vault.expires_at = Some(exp);
        }
        if let Some(rn) = account_obj
            .and_then(|m| m.get("realname"))
            .or_else(|| reply.body.get("realname"))
            .filter(|v| v.is_object())
        {
            vault.realname = Some(parse_realname(rn));
        }
        vault.updated_at = now_ms();
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &vault)?;
            Ok(sanitize_summary(Some(&vault)))
        })
    })())
}

/// 使用宿主持有的 refreshToken 刷新会话令牌。
pub fn refresh(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let headers = sanitize_headers(map);
        let idempotency_key = optional_str(map, "idempotencyKey");
        let timeout = timeout_from(map);
        let mut vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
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
            Some(&vault.access_token),
            idempotency_key,
            Some(&payload),
            timeout,
        )?;
        if let Err(err) = check_reply_ok(&reply) {
            if err.code == "AUTH_TOKEN_REVOKED" {
                let _ = with_vault_lock(state, |file| {
                    clear_vault_unlocked(file);
                    Ok(())
                });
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
        vault.access_token = next_token;
        if let Some(next_refresh) = reply
            .body
            .get("refreshToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            vault.refresh_token = Some(next_refresh.to_string());
        }
        if let Some(exp) = reply.body.get("expiresAt").and_then(Value::as_u64) {
            vault.expires_at = Some(exp);
        }
        vault.updated_at = now_ms();
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &vault)?;
            Ok(sanitize_summary(Some(&vault)))
        })
    })())
}

/// 登出：尽力通知服务端吊销会话，无论离线或远端失败均清空本地保险库。
pub fn logout(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let maybe_url = optional_str(map, "url").map(validate_url).transpose()?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let existing = with_vault_lock(state, |file| {
            let cur = read_vault_unlocked(file)?;
            clear_vault_unlocked(file);
            Ok(cur)
        })?;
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
        let transfer_password = required_str(map, "transferPassword")?;
        let idempotency_key = optional_str(map, "idempotencyKey");
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let payload = json!({ "transferPassword": transfer_password });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            Some(&vault.access_token),
            idempotency_key,
            Some(&payload),
            timeout,
        )?;
        check_reply_ok(&reply)?;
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
        let transfer_code = required_str(map, "transferCode")?;
        let transfer_password = required_str(map, "transferPassword")?;
        let device_id = required_str(map, "deviceId")?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let payload = json!({
            "transferCode": transfer_code,
            "transferPassword": transfer_password,
            "deviceId": device_id,
        });
        let reply = send_http("POST", &url, &headers, None, None, Some(&payload), timeout)?;
        check_reply_ok(&reply)?;
        let record = parse_auth_vault_record(&reply.body, origin, None)?;
        with_vault_lock(state, |file| {
            write_vault_unlocked(file, &record)?;
            Ok(sanitize_summary(Some(&record)))
        })
    })())
}

/// 查询实名核验状态（返回脱敏结果，绝不返回证件号）。
pub fn realname_status(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let mut vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let reply = send_http(
            "GET",
            &url,
            &headers,
            Some(&vault.access_token),
            None,
            None,
            timeout,
        )?;
        check_reply_ok(&reply)?;
        let rn = parse_realname(&reply.body);
        vault.realname = Some(rn.clone());
        vault.updated_at = now_ms();
        let _ = with_vault_lock(state, |file| write_vault_unlocked(file, &vault));
        Ok(sanitize_realname_value(&rn))
    })())
}

/// 提交实名核验：证件号仅直传远端，不写入本地保险库也不回传前端。
pub fn realname_submit(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let (url, origin) = validate_url(required_str(map, "url")?)?;
        let legal_name = required_str(map, "legalName")?;
        let id_number = required_str(map, "idNumber")?;
        let id_type = optional_str(map, "idType").unwrap_or("national_id");
        let idempotency_key = optional_str(map, "idempotencyKey");
        let headers = sanitize_headers(map);
        let timeout = timeout_from(map);
        let mut vault = with_vault_lock(state, |file| require_bound_session(file, &origin))?;
        let payload = json!({
            "legalName": legal_name,
            "idNumber": id_number,
            "idType": id_type,
        });
        let reply = send_http(
            "POST",
            &url,
            &headers,
            Some(&vault.access_token),
            idempotency_key,
            Some(&payload),
            timeout,
        )?;
        check_reply_ok(&reply)?;
        let rn = parse_realname(&reply.body);
        vault.realname = Some(rn.clone());
        vault.updated_at = now_ms();
        let _ = with_vault_lock(state, |file| write_vault_unlocked(file, &vault));
        Ok(sanitize_realname_value(&rn))
    })())
}

/// 公开非鉴权协议请求（如 GET /v1/routes），绝不附加本地会话令牌。
pub fn public_request(_state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    finish((|| {
        let map = json_body(body)?;
        let method = required_str(map, "method")?;
        let (url, _origin) = validate_url(required_str(map, "url")?)?;
        let headers = sanitize_headers(map);
        let idempotency_key = optional_str(map, "idempotencyKey");
        let timeout = timeout_from(map);
        let payload = map.get("body").filter(|v| !v.is_null());
        let reply = send_http(method, &url, &headers, None, idempotency_key, payload, timeout)?;
        Ok(json!({
            "status": reply.status,
            "headers": reply.headers,
            "body": reply.body,
        }))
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
}
