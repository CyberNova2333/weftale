// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 信任存储（设计文稿 §16.10 TS1–TS5、TBD 16 I2）：由 Rust 持有，放在应用本地数据目录，原子写入。
//! 只有信任页源的路由可读写（见 routes.rs）；内容格式与网页端相同，由信任页里的同一套逻辑处理。
use crate::{fsguard, HostState};
use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use tauri::ipc::InvokeBody;

/// 信任记录由宿主路由返回给信任页；限制持久化文件大小，避免本地可写文件把 JSON
/// 解析和 IPC 响应变成无界内存分配。
const MAX_STORE_BYTES: u64 = crate::limits::TRUST_STORE_BYTES;

pub fn load(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let Some(file) = &state.trust_file else {
        return Err("取不到应用数据目录".into());
    };
    let _write = state
        .trust_write
        .lock()
        .map_err(|_| "信任存储写入锁不可用".to_string())?;
    read(file)
}

fn read(file: &Path) -> Result<Value, String> {
    match fs::symlink_metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(e) => return Err(e.to_string()),
        Ok(_) => {}
    }
    let mut input = fsguard::no_follow(fs::OpenOptions::new().read(true))
        .open(file)
        .map_err(|e| e.to_string())?;
    fsguard::check_regular(&input)?;
    let mut bytes = Vec::new();
    std::io::Read::by_ref(&mut input)
        .take(MAX_STORE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_STORE_BYTES {
        return Err("信任存储超过大小上限".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "信任存储已损坏".to_string())
}

fn empty_store() -> Value {
    serde_json::json!({"format": 1, "publishers": [], "approvals": {}, "consents": {}, "log": []})
}

pub fn save(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let InvokeBody::Json(v) = body else {
        return Err("信任存储内容须为 JSON".into());
    };
    let Some(data) = v.get("data") else {
        return Err("缺少信任存储内容".into());
    };
    let Some(expected) = v.get("expected") else {
        return Err("缺少信任存储旧快照".into());
    };
    if data.get("format").and_then(Value::as_u64) != Some(1) {
        return Err("信任存储格式不受支持".into());
    }
    let Some(file) = &state.trust_file else {
        return Err("取不到应用数据目录".into());
    };
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // 临时文件写完并刷盘后再原子替换，失败时保留旧记录。并发写入不得共享临时文件。
    let _write = state
        .trust_write
        .lock()
        .map_err(|_| "信任存储写入锁不可用".to_string())?;
    // 同一应用的多个进程也须共用锁；锁文件禁止跟随符号链接并收紧 Unix 权限（M-3）。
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
    let current = read(file)?;
    let current = if current.is_null() {
        empty_store()
    } else {
        current
    };
    if &current != expected {
        return Ok(Value::Bool(false));
    }
    let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_STORE_BYTES {
        return Err("信任存储超过大小上限".into());
    }
    // 每次使用随机的独占临时文件并收紧 Unix 0o600 权限（M-3）；即使应用数据目录中已有恶意链接，也不会被跟随或覆盖。
    let tmp = file.with_extension(format!("json.tmp.{}", crate::random_token()));
    let result = (|| -> std::io::Result<()> {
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
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(Value::Bool(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn oversized_or_linked_store_files_are_refused() {
        let dir = std::env::temp_dir().join(format!("adv-trust-size-{}", crate::random_token()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("trust-store.json");
        // 超过 8 MiB 即拒绝，不整个读入
        fs::write(&file, vec![b' '; MAX_STORE_BYTES as usize + 1]).unwrap();
        assert_eq!(read(&file).unwrap_err(), "信任存储超过大小上限");
        fs::write(&file, "{}").unwrap();
        assert_eq!(read(&file).unwrap(), json!({}));

        // 超过 MAX_STORE_BYTES 的写入直接拒绝，且不覆盖已有有效文件
        let mut state = crate::tests::state();
        state.trust_file = Some(file.clone());
        let oversized = "x".repeat(MAX_STORE_BYTES as usize + 1);
        let err = save(
            &state,
            &InvokeBody::Json(json!({"expected": {}, "data": {"format": 1, "pad": oversized}})),
        )
        .unwrap_err();
        assert_eq!(err, "信任存储超过大小上限");
        assert_eq!(read(&file).unwrap(), json!({}));

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn independent_host_states_cannot_overwrite_the_same_snapshot() {
        let dir = std::env::temp_dir().join(format!("adv-trust-race-{}", crate::random_token()));
        let file = dir.join("trust-store.json");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = (0..2)
            .map(|writer| {
                let mut state = crate::tests::state();
                state.trust_file = Some(file.clone());
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    save(
                        &state,
                        &InvokeBody::Json(json!({
                            "expected": empty_store(), "data": {"format": 1, "writer": writer}
                        })),
                    )
                    .unwrap()
                })
            })
            .collect();
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(
            results.iter().filter(|v| **v == Value::Bool(true)).count(),
            1
        );
        assert_eq!(
            results.iter().filter(|v| **v == Value::Bool(false)).count(),
            1
        );
        assert!(!file.with_extension("json.tmp").exists());
        fs::remove_file(file.with_extension("json.lock")).unwrap();
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn persists_replaces_and_preserves_on_rejected_input() {
        let mut state = crate::tests::state();
        let dir = std::env::temp_dir().join(format!("adv-trust-test-{}", crate::random_token()));
        let file = dir.join("trust-store.json");
        state.trust_file = Some(file.clone());
        let body = |expected, seq| {
            InvokeBody::Json(json!({"expected": expected, "data": {"format": 1, "seq": seq}}))
        };
        let unused = InvokeBody::Json(Value::Null);
        assert_eq!(load(&state, &unused).unwrap(), Value::Null);
        assert_eq!(
            save(&state, &body(empty_store(), 1)).unwrap(),
            Value::Bool(true)
        );
        assert_eq!(
            save(&state, &body(json!({"format": 1, "seq": 1}), 2)).unwrap(),
            Value::Bool(true)
        );
        assert_eq!(
            save(&state, &body(json!({"format": 1, "seq": 1}), 3)).unwrap(),
            Value::Bool(false)
        );
        assert!(save(
            &state,
            &InvokeBody::Json(json!({"expected": {}, "data": {"format": 2}}))
        )
        .is_err());
        assert_eq!(
            load(&state, &unused).unwrap(),
            json!({"format": 1, "seq": 2})
        );
        assert!(!file.with_extension("json.tmp").exists());
        fs::write(&file, "invalid JSON").unwrap();
        assert!(load(&state, &unused).is_err());
        fs::remove_file(file.with_extension("json.lock")).unwrap();
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_lock_and_sets_0600_mode() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!(
            "adv-trust-m3-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("trust-store.json");
        let decoy = dir.join("decoy.txt");
        fs::write(&decoy, "decoy").unwrap();
        let mut state = crate::tests::state();
        state.trust_file = Some(file.clone());
        let payload = InvokeBody::Json(json!({ "data": empty_store(), "expected": empty_store() }));

        // 1. 符号链接 .json.lock 必须被拒
        let lock = file.with_extension("json.lock");
        symlink(&decoy, &lock).unwrap();
        assert!(save(&state, &payload).is_err());
        fs::remove_file(&lock).unwrap();

        // 2. 正常写入后 trust-store.json 权限为 0o600
        assert_eq!(save(&state, &payload).unwrap(), Value::Bool(true));
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        fs::remove_dir_all(&dir).unwrap();
    }
}
