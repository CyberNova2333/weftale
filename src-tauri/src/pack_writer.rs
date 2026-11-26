// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 产物写出路由（设计文稿附录 D Q48，doc-v1.35.0）：`host.packs.create`／`put`／`commit`／`commitZip`／`abort`。
//!
//! - 暂存在应用数据目录的 `packs-staging/<随机句柄>/`，与 `packs/` 同卷；未提交的目录不出现在 `packs/` 列表里。
//! - 提交以「目标已存在即失败」的原子改名发布到 `packs/<随机句柄>/`，不覆盖任何已有产物。ZIP 提交将暂存的 story.zip 原子发布为同目录下的新归档。
//! - 失败或取消只清理本次暂存目录；暂存目录或目标目录被替换（含符号链接）即拒绝操作。
//! - 写出不授予信任、不自动装载；提交后返回普通外部包句柄，交给装载器照常判定。
//! - 锁内只取状态、标记进行中，解码、磁盘写入、提交改名与清理都在锁外进行；同一产物的操作须按顺序
//!   （漏洞审计报告 P2-02、复核审计报告 P2-23）。
//! - 未提交的暂存产物至多 16 个、合计至多 4 GiB（写盘前在锁内预留），空闲 1 小时即回收（设计文稿附录 D Q81）。
//! - 新文件建好后由句柄核对真实路径仍在本次暂存目录内；单文件、文件数、总量按 TBD 15 设限（P2-18）。
//! - 崩溃留下的暂存目录由宿主在启动时清除，不触及 `packs/`（设计文稿附录 D Q48 修订、Q76）。
//! - 提交、清理与残留清除都先打开暂存根与目标目录并按句柄核对，改名与删除相对这些句柄进行（复核审计报告 P1-04，
//!   见 fsguard 模块说明）；发布后再按句柄核对落在 `packs/` 里的形态与提交一致，才登记。
use crate::{fsguard, limits, packs, HostState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::ipc::InvokeBody;

#[derive(Clone)]
pub struct PendingPack {
    staging_root: PathBuf,
    path: PathBuf,
    destination_root: PathBuf,
    name: String,
    /// 正在写入或提交（锁外进行）：其间不接受同一产物的其他操作。
    busy: bool,
    files: usize,
    bytes: u64,
    /// 正在写入、已预留但尚未计入 bytes 的字节（全局暂存总量按 bytes + reserved 计，Q81）。
    reserved: u64,
    /// 最后一次操作的时刻：空闲超过 limits::STAGING_IDLE 即回收（Q81）。
    touched: Instant,
}

/// 取出空闲超时的暂存产物（不含进行中的）；调用方在锁外清理它们的目录。
fn take_idle(writes: &mut HashMap<String, PendingPack>) -> Vec<PendingPack> {
    take_idle_at(writes, Instant::now())
}

/// 以 now 为当前时刻取出空闲超时的暂存产物（测试用将来的时刻驱动）。
fn take_idle_at(writes: &mut HashMap<String, PendingPack>, now: Instant) -> Vec<PendingPack> {
    let stale: Vec<String> = writes
        .iter()
        .filter(|(_, p)| !p.busy && now.saturating_duration_since(p.touched) >= limits::STAGING_IDLE)
        .map(|(h, _)| h.clone())
        .collect();
    stale.iter().filter_map(|h| writes.remove(h)).collect()
}

/// 锁外清理回收的暂存产物；清不掉的留给下次启动时的残留清理。
fn discard(stale: Vec<PendingPack>) {
    for pending in stale {
        if let Err(error) = cleanup(&pending) {
            eprintln!("[宿主] 空闲暂存产物清理未成功，将在下次启动时清除：{error}");
        }
    }
}

/// 全局暂存总量（Q81）：已写入与已预留的合计再加 size 不超过上限。
fn staging_room(writes: &HashMap<String, PendingPack>, size: u64, limit: u64) -> Result<(), String> {
    let used = writes.values().fold(0u64, |n, p| n.saturating_add(p.bytes).saturating_add(p.reserved));
    if used.saturating_add(size) > limit {
        return Err("未提交的暂存产物合计超出上限（4 GiB）".into());
    }
    Ok(())
}

fn params(body: &InvokeBody) -> &Value {
    match body {
        InvokeBody::Json(value) => value,
        InvokeBody::Raw(_) => &Value::Null,
    }
}

fn directory(path: &Path, create: bool) -> Result<PathBuf, String> {
    match fs::symlink_metadata(path) {
        Err(error) if create && error.kind() == ErrorKind::NotFound => match fs::create_dir(path) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.to_string()),
        },
        Err(error) => return Err(error.to_string()),
        Ok(_) => (),
    }
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    // 链接判断与其余各处同一份：Windows 上 junction 等一切重解析点都算链接（Q81）
    if !metadata.is_dir() || fsguard::is_link(&metadata) {
        return Err("产物目录不存在或为符号链接".into());
    }
    fs::canonicalize(path).map_err(|error| error.to_string())
}

const PENDING_CHANGED: &str = "产物暂存目录发生变化，拒绝操作";

/// 暂存根与本次暂存目录先打开并按句柄核对，返回两者的句柄：Windows 上持有期间它们都不能被改名。
fn check_pending(pending: &PendingPack) -> Result<(File, File), String> {
    let staging =
        fsguard::open_dir_exact(&pending.staging_root).map_err(|_| PENDING_CHANGED.to_string())?;
    let dir = fsguard::open_dir_exact(&pending.path).map_err(|_| PENDING_CHANGED.to_string())?;
    Ok((staging, dir))
}

/// 清理本次暂存目录：相对已核对的暂存根删除，不跟随链接。
fn cleanup(pending: &PendingPack) -> Result<(), String> {
    let (staging, dir) = check_pending(pending)?;
    // 删除需要本目录不被自己的句柄挡着
    drop(dir);
    fsguard::remove_child(&staging, &pending.staging_root, OsStr::new(&pending.name))
        .map_err(|error| error.to_string())
}

pub fn create(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let root = state.packs_dir.as_ref().ok_or("本宿主不支持产物写出")?;
    let parent = root.parent().ok_or("产物目录无父目录")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let destination_root = directory(root, true)?;
    let staging_root = directory(&parent.join("packs-staging"), true)?;
    let mut writes = state.pack_writes.lock().unwrap();
    let stale = take_idle(&mut writes);
    if writes.len() >= limits::STAGING_PACKS {
        drop(writes);
        discard(stale);
        return Err(format!("未提交的暂存产物过多（{}）", limits::STAGING_PACKS));
    }
    let created = loop {
        let name = crate::random_token();
        if writes.contains_key(&name) || fs::symlink_metadata(destination_root.join(&name)).is_ok()
        {
            continue;
        }
        let path = staging_root.join(&name);
        match fs::create_dir(&path) {
            Ok(()) => (),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
        writes.insert(
            name.clone(),
            PendingPack {
                staging_root,
                path,
                destination_root,
                name: name.clone(),
                busy: false,
                files: 0,
                bytes: 0,
                reserved: 0,
                touched: Instant::now(),
            },
        );
        break Ok(json!(name));
    };
    drop(writes);
    discard(stale);
    created
}

fn handle(body: &InvokeBody) -> Result<&str, String> {
    params(body)
        .get("handle")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少产物写出句柄".into())
}

/// 失败即撤销本次产物：表项一律移除（锁内），暂存目录在锁外清理；清不掉的留给下次启动时的残留清理。
fn fail(state: &HostState, handle: &str, error: String) -> String {
    let Some(pending) = state.pack_writes.lock().unwrap().remove(handle) else {
        return error;
    };
    match cleanup(&pending) {
        Ok(()) => error,
        Err(cleanup_error) => {
            format!("{error}；产物暂存清理未成功，将在下次启动时清除：{cleanup_error}")
        }
    }
}

/// 取出一个可操作的暂存产物：写入进行中即拒绝。
fn idle<'a>(
    writes: &'a mut HashMap<String, PendingPack>,
    handle: &str,
) -> Result<&'a mut PendingPack, String> {
    let pending = writes.get_mut(handle).ok_or("产物写出句柄无效")?;
    if pending.busy {
        return Err("该产物正在写入，须等上一次写入完成".into());
    }
    Ok(pending)
}

fn relative_parts(path: &str) -> Result<Vec<&str>, String> {
    if path.contains(['\\', '\0', ':'])
        || path.split('/').take(limits::PATH_SEGMENTS + 1).count() > limits::PATH_SEGMENTS
    {
        return Err("产物路径必须是包内相对路径".into());
    }
    let parts: Vec<_> = path.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return Err("产物路径必须是包内相对路径".into());
    }
    // 各平台同一规则（漏洞审计报告 P3-06，§22.3 R6）：取 Windows 文件名限制作为交集，与前端 isPortablePath 一致
    for part in &parts {
        let stem = part.split('.').next().unwrap().to_ascii_uppercase();
        if part.ends_with([' ', '.'])
            || part.contains(['<', '>', '"', '|', '?', '*'])
            || part.chars().any(|c| c.is_ascii_control())
            || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.len() == 4
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        {
            return Err("产物路径包含本平台不支持的名称".into());
        }
    }
    Ok(parts)
}

/// 严格的标准 base64 解码（也供 Android 桥解原始字节）。
pub(crate) fn decode(text: &str) -> Result<Vec<u8>, String> {
    if text.len() % 4 != 0 {
        return Err("产物字节编码不合法".into());
    }
    let mut output = Vec::with_capacity(text.len() / 4 * 3);
    let chunks = text.as_bytes().chunks_exact(4);
    let total = chunks.len();
    for (index, chunk) in chunks.enumerate() {
        let padding = if chunk[2] == b'=' {
            2
        } else if chunk[3] == b'=' {
            1
        } else {
            0
        };
        if chunk[4 - padding..].iter().any(|byte| *byte != b'=') {
            return Err("产物字节编码不合法".into());
        }
        let mut bits = 0u32;
        for (offset, byte) in chunk.iter().enumerate() {
            let digit = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' if index + 1 == total && offset >= 4 - padding => 0,
                _ => return Err("产物字节编码不合法".into()),
            };
            bits = (bits << 6) | digit as u32;
        }
        if (padding == 2 && bits & 0xffff != 0) || (padding == 1 && bits & 0xff != 0) {
            return Err("产物字节编码不合法".into());
        }
        output.push((bits >> 16) as u8);
        if padding < 2 {
            output.push((bits >> 8) as u8);
        }
        if padding == 0 {
            output.push(bits as u8);
        }
    }
    Ok(output)
}

pub fn put(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let handle = handle(body)?;
    // 锁内只取快照、标记写入中；解码与磁盘写入在锁外，不挡其他产物的操作
    let (snapshot, stale) = {
        let mut writes = state.pack_writes.lock().unwrap();
        let stale = take_idle(&mut writes);
        let pending = idle(&mut writes, handle)?;
        pending.busy = true;
        pending.touched = Instant::now();
        (pending.clone(), stale)
    };
    discard(stale);
    // 写盘之前在锁内按全局暂存总量预留（Q81）
    let reserve = |size: u64| -> Result<(), String> {
        let mut writes = state.pack_writes.lock().unwrap();
        staging_room(&writes, size, limits::STAGING_BYTES)?;
        writes.get_mut(handle).ok_or("产物写出句柄无效")?.reserved = size;
        Ok(())
    };
    let result = write_one(&snapshot, body, reserve);
    let mut writes = state.pack_writes.lock().unwrap();
    match result {
        Ok(size) => {
            let pending = writes.get_mut(handle).ok_or("产物写出句柄无效")?;
            pending.busy = false;
            pending.files += 1;
            pending.bytes += size;
            pending.reserved = 0;
            pending.touched = Instant::now();
            Ok(Value::Null)
        }
        Err(error) => {
            drop(writes);
            Err(fail(state, handle, error))
        }
    }
}

fn write_one(pending: &PendingPack, body: &InvokeBody, reserve: impl FnOnce(u64) -> Result<(), String>) -> Result<u64, String> {
    // 写入期间持有暂存根与本次暂存目录的句柄
    let (_staging, dir) = check_pending(pending)?;
    let path = params(body)
        .get("path")
        .and_then(Value::as_str)
        .ok_or("缺少产物路径")?;
    let parts = relative_parts(path)?;
    if pending.files + 1 > limits::FILE_COUNT {
        return Err("产物文件数超出上限".into());
    }
    let bytes = decode(
        params(body)
            .get("bytes")
            .and_then(Value::as_str)
            .ok_or("缺少产物字节")?,
    )?;
    let size = bytes.len() as u64;
    if size > limits::FILE_BYTES {
        return Err("产物单个文件超出上限".into());
    }
    if pending.bytes + size > limits::PACK_BYTES {
        return Err("产物总量超出上限".into());
    }
    reserve(size)?;
    // 相对已核对的本次暂存目录逐级建目录、新建文件，不经可变路径（设计文稿附录 D Q81）；
    // 建好后按句柄核对真实路径，对不上即拒绝（不按路径删除：那可能被换成删除别处的文件）
    let mut file = fsguard::create_file_in(&dir, &pending.path, &parts)?;
    file.write_all(&bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    Ok(size)
}

pub fn commit(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    publish(state, body, packs::Form::Directory)
}

pub fn commit_zip(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    publish(state, body, packs::Form::Zip)
}

fn publish(state: &HostState, body: &InvokeBody, form: packs::Form) -> Result<Value, String> {
    let handle = handle(body)?;
    // 锁内只标记提交中并取快照，核对、改名与登记都在锁外（P2-23）
    let snapshot = {
        let mut writes = state.pack_writes.lock().unwrap();
        let pending = idle(&mut writes, handle)?;
        pending.busy = true;
        pending.clone()
    };
    let pending = &snapshot;
    let result = (|| {
        let (staging, dir) = check_pending(pending)?;
        let destination = fsguard::open_dir_exact(&pending.destination_root)
            .map_err(|_| "产物目标目录发生变化".to_string())?;
        let name = OsStr::new(&pending.name);
        let output = match form {
            packs::Form::Directory => {
                // Windows 改名时不能持有会阻止删除的源目录句柄。
                drop(dir);
                fsguard::rename_child_new(&staging, &pending.staging_root, name,
                    &destination, &pending.destination_root, name)?;
                name.to_owned()
            }
            packs::Form::Zip => {
                let archive = OsStr::new("story.zip");
                let file = fsguard::open_child(&pending.path, archive)?.ok_or("缺少 ZIP 暂存文件")?;
                if pending.files != 1 || !file.meta.is_file() || fsguard::is_link(&file.meta)
                    || file.meta.len() != pending.bytes {
                    return Err("ZIP 产物须有一个完整的暂存文件".into());
                }
                drop(file);
                let output = OsString::from(format!("{}.zip", pending.name));
                fsguard::rename_child_new(&dir, &pending.path, archive,
                    &destination, &pending.destination_root, &output)?;
                drop(dir);
                // ZIP 已原子发布；空暂存目录若被占用，则交给启动时的既有回收流程。
                if let Err(error) = fsguard::remove_child(&staging, &pending.staging_root, name) {
                    eprintln!("[宿主] ZIP 已写出，暂存目录待回收：{error}");
                }
                output
            }
        };
        let published = fsguard::open_child(&pending.destination_root, &output)?.ok_or(PENDING_CHANGED)?;
        let expected = match form {
            packs::Form::Directory => published.meta.is_dir(),
            packs::Form::Zip => published.meta.is_file() && published.meta.len() == pending.bytes,
        };
        if fsguard::is_link(&published.meta) || !expected {
            drop(published);
            let _ = fsguard::remove_child(&destination, &pending.destination_root, &output);
            return Err(PENDING_CHANGED.into());
        }
        packs::register(state, published.path, form)
    })();
    match result {
        Ok(value) => {
            state.pack_writes.lock().unwrap().remove(handle);
            Ok(value)
        }
        Err(error) => Err(fail(state, handle, error)),
    }
}

pub fn abort(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let handle = handle(body)?;
    // 锁内取出表项，清理在锁外（P2-23）；清理失败即放回，可再次取消重试
    let pending = {
        let mut writes = state.pack_writes.lock().unwrap();
        if !writes.contains_key(handle) {
            return Ok(Value::Null);
        }
        idle(&mut writes, handle)?;
        writes.remove(handle).expect("刚核对过存在")
    };
    if let Err(error) = cleanup(&pending) {
        let mut back = pending;
        back.touched = Instant::now();
        state.pack_writes.lock().unwrap().insert(handle.to_owned(), back);
        return Err(error);
    }
    Ok(Value::Null)
}

/// 启动时列出的暂存残留：持有已核对的暂存根句柄，删除相对它进行。
pub struct Orphans {
    root: Option<(File, PathBuf)>,
    names: Vec<OsString>,
}

impl Orphans {
    pub fn is_empty(&self) -> bool {
        self.names.is_empty()
    }
}

/// 崩溃留下的暂存目录（Q48 修订、Q76）：宿主启动时暂存表必然为空，`packs-staging/` 下的一切都是上次未提交的残留。
/// 启动时同步列出，之后另起线程删除；之后新建的暂存目录不在这份名单里。链接只删链接本身，不跟随。
pub fn orphans(packs_dir: &Path) -> Orphans {
    let none = Orphans {
        root: None,
        names: Vec::new(),
    };
    let Some(parent) = packs_dir.parent() else {
        return none;
    };
    let Ok(parent) = fs::canonicalize(parent) else {
        return none;
    };
    let staging = parent.join("packs-staging");
    if fs::symlink_metadata(&staging).is_err() {
        return none;
    }
    // 暂存根先打开并核对：不是链接、真实路径正是应用数据目录下的 packs-staging。否则本地可写应用数据目录中的
    // 一个 junction／符号链接就能让清理递归删除包目录之外的内容（P1-04）
    let held = match fsguard::open_dir_exact(&staging) {
        Ok(held) => held,
        Err(_) => {
            eprintln!(
                "[宿主] 暂存根目录不是普通目录，跳过残留清理：{}",
                staging.display()
            );
            return none;
        }
    };
    let Ok(read) = fs::read_dir(&staging) else {
        return none;
    };
    let names = read.flatten().map(|item| item.file_name()).collect();
    Orphans {
        root: Some((held, staging)),
        names,
    }
}

pub fn remove_orphans(list: Orphans) {
    let Some((held, staging)) = list.root else {
        return;
    };
    for name in list.names {
        // 逐项按句柄核对（对不上即跳过），再相对暂存根删除
        match fsguard::open_child(&staging, &name) {
            Ok(Some(_)) => (),
            Ok(None) => continue,
            Err(error) => {
                eprintln!("[宿主] 暂存残留核对未通过，跳过：{error}");
                continue;
            }
        }
        if let Err(error) = fsguard::remove_child(&held, &staging, &name) {
            eprintln!(
                "[宿主] 暂存残留清理未成功：{}：{error}",
                staging.join(&name).display()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        state: HostState,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("adv-writer-{}", crate::random_token()));
            fs::create_dir(&root).unwrap();
            let mut state = crate::tests::state();
            state.packs_dir = Some(root.join("packs"));
            Self { root, state }
        }
        fn start(&self) -> String {
            create(&self.state, &InvokeBody::Json(Value::Null))
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned()
        }
        fn listing(&self) -> Value {
            packs::list(&self.state, &InvokeBody::Json(Value::Null)).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let actual = fs::canonicalize(&self.root).unwrap();
            let expected = fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join(self.root.file_name().unwrap());
            assert_eq!(actual, expected);
            assert!(self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("adv-writer-"));
            fs::remove_dir_all(&self.root).unwrap();
        }
    }
    fn body(handle: &str) -> InvokeBody {
        InvokeBody::Json(json!({ "handle": handle }))
    }
    fn write(state: &HostState, handle: &str, path: &str, bytes: &str) -> Result<Value, String> {
        put(
            state,
            &InvokeBody::Json(json!({ "handle": handle, "path": path, "bytes": bytes })),
        )
    }

    #[test]
    fn publishes_only_after_commit_and_can_be_read() {
        let fixture = Fixture::new();
        let handle = fixture.start();
        assert_eq!(fixture.listing(), json!([]));
        write(&fixture.state, &handle, "assets/demo/item.bin", "AAEC/w==").unwrap();
        write(&fixture.state, &handle, "pack.json", "e30=").unwrap();
        assert_eq!(fixture.listing(), json!([]));
        let reference = commit(&fixture.state, &body(&handle)).unwrap();
        assert_eq!(fixture.listing(), json!([reference.clone()]));
        let files =
            packs::files(&fixture.state, &body(reference["handle"].as_str().unwrap())).unwrap();
        assert_eq!(files.as_array().unwrap().len(), 2);
        assert_eq!(
            fs::read(
                fixture
                    .root
                    .join("packs")
                    .join(&handle)
                    .join("assets/demo/item.bin")
            )
            .unwrap(),
            [0, 1, 2, 255]
        );
        assert!(write(&fixture.state, &handle, "after.txt", "").is_err());
        assert!(abort(&fixture.state, &body(&handle)).is_ok());
        assert!(commit(&fixture.state, &body(&handle)).is_err());
        assert!(fixture.root.join("packs").join(&handle).exists());
    }

    #[test]
    fn zip_publish_is_atomic_and_preserves_an_earlier_archive() {
        let fixture = Fixture::new();
        let first = fixture.start();
        write(&fixture.state, &first, "story.zip", "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==").unwrap();
        assert_eq!(fixture.listing(), json!([]));
        let reference = commit_zip(&fixture.state, &body(&first)).unwrap();
        assert_eq!(reference["form"], "zip");
        let file = fixture.root.join("packs").join(reference["name"].as_str().unwrap());
        let original = fs::read(&file).unwrap();
        assert_eq!(original.len(), 22);
        let second = fixture.start();
        write(&fixture.state, &second, "other.bin", "AQ==").unwrap();
        assert!(commit_zip(&fixture.state, &body(&second)).is_err());
        assert_eq!(fixture.listing(), json!([reference]));
        assert_eq!(fs::read(file).unwrap(), original);
        assert!(!fixture.root.join("packs-staging").join(second).exists());
    }

    #[test]
    fn abort_and_write_failure_only_remove_their_own_pending_pack() {
        let fixture = Fixture::new();
        let committed = fixture.start();
        commit(&fixture.state, &body(&committed)).unwrap();
        let other = fixture.start();
        let cancelled = fixture.start();
        abort(&fixture.state, &body(&cancelled)).unwrap();
        let failed = fixture.start();
        write(&fixture.state, &failed, "pack.json", "e30=").unwrap();
        assert!(write(&fixture.state, &failed, "pack.json", "").is_err());
        for name in [&cancelled, &failed] {
            assert!(!fixture.root.join("packs-staging").join(name).exists());
        }
        assert!(fixture.root.join("packs-staging").join(&other).exists());
        assert!(fixture.root.join("packs").join(&committed).exists());
        assert_eq!(fixture.listing().as_array().unwrap().len(), 1);
    }

    #[test]
    fn refuses_existing_commit_destination_even_when_empty() {
        let fixture = Fixture::new();
        let handle = fixture.start();
        let destination = fixture.root.join("packs").join(&handle);
        fs::create_dir(&destination).unwrap();
        assert!(commit(&fixture.state, &body(&handle)).is_err());
        assert!(destination.is_dir());
        assert!(!fixture.root.join("packs-staging").join(&handle).exists());
        let second = fixture.start();
        let destination = fixture.root.join("packs").join(&second);
        fs::create_dir(&destination).unwrap();
        fs::write(destination.join("keep"), b"old").unwrap();
        assert!(commit(&fixture.state, &body(&second)).is_err());
        assert_eq!(fs::read(destination.join("keep")).unwrap(), b"old");
    }

    #[test]
    fn refuses_paths_and_forged_handles() {
        let fixture = Fixture::new();
        for path in [
            "",
            "../outside",
            "/outside",
            "a/../b",
            "a//b",
            "a/./b",
            "a\\b",
            "C:/file",
            "a:stream",
            "a\0b",
        ] {
            let handle = fixture.start();
            assert!(write(&fixture.state, &handle, path, "").is_err(), "{path}");
            assert!(!fixture.root.join("packs-staging").join(handle).exists());
        }
        assert!(write(&fixture.state, "unknown", "file", "").is_err());
        assert!(commit(&fixture.state, &body("unknown")).is_err());
        assert!(abort(&fixture.state, &body("unknown")).is_ok());
        assert_eq!(fixture.listing(), json!([]));
    }

    /// 与前端 isPortablePath 同一规则，各平台都查（P3-06）。
    #[test]
    fn output_paths_have_at_most_256_segments() {
        let deep = |n: usize| (0..n).map(|i| format!("d{i}")).collect::<Vec<_>>().join("/");
        assert!(relative_parts(&deep(limits::PATH_SEGMENTS)).is_ok());
        assert!(relative_parts(&deep(limits::PATH_SEGMENTS + 1)).is_err());
    }

    #[test]
    fn output_names_follow_the_portable_rule_on_every_platform() {
        for path in [
            "pack.json",
            "assets/demo/bg-01.png",
            "a/b.c.d",
            "console/x.txt",
            "COM0.txt",
        ] {
            assert!(relative_parts(path).is_ok(), "{path}");
        }
        for path in [
            "a:b",
            "a/b?",
            "a/<b>",
            "a/b|c",
            "a/b*",
            "a/tab	name",
            "dir./x",
            "x ",
            "CON",
            "con.txt",
            "a/NUL.json",
            "COM1",
            "lpt9.bin",
        ] {
            assert!(relative_parts(path).is_err(), "{path}");
        }
    }

    #[test]
    fn base64_decode_is_strict() {
        for (text, bytes) in [
            ("", b"".as_slice()),
            ("Zg==", b"f"),
            ("Zm8=", b"fo"),
            ("Zm9vYmFy", b"foobar"),
        ] {
            assert_eq!(decode(text).unwrap(), bytes);
        }
        for text in [
            "x", "====", "Zg=A", "Zh==", "Zm9=", "Zg==AAAA", "Zm 8", "Zm8\n",
        ] {
            assert!(decode(text).is_err(), "{text}");
        }
    }

    #[test]
    fn a_pack_being_written_refuses_other_operations_on_it() {
        let fixture = Fixture::new();
        let handle = fixture.start();
        let other = fixture.start();
        fixture
            .state
            .pack_writes
            .lock()
            .unwrap()
            .get_mut(&handle)
            .unwrap()
            .busy = true;
        assert!(write(&fixture.state, &handle, "pack.json", "e30=").is_err());
        assert!(commit(&fixture.state, &body(&handle)).is_err());
        assert!(abort(&fixture.state, &body(&handle)).is_err());
        // 别的产物不受影响；写入中被拒的那次不清理暂存
        write(&fixture.state, &other, "pack.json", "e30=").unwrap();
        assert!(fixture.root.join("packs-staging").join(&handle).exists());
        fixture
            .state
            .pack_writes
            .lock()
            .unwrap()
            .get_mut(&handle)
            .unwrap()
            .busy = false;
        write(&fixture.state, &handle, "pack.json", "e30=").unwrap();
        let pending = fixture
            .state
            .pack_writes
            .lock()
            .unwrap()
            .get(&handle)
            .cloned()
            .unwrap();
        assert_eq!((pending.files, pending.bytes, pending.busy), (1, 2, false));
    }

    #[test]
    fn startup_removes_staging_leftovers_but_not_published_packs() {
        let fixture = Fixture::new();
        let published = fixture.start();
        write(&fixture.state, &published, "pack.json", "e30=").unwrap();
        commit(&fixture.state, &body(&published)).unwrap();
        let left = fixture.start();
        write(&fixture.state, &left, "assets/demo/a.bin", "AAEC").unwrap();
        let staging = fixture.root.join("packs-staging");
        fs::write(staging.join("stray-file"), b"x").unwrap();
        let outside = fixture.root.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"keep").unwrap();
        #[cfg(windows)]
        {
            let win = |p: &Path| p.to_string_lossy().replace('/', "\\");
            assert!(std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(win(&staging.join("link")))
                .arg(win(&outside))
                .output()
                .unwrap()
                .status
                .success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, staging.join("link")).unwrap();
        let list = orphans(fixture.state.packs_dir.as_ref().unwrap());
        assert_eq!(list.names.len(), 3);
        remove_orphans(list);
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
        assert_eq!(
            fs::read(outside.join("keep")).unwrap(),
            b"keep",
            "链接只删链接本身"
        );
        assert!(fixture
            .root
            .join("packs")
            .join(&published)
            .join("pack.json")
            .exists());
    }

    #[cfg(unix)]
    #[test]
    fn startup_does_not_follow_a_symlinked_staging_root() {
        let fixture = Fixture::new();
        let staging = fixture.root.join("packs-staging");
        let outside = fixture.root.join("outside-staging");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"keep").unwrap();
        // 暂存根只在第一次建产物时才建立
        let _ = fs::remove_dir(&staging);
        std::os::unix::fs::symlink(&outside, &staging).unwrap();
        let list = orphans(fixture.state.packs_dir.as_ref().unwrap());
        assert!(list.is_empty());
        remove_orphans(list);
        assert_eq!(fs::read(outside.join("keep")).unwrap(), b"keep");
        fs::remove_file(staging).unwrap();
    }

    /// 建 junction（Windows）或符号链接（unix），不需要管理员权限。
    fn link_dir(link: &Path, target: &Path) {
        #[cfg(windows)]
        {
            let win = |p: &Path| p.to_string_lossy().replace('/', "\\");
            assert!(std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(win(link))
                .arg(win(target))
                .output()
                .unwrap()
                .status
                .success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn startup_does_not_follow_a_junctioned_staging_root() {
        let fixture = Fixture::new();
        let staging = fixture.root.join("packs-staging");
        let outside = fixture.root.join("outside-staging");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"keep").unwrap();
        // 暂存根只在第一次建产物时才建立
        let _ = fs::remove_dir(&staging);
        link_dir(&staging, &outside);
        let list = orphans(fixture.state.packs_dir.as_ref().unwrap());
        assert!(list.is_empty());
        remove_orphans(list);
        assert_eq!(fs::read(outside.join("keep")).unwrap(), b"keep");
        fs::remove_dir(staging).unwrap();
    }

    #[test]
    fn a_staging_directory_replaced_by_a_link_is_neither_published_nor_followed() {
        let fixture = Fixture::new();
        let outside = fixture.root.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"keep").unwrap();
        let handle = fixture.start();
        write(&fixture.state, &handle, "pack.json", "e30=").unwrap();
        let pending = fixture.root.join("packs-staging").join(&handle);
        fs::rename(&pending, fixture.root.join("moved")).unwrap();
        link_dir(&pending, &outside);
        assert!(commit(&fixture.state, &body(&handle)).is_err());
        assert_eq!(fixture.listing(), json!([]), "链接没有被发布");
        assert_eq!(
            fs::read(outside.join("keep")).unwrap(),
            b"keep",
            "清理不跟随链接"
        );
        // 失败的产物不再接受操作；留下的链接由下次启动的残留清理删掉（只删链接本身）
        assert!(commit(&fixture.state, &body(&handle)).is_err());
        let list = orphans(fixture.state.packs_dir.as_ref().unwrap());
        remove_orphans(list);
        assert!(fs::symlink_metadata(&pending).is_err());
        assert_eq!(fs::read(outside.join("keep")).unwrap(), b"keep");
    }

    #[test]
    fn at_most_16_pending_packs_and_idle_ones_are_reclaimed() {
        let fixture = Fixture::new();
        let handles: Vec<String> = (0..limits::STAGING_PACKS).map(|_| fixture.start()).collect();
        assert!(create(&fixture.state, &InvokeBody::Json(Value::Null)).unwrap_err().contains("过多"));
        // 其中一个空闲超过 1 小时：下次建产物时回收，暂存目录一并删除
        // 以将来的时刻驱动回收，不从现在往回减（Instant 不能早于开机时刻）：其余 15 个在那之前刚用过
        let old = &handles[0];
        let later = Instant::now() + limits::STAGING_IDLE + std::time::Duration::from_secs(1);
        let stale = {
            let mut writes = fixture.state.pack_writes.lock().unwrap();
            for h in handles.iter().skip(1) {
                writes.get_mut(h).unwrap().touched = later;
            }
            take_idle_at(&mut writes, later)
        };
        assert_eq!(stale.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), [old.as_str()]);
        discard(stale);
        let fresh = fixture.start();
        assert!(!fixture.state.pack_writes.lock().unwrap().contains_key(old));
        assert!(fs::symlink_metadata(fixture.root.join("packs-staging").join(old)).is_err());
        assert!(write(&fixture.state, old, "pack.json", "e30=").is_err(), "已回收的句柄失效");
        assert!(write(&fixture.state, &fresh, "pack.json", "e30=").is_ok());
        for h in handles.iter().skip(1).chain([&fresh]) {
            abort(&fixture.state, &body(h)).unwrap();
        }
    }

    #[test]
    fn staging_room_counts_written_and_reserved_bytes() {
        let fixture = Fixture::new();
        let a = fixture.start();
        let b = fixture.start();
        {
            let mut writes = fixture.state.pack_writes.lock().unwrap();
            writes.get_mut(&a).unwrap().bytes = 6;
            writes.get_mut(&b).unwrap().reserved = 3;
            assert!(staging_room(&writes, 1, 10).is_ok());
            assert!(staging_room(&writes, 2, 10).is_err());
        }
        abort(&fixture.state, &body(&a)).unwrap();
        abort(&fixture.state, &body(&b)).unwrap();
    }

    #[test]
    fn unsupported_host_cannot_create_a_pack() {
        assert!(create(&crate::tests::state(), &InvokeBody::Json(Value::Null)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn symbolic_link_inside_staging_does_not_redirect_writes_or_cleanup() {
        let fixture = Fixture::new();
        let outside = fixture.root.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"old").unwrap();
        let handle = fixture.start();
        std::os::unix::fs::symlink(
            &outside,
            fixture
                .root
                .join("packs-staging")
                .join(&handle)
                .join("assets"),
        )
        .unwrap();
        assert!(write(&fixture.state, &handle, "assets/new", "").is_err());
        assert!(!outside.join("new").exists());
        assert_eq!(fs::read(outside.join("keep")).unwrap(), b"old");
    }
}
