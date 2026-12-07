// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 宿主侧的上限（漏洞审计报告 P2-01／P2-10／P2-17／P2-18，2026-10-17 开发者裁定）。
//!
//! 包与文件的三项沿用设计文稿 TBD 15 的单元包预算；请求体按单文件上限推出；并发数为开发者选定的推荐值。

/// 单个文件 ≤ 256 MiB（TBD 15）。
pub const FILE_BYTES: u64 = 256 * 1024 * 1024;
/// 单个包的文件数 ≤ 100,000（TBD 15）。
pub const FILE_COUNT: usize = 100_000;
/// 单个包的总字节 ≤ 1 GiB（TBD 15 单个归档）；也作为尚未取走的暂存模块总量上限。
pub const PACK_BYTES: u64 = 1024 * 1024 * 1024;
/// host.packs.list 至多列出的包数；包句柄 24 小时未用即回收（设计文稿附录 D Q81）。
pub const PACK_LIST: usize = 10_000;
pub const HANDLE_IDLE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
/// 未提交的暂存产物（设计文稿附录 D Q81）：至多 16 个、合计至多 4 GiB，空闲 1 小时即回收。
pub const STAGING_PACKS: usize = 16;
pub const STAGING_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const STAGING_IDLE: std::time::Duration = std::time::Duration::from_secs(60 * 60);
/// 列举目录形态的包时，目录另行计数，同样到第 100,001 个即停（设计文稿附录 D Q79）。
pub const DIR_COUNT: usize = 100_000;
/// 包内路径最多 256 段，避免 OPFS/宿主逐层建目录和递归枚举被深路径拖垮。
pub const PATH_SEGMENTS: usize = 256;
/// 目录数超限时 host.packs.files 的报错；前端按这句原样识别为超出预算（与 src/shared/pack-source.ts 的 DIRECTORY_LIMIT_MESSAGE 相同）。
pub const DIRECTORY_LIMIT: &str = "目录数超出上限（100,000）";

/// 模块暂存的请求体：不超过单文件上限。
pub const MODULE_BODY: usize = FILE_BYTES as usize;
/// 产物写入块的请求体：单文件上限的 base64 长度再加 1 MiB 的 JSON 余量。
pub const PUT_BODY: usize = (FILE_BYTES as usize).div_ceil(3) * 4 + 1024 * 1024;
/// 信任存储上限（8 MiB，与 trust_store::MAX_STORE_BYTES 一致）。
pub const TRUST_STORE_BYTES: u64 = 8 * 1024 * 1024;
/// 信任存储保存请求体：JSON 中同时携带 `data` 与 `expected` 两份快照，再加 1 MiB 包装余量。
pub const TRUST_SAVE_BODY: usize = (TRUST_STORE_BYTES as usize) * 2 + 1024 * 1024;
/// Registry 独立持久化状态上限（16 MiB，与 registry_store::MAX_REGISTRY_STATE_BYTES 一致）。
pub const REGISTRY_STATE_BYTES: u64 = 16 * 1024 * 1024;
/// Registry CAS 请求体：JSON 中同时携带 `expected` 与 `next` 两份快照，再加 1 MiB 包装余量。
pub const REGISTRY_CAS_BODY: usize = (REGISTRY_STATE_BYTES as usize) * 2 + 1024 * 1024;
/// 其余路由的请求体：1 MiB。
pub const SMALL_BODY: usize = 1024 * 1024;

/// 按路由取请求体上限；超出的请求不进入解析与路由分派。
pub fn body_limit(command: &str) -> usize {
    match command {
        "host.module.stage" => MODULE_BODY,
        "host.packs.put" => PUT_BODY,
        "host.trust.save" => TRUST_SAVE_BODY,
        "host.registry.state.cas" => REGISTRY_CAS_BODY,
        _ => SMALL_BODY,
    }
}

/// 原始二进制入口只用于模块暂存；其余路由是 JSON-only，拒绝让它们借用 PUT 的大上限。
pub fn raw_body_limit(command: &str) -> usize {
    match command {
        "host.module.stage" => MODULE_BODY,
        _ => SMALL_BODY,
    }
}

// Android 的请求池在 Kotlin 一侧（HostBridge.kt），数值与这里相同
/// 原生请求同时处理的个数。
#[cfg_attr(target_os = "android", allow(dead_code))]
pub const WORKERS: usize = 8;
/// 排队等待处理的请求个数；再多即直接报「宿主繁忙」。
#[cfg_attr(target_os = "android", allow(dead_code))]
pub const QUEUE: usize = 64;
/// 排队与处理中的请求体合计上限（设计文稿附录 D Q81）：条目数有界不等于内存有界，再多即答「宿主繁忙」。
#[cfg_attr(target_os = "android", allow(dead_code))]
pub const INFLIGHT_BODY_BYTES: usize = 1024 * 1024 * 1024;

#[cfg_attr(target_os = "android", allow(dead_code))]
pub const BUSY: &str = "宿主繁忙，请稍后再试";
pub const BODY_TOO_LARGE: &str = "请求体超出上限";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_limits_follow_the_file_budget() {
        assert_eq!(body_limit("host.module.stage"), 256 * 1024 * 1024);
        assert!(body_limit("host.packs.put") > (FILE_BYTES as usize) * 4 / 3);
        assert_eq!(body_limit("host.packs.read"), 1024 * 1024);
        assert_eq!(body_limit("host.boot.handshake"), 1024 * 1024);
        assert!(body_limit("host.trust.save") > (TRUST_STORE_BYTES as usize) * 2);
        assert!(body_limit("host.registry.state.cas") > (REGISTRY_STATE_BYTES as usize) * 2);
        assert_eq!(raw_body_limit("host.module.stage"), MODULE_BODY);
        assert_eq!(raw_body_limit("host.packs.put"), SMALL_BODY);
        assert_eq!(raw_body_limit("host.trust.save"), SMALL_BODY);
        assert_eq!(raw_body_limit("host.registry.state.cas"), SMALL_BODY);
    }
}
