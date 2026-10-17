//! 产物写出路由（设计文稿附录 D Q48，doc-v1.35.0）：`host.packs.create`／`put`／`commit`／`abort`。
//!
//! - 暂存在应用数据目录的 `packs-staging/<随机句柄>/`，与 `packs/` 同卷；未提交的目录不出现在 `packs/` 列表里。
//! - 提交以「目标已存在即失败」的原子改名发布到 `packs/<随机句柄>/`，不覆盖任何已有产物。
//! - 失败或取消只清理本次暂存目录；暂存目录或目标目录被替换（含符号链接）即拒绝操作。
//! - 写出不授予信任、不自动装载；提交后返回普通外部包句柄，交给装载器照常判定。
use crate::{packs, HostState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use tauri::ipc::InvokeBody;

pub struct PendingPack {
    staging_root: PathBuf,
    path: PathBuf,
    destination_root: PathBuf,
    name: String,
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
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("产物目录不存在或为符号链接".into());
    }
    fs::canonicalize(path).map_err(|error| error.to_string())
}

fn check_pending(pending: &PendingPack) -> Result<(), String> {
    if directory(&pending.staging_root, false)? != pending.staging_root
        || directory(&pending.path, false)? != pending.staging_root.join(&pending.name)
    {
        return Err("产物暂存目录发生变化，拒绝操作".into());
    }
    Ok(())
}

fn cleanup(pending: &PendingPack) -> Result<(), String> {
    check_pending(pending)?;
    fs::remove_dir_all(&pending.path).map_err(|error| error.to_string())
}

pub fn create(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let root = state.packs_dir.as_ref().ok_or("本宿主不支持产物写出")?;
    let parent = root.parent().ok_or("产物目录无父目录")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let destination_root = directory(root, true)?;
    let staging_root = directory(&parent.join("packs-staging"), true)?;
    let mut writes = state.pack_writes.lock().unwrap();
    loop {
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
            },
        );
        return Ok(json!(name));
    }
}

fn handle(body: &InvokeBody) -> Result<&str, String> {
    params(body)
        .get("handle")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少产物写出句柄".into())
}

fn fail(writes: &mut HashMap<String, PendingPack>, handle: &str, error: String) -> String {
    match cleanup(writes.get(handle).unwrap()) {
        Ok(()) => {
            writes.remove(handle);
            error
        }
        Err(cleanup_error) => format!("{error}；产物暂存清理未成功：{cleanup_error}"),
    }
}

fn relative_parts(path: &str) -> Result<Vec<&str>, String> {
    let parts: Vec<_> = path.split('/').collect();
    if path.contains(['\\', '\0', ':'])
        || parts
            .iter()
            .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return Err("产物路径必须是包内相对路径".into());
    }
    #[cfg(windows)]
    for part in &parts {
        let stem = part.split('.').next().unwrap().to_ascii_uppercase();
        if part.ends_with([' ', '.'])
            || part.contains(['<', '>', '"', '|', '?', '*'])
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
    let mut writes = state.pack_writes.lock().unwrap();
    let pending = writes.get(handle).ok_or("产物写出句柄无效")?;
    let result = (|| {
        check_pending(pending)?;
        let path = params(body)
            .get("path")
            .and_then(Value::as_str)
            .ok_or("缺少产物路径")?;
        let parts = relative_parts(path)?;
        let bytes = decode(
            params(body)
                .get("bytes")
                .and_then(Value::as_str)
                .ok_or("缺少产物字节")?,
        )?;
        let mut parent = pending.path.clone();
        for part in &parts[..parts.len() - 1] {
            parent = directory(&parent.join(part), true)?;
            if !parent.starts_with(&pending.path) {
                return Err("产物路径越出暂存目录".into());
            }
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(parent.join(parts.last().unwrap()))
            .map_err(|error| error.to_string())?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        Ok(Value::Null)
    })();
    result.map_err(|error| fail(&mut writes, handle, error))
}

fn rename_new(source: &Path, destination: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let source: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<_> = destination
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                0,
            )
        } != 0
        {
            return Ok(());
        }
    }
    #[cfg(unix)]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let source =
            CString::new(source.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
        let destination =
            CString::new(destination.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
        #[cfg(any(target_os = "linux", target_os = "android"))]
        let result = unsafe {
            libc::syscall(
                libc::SYS_renameat2,
                libc::AT_FDCWD,
                source.as_ptr(),
                libc::AT_FDCWD,
                destination.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        let result =
            unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(not(any(
            target_os = "linux",
            target_os = "android",
            target_os = "macos",
            target_os = "ios"
        )))]
        return Err("本平台不支持不覆盖目标的原子提交".into());
        #[cfg(any(
            target_os = "linux",
            target_os = "android",
            target_os = "macos",
            target_os = "ios"
        ))]
        if result == 0 {
            return Ok(());
        }
    }
    Err(std::io::Error::last_os_error().to_string())
}

pub fn commit(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let handle = handle(body)?;
    let mut writes = state.pack_writes.lock().unwrap();
    let pending = writes.get(handle).ok_or("产物写出句柄无效")?;
    let result = (|| {
        check_pending(pending)?;
        if directory(&pending.destination_root, false)? != pending.destination_root {
            return Err("产物目标目录发生变化".into());
        }
        let destination = pending.destination_root.join(&pending.name);
        rename_new(&pending.path, &destination)?;
        packs::register(state, destination, packs::Form::Directory)
    })();
    match result {
        Ok(value) => {
            writes.remove(handle);
            Ok(value)
        }
        Err(error) => Err(fail(&mut writes, handle, error)),
    }
}

pub fn abort(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let handle = handle(body)?;
    let mut writes = state.pack_writes.lock().unwrap();
    let Some(pending) = writes.get(handle) else {
        return Ok(Value::Null);
    };
    cleanup(pending)?;
    writes.remove(handle);
    Ok(Value::Null)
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
