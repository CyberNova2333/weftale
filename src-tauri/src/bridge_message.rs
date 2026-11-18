// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! Android 原生来源桥的消息解析与请求体限长（漏洞审计报告 P2-01／P2-17）。
//!
//! 与平台无关，桌面上也能跑单元测试；Android 入口（android.rs）只负责 JNI 与分派。
//! 消息形如 `{"id":<编号>,"command":…,"token":…,"raw":…,"args":…}`。请求体按 `args` 的原文字节计，
//! 与桌面传输层按 HTTP 请求体计一致：JSON 路由的 `args` 文本不超过 `body_limit`；原始字节路由的 `args`
//! 为 base64 字符串，解码后不超过 `raw_body_limit`。
use crate::{limits, pack_writer};
use serde::Deserialize;
use serde_json::{value::RawValue, Value};
use tauri::ipc::InvokeBody;

#[derive(Deserialize)]
struct Envelope<'a> {
    id: u64,
    command: String,
    token: Option<String>,
    raw: bool,
    #[serde(borrow)]
    args: &'a RawValue,
}

/// 解析出的一次请求。
pub struct BridgeRequest {
    pub id: u64,
    pub command: String,
    pub token: Option<String>,
    /// 请求体不合格式（如 base64 解不开）时为 None，由分派按「未知命令」作答，与桌面一致。
    pub body: Option<InvokeBody>,
}

/// 命令名、口令等字段的余量：只用于解析前的整体粗筛。
const ENVELOPE: usize = 4096;

/// 从消息开头取请求编号，不解析整条消息（失败时据此作答，前端不会永远等着）。
pub fn leading_id(message: &str) -> Option<u64> {
    let rest = message.strip_prefix("{\"id\":")?;
    let end = rest.find(|c: char| !c.is_ascii_digit())?;
    rest[..end].parse().ok()
}

/// 解析并限长；不合格即返回作答用的错误文本。
pub fn parse(message: &str) -> Result<BridgeRequest, &'static str> {
    // 粗筛：最大的请求是 PUT 的 JSON 请求体（已按 base64 计），模块暂存的 base64 也在其内
    if message.len() > limits::PUT_BODY + ENVELOPE {
        return Err(limits::BODY_TOO_LARGE);
    }
    let envelope: Envelope = serde_json::from_str(message).map_err(|_| "宿主请求格式不合格")?;
    let text = envelope.args.get();
    let body = if envelope.raw {
        let limit = limits::raw_body_limit(&envelope.command);
        // base64 字符串连同两侧引号
        if text.len() > limit.div_ceil(3) * 4 + 2 {
            return Err(limits::BODY_TOO_LARGE);
        }
        let encoded: String = serde_json::from_str(text).map_err(|_| "宿主请求格式不合格")?;
        match pack_writer::decode(&encoded) {
            Ok(bytes) if bytes.len() <= limit => Some(InvokeBody::Raw(bytes)),
            Ok(_) => return Err(limits::BODY_TOO_LARGE),
            Err(_) => None,
        }
    } else {
        if text.len() > limits::body_limit(&envelope.command) {
            return Err(limits::BODY_TOO_LARGE);
        }
        serde_json::from_str::<Value>(text).ok().map(InvokeBody::Json)
    };
    Ok(BridgeRequest { id: envelope.id, command: envelope.command, token: envelope.token, body })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(command: &str, raw: bool, args: &str) -> String {
        format!("{{\"id\":7,\"command\":\"{command}\",\"token\":\"t\",\"raw\":{raw},\"args\":{args}}}")
    }

    #[test]
    fn json_body_counts_the_args_text_exactly() {
        // 与桌面相同：args 文本恰为 1 MiB 可过，多 1 字节即拒（此前按整条消息加 4 KiB 余量比，放过了 1 MiB 之上近 4 KiB）
        let pad = |n: usize| format!("{{\"pad\":\"{}\"}}", "x".repeat(n - "{\"pad\":\"\"}".len()));
        let ok = parse(&message("host.packs.list", false, &pad(limits::SMALL_BODY))).ok().unwrap();
        assert_eq!((ok.id, ok.command.as_str(), ok.token.as_deref()), (7, "host.packs.list", Some("t")));
        assert!(matches!(ok.body, Some(InvokeBody::Json(_))));
        assert_eq!(parse(&message("host.packs.list", false, &pad(limits::SMALL_BODY + 1))).err(), Some(limits::BODY_TOO_LARGE));
        // 大路由仍按自己的上限
        assert!(parse(&message("host.packs.put", false, &pad(limits::SMALL_BODY + 1))).is_ok());
    }

    #[test]
    fn raw_body_is_measured_after_decoding() {
        let encoded = |n: usize| format!("\"{}\"", "AAAA".repeat(n.div_ceil(3)));
        let ok = parse(&message("host.module.stage", true, &encoded(3 * 1024))).ok().unwrap();
        assert!(matches!(ok.body, Some(InvokeBody::Raw(ref b)) if b.len() == 3 * 1024));
        // 原始字节只给模块暂存：其余路由按 1 MiB
        assert_eq!(parse(&message("host.packs.put", true, &encoded(limits::SMALL_BODY + 3))).err(), Some(limits::BODY_TOO_LARGE));
        // base64 不合格：交分派按未知命令作答
        assert!(parse(&message("host.module.stage", true, "\"@@@\"")).ok().unwrap().body.is_none());
    }

    #[test]
    fn malformed_messages_are_refused_with_the_leading_id() {
        assert_eq!(parse("{\"id\":3,\"command\":").err(), Some("宿主请求格式不合格"));
        assert_eq!(leading_id("{\"id\":3,\"command\":"), Some(3));
        assert_eq!(leading_id("{\"command\":1}"), None);
        let huge = format!("{{\"id\":9,{}", "x".repeat(limits::PUT_BODY + 5000));
        assert_eq!(parse(&huge).err(), Some(limits::BODY_TOO_LARGE));
    }
}
