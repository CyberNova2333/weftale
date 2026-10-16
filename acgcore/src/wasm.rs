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
