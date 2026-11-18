// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
//! acgcore：与游戏无关的二进制解析（设计文稿 §19.8 S1、§10.4 ③、附录 D Q52／Q57／Q66）。
//!
//! ZIP（本文件）：只支持存储（0）与 deflate（8）两种方法；ZIP64、分卷与加密条目一律明确报不支持。
//! 校验规则与装载器读包用的 JS 实现（`src/shared/zip.ts`）一致：拒绝不安全路径与重名项，
//! 单条目解压比上限 100 倍，逐条目核对解压长度与 CRC32。
//! 不读文件、不起线程：调用方按偏移把字节交进来，本 crate 只解析交进来的字节（S1）。
//! HCA 解码见 `hca.rs`、字体子集化见 `font.rs`（Q57）。编译到 wasm32 后只在隔离环境中运行（Q52、Q57）；导出函数见 `wasm.rs`。

use std::collections::HashSet;

pub mod font;
pub mod hca;

#[cfg(target_arch = "wasm32")]
mod wasm;

const EOCD_SIG: u32 = 0x0605_4b50;
const CDH_SIG: u32 = 0x0201_4b50;
const LFH_SIG: u32 = 0x0403_4b50;
/// 单条目解压比上限（Q52 沿用 TBD 15 的 100:1）。
pub const RATIO: u64 = 100;
/// 中央目录结尾的最大搜索范围：记录本身 22 字节加最长 65535 字节的注释。
pub const TAIL_LEN: u64 = 22 + 0xffff;

fn u16_at(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

/// 中央目录的位置。
#[derive(Debug, PartialEq, Eq)]
pub struct Locate {
    pub cd_offset: u64,
    pub cd_size: u64,
    pub total: u32,
}

/// 一个文件条目（目录项不返回）。
#[derive(Debug, PartialEq, Eq)]
pub struct Entry {
    pub path: String,
    pub size: u64,
    pub compressed: u64,
    pub method: u16,
    pub crc32: u32,
    pub local_header_offset: u64,
}

/// 在归档末尾的 `tail`（最后 min(归档大小, TAIL_LEN) 字节）里找中央目录结尾。
pub fn locate(tail: &[u8], archive_size: u64) -> Result<Locate, String> {
    if archive_size < 22 || (tail.len() as u64) < 22 || tail.len() as u64 > archive_size {
        return Err("不是 ZIP 归档".into());
    }
    let eocd = (0..=tail.len() - 22)
        .rev()
        .find(|&i| u32_at(tail, i) == EOCD_SIG)
        .ok_or("找不到中央目录结尾")?;
    if u16_at(tail, eocd + 4) != 0 || u16_at(tail, eocd + 6) != 0 {
        return Err("不支持分卷归档".into());
    }
    let total = u16_at(tail, eocd + 10);
    let cd_size = u32_at(tail, eocd + 12);
    let cd_offset = u32_at(tail, eocd + 16);
    if total == 0xffff || cd_size == 0xffff_ffff || cd_offset == 0xffff_ffff {
        return Err("不支持 ZIP64 归档".into());
    }
    if cd_offset as u64 + cd_size as u64 > archive_size {
        return Err("中央目录越界".into());
    }
    Ok(Locate { cd_offset: cd_offset as u64, cd_size: cd_size as u64, total: total as u32 })
}

/// POSIX 相对路径：无 `..`／`.`、无空段、无反斜杠、无 NUL、不以 / 开头（与 `isSafeRelativePath` 一致）。
pub fn safe_relative_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && !path.contains('\0')
        && path.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

/// 解析中央目录并逐条校验。
pub fn directory(cd: &[u8], total: u32, archive_size: u64) -> Result<Vec<Entry>, String> {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut p = 0usize;
    for _ in 0..total {
        if p + 46 > cd.len() || u32_at(cd, p) != CDH_SIG {
            return Err("中央目录条目损坏".into());
        }
        let flags = u16_at(cd, p + 8);
        let method = u16_at(cd, p + 10);
        let crc32 = u32_at(cd, p + 16);
        let compressed = u32_at(cd, p + 20) as u64;
        let size = u32_at(cd, p + 24) as u64;
        let name_len = u16_at(cd, p + 28) as usize;
        let extra_len = u16_at(cd, p + 30) as usize;
        let comment_len = u16_at(cd, p + 32) as usize;
        let local_header_offset = u32_at(cd, p + 42) as u64;
        let name_end = p + 46 + name_len;
        let next = name_end + extra_len + comment_len;
        if next > cd.len() {
            return Err("中央目录条目越界".into());
        }
        let name = &cd[p + 46..name_end];
        p = next;
        if flags & 0x1 != 0 {
            return Err("不支持加密条目".into());
        }
        let path = std::str::from_utf8(name).map_err(|_| "条目名不是合法的 UTF-8")?;
        if flags & 0x800 == 0 && path.bytes().any(|b| !(0x20..=0x7e).contains(&b)) {
            return Err("非 ASCII 条目名须带 UTF-8 标志".into());
        }
        // 目录项（以 / 结尾）同样先过安全路径检查再跳过：../、绝对路径的目录项也明确拒绝（TBD 7）
        let directory = path.ends_with('/');
        if !safe_relative_path(if directory { &path[..path.len() - 1] } else { path }) {
            return Err(format!("条目路径不合法：{path}"));
        }
        if directory {
            continue;
        }
        if !seen.insert(path.to_owned()) {
            return Err(format!("条目重名：{path}"));
        }
        if method != 0 && method != 8 {
            return Err(format!("不支持的压缩方式：{method}"));
        }
        if method == 0 && compressed != size {
            return Err("存储条目的大小不一致".into());
        }
        if if compressed == 0 { size > 0 } else { size > compressed * RATIO } {
            return Err("解压比超出上限".into());
        }
        if local_header_offset + 30 + compressed > archive_size {
            return Err("条目数据越界".into());
        }
        entries.push(Entry { path: path.to_owned(), size, compressed, method, crc32, local_header_offset });
    }
    Ok(entries)
}

/// 由本地文件头（至少 30 字节）算出条目数据的起点。
pub fn data_offset(lfh: &[u8], local_header_offset: u64, compressed: u64, archive_size: u64) -> Result<u64, String> {
    if lfh.len() < 30 || u32_at(lfh, 0) != LFH_SIG {
        return Err("本地文件头损坏".into());
    }
    let offset = local_header_offset + 30 + u16_at(lfh, 26) as u64 + u16_at(lfh, 28) as u64;
    if offset + compressed > archive_size {
        return Err("条目数据越界".into());
    }
    Ok(offset)
}

/// 解出一个条目：核对实际长度与 CRC32；deflate 输出超出目录声明即停止（防压缩炸弹）。
pub fn extract(method: u16, expected: u64, crc: u32, data: &[u8]) -> Result<Vec<u8>, String> {
    let out = match method {
        0 => data.to_vec(),
        8 => {
            let limit = usize::try_from(expected).map_err(|_| "条目过大，无法解压")?;
            miniz_oxide::inflate::decompress_to_vec_with_limit(data, limit).map_err(|e| match e.status {
                miniz_oxide::inflate::TINFLStatus::HasMoreOutput => "解压长度超出目录声明".to_owned(),
                _ => "解压失败".to_owned(),
            })?
        }
        _ => return Err(format!("不支持的压缩方式：{method}")),
    };
    if out.len() as u64 != expected {
        return Err("解压长度与目录不符".into());
    }
    if crc32(&out) != crc {
        return Err("CRC32 校验失败".into());
    }
    Ok(out)
}

pub fn crc32(data: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut t = [0u32; 256];
        for (n, slot) in t.iter_mut().enumerate() {
            let mut c = n as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            }
            *slot = c;
        }
        t
    });
    let mut c = 0xffff_ffffu32;
    for &b in data {
        c = table[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
    }
    c ^ 0xffff_ffff
}

/// 把字符串写成 JSON 字符串字面量。
pub fn json_string(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// 条目表的 JSON 形式（交回隔离 Worker 内的 JS，只作文本解析）。
pub fn entries_json(entries: &[Entry]) -> String {
    let mut out = String::from("[");
    for (i, e) in entries.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"path\":");
        json_string(&mut out, &e.path);
        out.push_str(&format!(
            ",\"size\":{},\"compressedSize\":{},\"method\":{},\"crc32\":{},\"localHeaderOffset\":{}}}",
            e.size, e.compressed, e.method, e.crc32, e.local_header_offset
        ));
    }
    out.push(']');
    out
}

#[cfg(test)]
mod tests;
