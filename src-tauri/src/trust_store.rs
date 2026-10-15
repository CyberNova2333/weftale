//! 信任存储（设计文稿 §16.10 TS1–TS5、TBD 16 I2）：由 Rust 持有，放在应用本地数据目录，原子写入。
//! 只有信任页源的路由可读写（见 routes.rs）；内容格式与网页端相同，由信任页里的同一套逻辑处理。
use crate::HostState;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::Path;
use tauri::ipc::InvokeBody;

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
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "信任存储已损坏".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(e.to_string()),
    }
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
    let tmp = file.with_extension("json.tmp");
    let _write = state
        .trust_write
        .lock()
        .map_err(|_| "信任存储写入锁不可用".to_string())?;
    // 同一应用的多个进程也须共用锁；锁文件保持不删除，避免进程持有不同文件的锁。
    let lock_file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(file.with_extension("json.lock"))
        .map_err(|e| e.to_string())?;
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
    let result = (|| -> std::io::Result<()> {
        let mut out = fs::File::create(&tmp)?;
        out.write_all(&bytes)?;
        out.sync_all()?;
        drop(out);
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
}
