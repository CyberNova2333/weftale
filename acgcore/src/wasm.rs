// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
//! wasm32 导出（附录 D Q52）：只在隔离环境的专用 Worker 里被调用，不导入任何宿主函数。
//!
//! 调用约定：输入经 `acg_alloc` 分配的线性内存交入；每个函数返回结果缓冲区指针，
//! 布局为 `[状态 u32 LE][长度 u32 LE][载荷]`，状态 0 为成功（载荷为 JSON 文本或字节），1 为失败（载荷为 UTF-8 说明）；
//! 调用方读完以 `acg_free(指针, 8 + 长度)` 释放。

use crate::{data_offset, directory, entries_json, extract, locate};

#[no_mangle]
pub extern "C" fn acg_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// `ptr` 须是 `acg_alloc(len)` 或本模块结果缓冲区（长度 `8 + 载荷长度`）返回的指针。
#[no_mangle]
pub unsafe extern "C" fn acg_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

fn reply(result: Result<Vec<u8>, String>) -> *mut u8 {
    let (status, payload) = match result {
        Ok(bytes) => (0u32, bytes),
        Err(message) => (1u32, message.into_bytes()),
    };
    let mut out = Vec::with_capacity(8 + payload.len());
    out.extend_from_slice(&status.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    // 容量与长度一致，`acg_free(指针, 8 + 长度)` 才能按原样释放
    Box::into_raw(out.into_boxed_slice()) as *mut u8
}

/// # Safety
/// `tail` 须指向 `tail_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_zip_locate(tail: *const u8, tail_len: usize, archive_size: u64) -> *mut u8 {
    reply(locate(input(tail, tail_len), archive_size).map(|l| {
        format!("{{\"cdOffset\":{},\"cdSize\":{},\"total\":{}}}", l.cd_offset, l.cd_size, l.total).into_bytes()
    }))
}

/// # Safety
/// `cd` 须指向 `cd_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_zip_directory(cd: *const u8, cd_len: usize, total: u32, archive_size: u64) -> *mut u8 {
    reply(directory(input(cd, cd_len), total, archive_size).map(|entries| entries_json(&entries).into_bytes()))
}

/// # Safety
/// `lfh` 须指向 `lfh_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_zip_data_offset(lfh: *const u8, lfh_len: usize, local_header_offset: u64, compressed: u64, archive_size: u64) -> *mut u8 {
    reply(data_offset(input(lfh, lfh_len), local_header_offset, compressed, archive_size).map(|o| o.to_string().into_bytes()))
}

/// # Safety
/// `data` 须指向 `data_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_zip_extract(data: *const u8, data_len: usize, method: u32, expected: u64, crc: u32) -> *mut u8 {
    let method = u16::try_from(method).unwrap_or(u16::MAX);
    reply(extract(method, expected, crc, input(data, data_len)))
}

/// 只读 HCA 文件头（附录 D Q56，复核审计报告 P1-03）：`head` 为文件开头一段（至少含完整文件头），`total_len` 为整个文件的长度。
/// 载荷为 JSON：`{"channels","sampleRate","frames","encrypted"}`；调用方据此算出解码后大小、过预算，再决定是否解码。
///
/// # Safety
/// `head` 须指向 `head_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_hca_probe(head: *const u8, head_len: usize, total_len: u64) -> *mut u8 {
    let total = usize::try_from(total_len).map_err(|_| "HCA 文件过大".to_string());
    reply(total.and_then(|total| crate::hca::probe(input(head, head_len), total)).map(|(channels, rate, frames, encrypted)| {
        format!("{{\"channels\":{channels},\"sampleRate\":{rate},\"frames\":{frames},\"encrypted\":{encrypted}}}").into_bytes()
    }))
}

/// HCA 整段解码（附录 D Q56／Q57）：`has_key` 非 0 时 `key_hi`／`key_lo` 拼成 64 位密钥；
/// `max_bytes` 为按预算批准的解码后字节数，头部算出的结果超出即拒绝、不分配。
/// 载荷布局：`[采样率 u32][声道数 u32][每声道样本数 u32][循环起点 u32][循环终点 u32]`（无循环时两者为 0xFFFFFFFF），
/// 随后各声道 f32 LE 依次排列。
///
/// # Safety
/// `data` 须指向 `data_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_hca_decode(data: *const u8, data_len: usize, key_hi: u32, key_lo: u32, has_key: u32, max_bytes: u64) -> *mut u8 {
    let key = if has_key != 0 { Some(((key_hi as u64) << 32) | key_lo as u64) } else { None };
    reply(crate::hca::decode(input(data, data_len), key, max_bytes).map(|pcm| {
        let frames = pcm.channels.first().map_or(0, Vec::len);
        let (start, end) = pcm.loop_points.unwrap_or((u32::MAX, u32::MAX));
        let mut out = Vec::with_capacity(20 + pcm.channels.len() * frames * 4);
        for v in [pcm.sample_rate, pcm.channels.len() as u32, frames as u32, start, end] {
            out.extend_from_slice(&v.to_le_bytes());
        }
        // 逐声道写入后即释放该声道
        for channel in pcm.channels {
            for s in &channel {
                out.extend_from_slice(&s.to_le_bytes());
            }
        }
        out
    }))
}

/// 字体子集化（附录 D Q57）：`chars` 为要保留的码位（u32 LE 数组，`chars_len` 为字节数），载荷为子集字体字节。
///
/// # Safety
/// `font` 须指向 `font_len` 字节、`chars` 须指向 `chars_len` 字节的有效内存。
#[no_mangle]
pub unsafe extern "C" fn acg_font_subset(font: *const u8, font_len: usize, chars: *const u8, chars_len: usize) -> *mut u8 {
    let codes: Vec<u32> = input(chars, chars_len).chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    reply(crate::font::subset(input(font, font_len), &codes))
}
