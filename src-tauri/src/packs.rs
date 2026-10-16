//! 外部包来源（设计文稿附录 D Q27、TBD 17，doc-v1.14.0）。
//!
//! - 两种来源：扫描应用数据目录下的 `packs/`；桌面端另有原生文件选择器（Android 选择器给的是 content URI，
//!   Phase 0 如实报不支持）。
//! - **前端只拿不透明句柄，永远不能传入路径**：外壳 realm 里的扩展代码若能传路径，就能借这些路由读任意文件。
//! - 目录形态按文件给出大小、修改时间（UTC 毫秒）与所有者；ZIP 只给外部归档文件的信息，
//!   内部条目的信息由前端 ZIP 读取器从归档本身得出，宿主不冒充。
//! - 符号链接一律不跟随；读取路径须为包内安全相对路径，且解析后仍在包根之内。
use crate::owner::owner;
use crate::HostState;
use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::InvokeBody;

/// 单次范围读取的上限，避免一次请求把大归档整个塞进 JSON。
const MAX_RANGE: u64 = 64 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Form {
    Directory,
    Zip,
}

impl Form {
    fn as_str(self) -> &'static str {
        match self {
            Form::Directory => "directory",
            Form::Zip => "zip",
        }
    }
}

#[derive(Clone)]
pub struct PackEntry {
    pub path: PathBuf,
    pub form: Form,
}

/// 原生文件选择器；由 setup 在桌面端注入，测试与移动端为空。
pub type Picker = Box<dyn Fn(Form) -> Option<PathBuf> + Send + Sync>;

fn params(body: &InvokeBody) -> &Value {
    match body {
        InvokeBody::Json(v) => v,
        InvokeBody::Raw(_) => &Value::Null,
    }
}

fn form_of(path: &Path) -> Option<Form> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() {
        return None;
    }
    if meta.is_dir() {
        Some(Form::Directory)
    } else if meta.is_file() && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip")) {
        Some(Form::Zip)
    } else {
        None
    }
}

/// 登记句柄：同一路径复用同一句柄。
pub(crate) fn register(state: &HostState, path: PathBuf, form: Form) -> Result<Value, String> {
    let path = fs::canonicalize(path).map_err(|error| error.to_string())?;
    let mut handles = state.pack_handles.lock().unwrap();
    let handle = handles
        .iter()
        .find(|(_, e)| e.path == path)
        .map(|(h, _)| h.clone())
        .unwrap_or_else(|| {
            let h = crate::random_token();
            handles.insert(h.clone(), PackEntry { path: path.clone(), form });
            h
        });
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    Ok(json!({ "handle": handle, "form": form.as_str(), "name": name }))
}

fn entry(state: &HostState, body: &InvokeBody, form: Form) -> Result<PackEntry, String> {
    let handle = params(body).get("handle").and_then(Value::as_str).ok_or("缺少包句柄")?;
    let e = state.pack_handles.lock().unwrap().get(handle).cloned().ok_or("包句柄无效")?;
    if e.form != form {
        return Err("包句柄的形态不符".into());
    }
    Ok(e)
}

fn modified_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified().ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

fn source_info(path: &Path, meta: &fs::Metadata) -> Value {
    let mut v = json!({});
    if let Some(ms) = modified_ms(meta) {
        v["modifiedAt"] = json!(ms);
    }
    if let Some(o) = owner(path) {
        v["owner"] = o.to_json();
    }
    v
}

/// host.packs.list：扫描应用数据目录下的 packs/（子目录 = 目录形态，*.zip = ZIP 形态）。
pub fn list(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let Some(dir) = &state.packs_dir else { return Ok(json!([])) };
    let Ok(read) = fs::read_dir(dir) else { return Ok(json!([])) };
    let mut out = Vec::new();
    for item in read.flatten() {
        let path = item.path();
        if let Some(form) = form_of(&path) {
            out.push(register(state, path, form)?);
        }
    }
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(Value::Array(out))
}

/// host.packs.pick：原生文件选择器；用户取消返回 null。
pub fn pick(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let form = match params(body).get("form").and_then(Value::as_str) {
        Some("directory") => Form::Directory,
        Some("zip") => Form::Zip,
        _ => return Err("form 只能是 directory 或 zip".into()),
    };
    let Some(picker) = state.picker.get() else { return Err("本平台不支持原生文件选择".into()) };
    let Some(path) = picker(form) else { return Ok(Value::Null) };
    if form_of(&path) != Some(form) {
        return Err("所选对象与要求的形态不符".into());
    }
    register(state, path, form)
}

/// host.packs.files：目录形态逐文件列出大小、修改时间与所有者。
pub fn files(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let e = entry(state, body, Form::Directory)?;
    let mut out = Vec::new();
    walk(&e.path, &e.path, &mut out)?;
    Ok(Value::Array(out))
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<Value>) -> Result<(), String> {
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let path = item.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            return Err(format!("包内不得含符号链接：{}", path.display()));
        }
        if meta.is_dir() {
            walk(root, &path, out)?;
        } else if meta.is_file() {
            let rel = path.strip_prefix(root).map_err(|e| e.to_string())?;
            let rel = rel.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/");
            let mut v = source_info(&path, &meta);
            v["path"] = json!(rel);
            v["size"] = json!(meta.len());
            out.push(v);
        }
    }
    Ok(())
}

fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || rel.contains('\\') || p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err("包内路径不合法".into());
    }
    let joined = root.join(p);
    let meta = fs::symlink_metadata(&joined).map_err(|_| "包内没有该文件".to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("包内没有该文件".into());
    }
    let canon_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let canon = fs::canonicalize(&joined).map_err(|e| e.to_string())?;
    if !canon.starts_with(&canon_root) {
        return Err("包内路径越出包根".into());
    }
    Ok(joined)
}

/// host.packs.read：目录形态按包内相对路径读取一个文件，内容以 base64 返回。
pub fn read(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let e = entry(state, body, Form::Directory)?;
    let rel = params(body).get("path").and_then(Value::as_str).ok_or("缺少 path")?;
    let bytes = fs::read(safe_join(&e.path, rel)?).map_err(|e| e.to_string())?;
    Ok(json!(base64(&bytes)))
}

/// host.packs.archive：ZIP 形态的外部归档文件信息（大小、修改时间、所有者）。
pub fn archive(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let e = entry(state, body, Form::Zip)?;
    let meta = fs::symlink_metadata(&e.path).map_err(|e| e.to_string())?;
    Ok(json!({ "size": meta.len(), "archive": source_info(&e.path, &meta) }))
}

/// host.packs.range：ZIP 形态按偏移读取一段字节，供前端 ZIP 读取器随机访问。
pub fn range(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let e = entry(state, body, Form::Zip)?;
    let p = params(body);
    let offset = p.get("offset").and_then(Value::as_u64).ok_or("缺少 offset")?;
    let length = p.get("length").and_then(Value::as_u64).ok_or("缺少 length")?;
    if length > MAX_RANGE {
        return Err("单次读取过长".into());
    }
    let mut f = fs::File::open(&e.path).map_err(|e| e.to_string())?;
    let size = f.metadata().map_err(|e| e.to_string())?.len();
    if offset.checked_add(length).is_none_or(|end| end > size) {
        return Err("读取越界".into());
    }
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length as usize];
    f.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(json!(base64(&buf)))
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("adv-packs-{}", crate::random_token()));
        fs::create_dir_all(d.join("packs/demo/code")).unwrap();
        fs::write(d.join("packs/demo/pack.json"), b"{}").unwrap();
        fs::write(d.join("packs/demo/code/index.js"), b"export{}").unwrap();
        fs::write(d.join("packs/b.zip"), b"PK-not-really").unwrap();
        fs::write(d.join("packs/ignored.txt"), b"x").unwrap();
        d
    }

    fn state_with(dir: &Path) -> HostState {
        let mut s = crate::tests::state();
        s.packs_dir = Some(dir.join("packs"));
        s
    }

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn lists_reads_and_refuses_paths() {
        let d = temp();
        let s = state_with(&d);
        let listed = list(&s, &InvokeBody::Json(Value::Null)).unwrap();
        let names: Vec<_> = listed.as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["b.zip", "demo"]);
        let dir_handle = listed[1]["handle"].as_str().unwrap().to_string();
        let zip_handle = listed[0]["handle"].as_str().unwrap().to_string();
        // 同一路径复用句柄
        assert_eq!(list(&s, &InvokeBody::Json(Value::Null)).unwrap()[1]["handle"], json!(dir_handle));

        let listed_files = files(&s, &InvokeBody::Json(json!({ "handle": dir_handle }))).unwrap();
        let mut paths: Vec<_> = listed_files.as_array().unwrap().iter().map(|v| v["path"].as_str().unwrap().to_string()).collect();
        paths.sort();
        assert_eq!(paths, ["code/index.js", "pack.json"]);
        assert!(listed_files[0]["modifiedAt"].is_u64());
        assert!(listed_files[0]["owner"]["id"].is_string());

        let body = |p: &str| InvokeBody::Json(json!({ "handle": dir_handle, "path": p }));
        assert_eq!(read(&s, &body("code/index.js")).unwrap(), json!(base64(b"export{}")));
        for bad in ["../x", "/etc/passwd", "code\\index.js", "./pack.json", "", "code/../pack.json"] {
            assert!(read(&s, &body(bad)).is_err(), "{bad}");
        }
        // 句柄形态不符、伪造句柄
        assert!(read(&s, &InvokeBody::Json(json!({ "handle": zip_handle, "path": "pack.json" }))).is_err());
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": "nope" }))).is_err());

        let info = archive(&s, &InvokeBody::Json(json!({ "handle": zip_handle }))).unwrap();
        assert_eq!(info["size"], json!(13));
        assert!(info["archive"]["modifiedAt"].is_u64());
        let r = |o: u64, l: u64| range(&s, &InvokeBody::Json(json!({ "handle": zip_handle, "offset": o, "length": l })));
        assert_eq!(r(0, 2).unwrap(), json!(base64(b"PK")));
        assert!(r(10, 5).is_err());
        assert!(r(0, MAX_RANGE + 1).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn pick_without_native_picker_is_unsupported() {
        let s = crate::tests::state();
        assert!(pick(&s, &InvokeBody::Json(json!({ "form": "zip" }))).is_err());
        assert!(pick(&s, &InvokeBody::Json(json!({ "form": "other" }))).is_err());
    }
}
