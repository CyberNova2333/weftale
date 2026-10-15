//! 信任存储（设计文稿 §16.10 TS1–TS5、TBD 16 I2）：由 Rust 持有，放在应用本地数据目录，原子写入。
//! 只有信任页源的路由可读写（见 routes.rs）；内容格式与网页端相同，由信任页里的同一套逻辑处理。
use crate::HostState;
use serde_json::Value;
use std::fs;
use std::io::Write;
use tauri::ipc::InvokeBody;

pub fn load(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let Some(file) = &state.trust_file else {
        return Err("取不到应用数据目录".into());
    };
    let _write = state
        .trust_write
        .lock()
        .map_err(|_| "信任存储写入锁不可用".to_string())?;
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "信任存储已损坏".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(e.to_string()),
    }
}

pub fn save(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let InvokeBody::Json(v) = body else {
        return Err("信任存储内容须为 JSON".into());
    };
    if v.get("format").and_then(Value::as_u64) != Some(1) {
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
    let bytes = serde_json::to_vec(v).map_err(|e| e.to_string())?;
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
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn persists_replaces_and_preserves_on_rejected_input() {
        let mut state = crate::tests::state();
        let dir = std::env::temp_dir().join(format!("adv-trust-test-{}", crate::random_token()));
        let file = dir.join("trust-store.json");
        state.trust_file = Some(file.clone());
        let body = |seq| InvokeBody::Json(json!({"format": 1, "seq": seq}));
        assert_eq!(load(&state, &body(0)).unwrap(), Value::Null);
        save(&state, &body(1)).unwrap();
        save(&state, &body(2)).unwrap();
        assert!(save(&state, &InvokeBody::Json(json!({"format": 2}))).is_err());
        assert_eq!(
            load(&state, &body(0)).unwrap(),
            json!({"format": 1, "seq": 2})
        );
        assert!(!file.with_extension("json.tmp").exists());
        fs::write(&file, "invalid JSON").unwrap();
        assert!(load(&state, &body(0)).is_err());
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
