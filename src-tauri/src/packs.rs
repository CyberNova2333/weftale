// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 外部包来源（设计文稿附录 D Q27、TBD 17，doc-v1.14.0）。
//!
//! - 两种来源：扫描应用数据目录下的 `packs/`；桌面端另有原生文件选择器（Android 选择器给的是 content URI，
//!   Phase 0 如实报不支持）。
//! - **前端只拿不透明句柄，永远不能传入路径**：外壳 realm 里的扩展代码若能传路径，就能借这些路由读任意文件。
//! - 目录形态按文件给出大小、修改时间（UTC 毫秒）与所有者；ZIP 只给外部归档文件的信息，
//!   内部条目的信息由前端 ZIP 读取器从归档本身得出，宿主不冒充。
//! - 符号链接一律不跟随；读取路径须为包内安全相对路径，且解析后仍在包根之内。
//! - 读取先打开、再由句柄核对真实路径仍在登记时的包根内，之后只经该句柄读（漏洞审计报告 P1-04）；
//!   列举与读取按 TBD 15 的单元包预算设限，超出即停（P2-08）。
//! - 列举（包列表、目录形态的文件表）的每一项都先打开、再按句柄核对真实路径，形态、大小、修改时间与所有者
//!   都取自该句柄；目录另行计数，到第 100,001 个即报超限（复核审计报告 P1-04，设计文稿附录 D Q79）。
use crate::owner::Owners;
use crate::{fsguard, limits, HostState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};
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

/// 宿主发出的包句柄（漏洞审计报告 P2-13）：句柄 → 条目，另按路径反查，同一路径复用同一句柄、登记不再线性扫描。
/// 每个句柄记下最后一次使用的时刻，24 小时未用即在下次登记时回收（设计文稿附录 D Q81）。
#[derive(Default)]
pub struct Handles {
    by_handle: HashMap<String, PackEntry>,
    by_path: HashMap<PathBuf, String>,
    used: HashMap<String, Instant>,
}

impl Handles {
    fn sweep(&mut self) {
        self.sweep_at(Instant::now())
    }

    /// 以 now 为当前时刻回收：测试用将来的时刻驱动，不从现在往回减（Instant 不能早于开机时刻）。
    fn sweep_at(&mut self, now: Instant) {
        let stale: Vec<String> =
            self.used.iter().filter(|(_, at)| now.saturating_duration_since(**at) >= limits::HANDLE_IDLE).map(|(h, _)| h.clone()).collect();
        for h in stale {
            self.used.remove(&h);
            if let Some(entry) = self.by_handle.remove(&h) {
                self.by_path.remove(&entry.path);
            }
        }
    }
}

/// 原生文件选择器；由 setup 在桌面端注入，测试与移动端为空。
pub type Picker = Box<dyn Fn(Form) -> Option<PathBuf> + Send + Sync>;

fn params(body: &InvokeBody) -> &Value {
    match body {
        InvokeBody::Json(v) => v,
        InvokeBody::Raw(_) => &Value::Null,
    }
}

/// 已按句柄核对的条目是哪种形态：链接一律不算。
fn form_of(child: &fsguard::Child) -> Option<Form> {
    if fsguard::is_link(&child.meta) {
        None
    } else if child.meta.is_dir() {
        Some(Form::Directory)
    } else if child.meta.is_file()
        && child
            .path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
    {
        Some(Form::Zip)
    } else {
        None
    }
}

/// 登记句柄：同一路径复用同一句柄。`path` 须是已按句柄核对过的真实路径，这里不再按路径重新解析（P1-04）。
pub(crate) fn register(state: &HostState, path: PathBuf, form: Form) -> Result<Value, String> {
    let mut handles = state.pack_handles.lock().unwrap();
    handles.sweep();
    // 同一路径的形态可能在两次扫描之间发生变化（例如目录被替换成同名 `.zip` 文件）。
    // 不能复用旧句柄，否则返回给前端的新 form 与 by_handle 中的旧 form 不一致，后续所有
    // 形态限定路由都会把这个刚发现的包拒绝掉。形态变化时撤销旧句柄并建立新句柄。
    let handle = match handles.by_path.get(&path).cloned() {
        Some(h)
            if handles
                .by_handle
                .get(&h)
                .is_some_and(|entry| entry.form == form) =>
        {
            h
        }
        Some(h) => {
            handles.by_path.remove(&path);
            handles.by_handle.remove(&h);
            handles.used.remove(&h);
            let h = crate::random_token();
            handles.by_handle.insert(
                h.clone(),
                PackEntry {
                    path: path.clone(),
                    form,
                },
            );
            handles.by_path.insert(path.clone(), h.clone());
            h
        }
        None => {
            let h = crate::random_token();
            handles.by_handle.insert(
                h.clone(),
                PackEntry {
                    path: path.clone(),
                    form,
                },
            );
            handles.by_path.insert(path.clone(), h.clone());
            h
        }
    };
    handles.used.insert(handle.clone(), Instant::now());
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(json!({ "handle": handle, "form": form.as_str(), "name": name }))
}

fn entry(state: &HostState, body: &InvokeBody, form: Form) -> Result<PackEntry, String> {
    let handle = params(body)
        .get("handle")
        .and_then(Value::as_str)
        .ok_or("缺少包句柄")?;
    let e = {
        let mut handles = state.pack_handles.lock().unwrap();
        let e = handles.by_handle.get(handle).cloned().ok_or("包句柄无效")?;
        handles.used.insert(handle.to_owned(), Instant::now());
        e
    };
    if e.form != form {
        return Err("包句柄的形态不符".into());
    }
    Ok(e)
}

fn modified_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// 来源信息取自已核对的句柄。
fn source_info(file: &fs::File, meta: &fs::Metadata, owners: &mut Owners) -> Value {
    let mut v = json!({});
    if let Some(ms) = modified_ms(meta) {
        v["modifiedAt"] = json!(ms);
    }
    if let Some(o) = owners.of(file, meta) {
        v["owner"] = o.to_json();
    }
    v
}

/// host.packs.list：扫描应用数据目录下的 packs/（子目录 = 目录形态，*.zip = ZIP 形态）。
pub fn list(state: &HostState, _body: &InvokeBody) -> Result<Value, String> {
    let Some(dir) = &state.packs_dir else {
        return Ok(json!([]));
    };
    // 目录尚未建立即没有包
    if let Err(error) = fs::symlink_metadata(dir) {
        return if error.kind() == std::io::ErrorKind::NotFound {
            Ok(json!([]))
        } else {
            Err(error.to_string())
        };
    }
    // 根目录先打开（不跟随链接）并取真实路径；Windows 上持有期间它不能被改名。每一项再按句柄核对
    // 真实路径正是「根/名称」，不能把应用数据目录外的内容当作包来扫描（P1-04）
    let held = fsguard::open_dir(dir).map_err(|_| fsguard::CHANGED.to_string())?;
    let root = fsguard::real_path(&held)?;
    let mut out = Vec::new();
    for item in fs::read_dir(&root).map_err(|error| error.to_string())? {
        let item = item.map_err(|error| error.to_string())?;
        let Some(child) = fsguard::open_child(&root, &item.file_name())? else {
            continue;
        };
        if child.meta.is_file()
            && child
                .path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("hotfix-") && n.to_ascii_lowercase().ends_with(".zip"))
        {
            continue;
        }
        if let Some(form) = form_of(&child) {
            // 至多 10,000 个包（Q81）：超出即明确报错，不悄悄截断
            if out.len() >= limits::PACK_LIST {
                return Err(format!("包目录中的包超过上限（{}）", limits::PACK_LIST));
            }
            out.push(register(state, child.path, form)?);
        }
    }
    // 列举期间根目录被改名或换掉（unix 上没有句柄固定）：前后真实路径须一致
    if fsguard::real_path(&held)? != root {
        return Err(fsguard::CHANGED.into());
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
    let Some(picker) = state.picker.get() else {
        return Err("本平台不支持原生文件选择".into());
    };
    let Some(path) = picker(form) else {
        return Ok(Value::Null);
    };
    // 所选对象本身按句柄核对（不跟随链接），登记核对后的真实路径
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err("所选对象与要求的形态不符".into());
    };
    let parent = fs::canonicalize(parent).map_err(|error| error.to_string())?;
    let Some(child) = fsguard::open_child(&parent, name)? else {
        return Err("所选对象已不存在".into());
    };
    if form_of(&child) != Some(form) {
        return Err("所选对象与要求的形态不符".into());
    }
    register(state, child.path, form)
}

/// host.packs.files：目录形态逐文件列出大小、修改时间与所有者。
pub fn files(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let e = entry(state, body, Form::Directory)?;
    Ok(Value::Array(walk(&e.path)?))
}

/// 逐层列出包内文件（显式栈，不递归）。每一级目录先打开并核对真实路径（包根即登记时的真实路径，
/// 被换成链接或移走即按变化处理），每一项再按句柄核对后取元数据（P1-04）。
/// 文件数超出 TBD 15 上限即停：多列出的那一个足以让前端按预算拒绝，不必把超大目录走完（P2-08、Q77）；
/// 目录另行计数，超出即以 [`limits::DIRECTORY_LIMIT`] 报错，前端按原样识别为超出预算（Q79）。
/// 不按字节截止，大小照实列出（Q80）：同一路由也服务翻译输入目录，其总量按作业输入预算判定（至多 8 GiB）；
/// 单元包由前端按 TBD 15 拒绝，超过 256 MiB 的单个文件到 host.packs.read 时才拒绝。
fn walk(root: &Path) -> Result<Vec<Value>, String> {
    walk_within(
        root,
        Limits {
            files: limits::FILE_COUNT,
            dirs: limits::DIR_COUNT,
        },
    )
}

struct Limits {
    files: usize,
    dirs: usize,
}

fn walk_within(root: &Path, limit: Limits) -> Result<Vec<Value>, String> {
    let mut owners = Owners::default();
    let mut out = Vec::new();
    let mut seen_dirs = 0usize;
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        let held = fsguard::open_dir_exact(&dir).map_err(|_| fsguard::CHANGED.to_string())?;
        for item in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let Some(child) = fsguard::open_child(&dir, &item.file_name())? else {
                continue;
            };
            if fsguard::is_link(&child.meta) {
                return Err(format!("包内不得含符号链接：{}", child.path.display()));
            }
            if child.meta.is_dir() {
                seen_dirs += 1;
                if seen_dirs > limit.dirs {
                    return Err(limits::DIRECTORY_LIMIT.into());
                }
                dirs.push(child.path);
            } else if child.meta.is_file() {
                let rel = child.path.strip_prefix(root).map_err(|e| e.to_string())?;
                let rel = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("/");
                let size = child.meta.len();
                let mut v = source_info(&child.file, &child.meta, &mut owners);
                v["path"] = json!(rel);
                v["size"] = json!(size);
                out.push(v);
                if out.len() > limit.files {
                    return Ok(out);
                }
            }
        }
        // unix 上目录在列举期间被改名或换掉：前后真实路径须一致
        if fsguard::real_path(&held)? != dir {
            return Err(fsguard::CHANGED.into());
        }
    }
    Ok(out)
}

/// 包内相对路径只做形状检查；是否真在包内由打开后的句柄核对。
fn check_relative(rel: &str) -> Result<&Path, String> {
    let p = Path::new(rel);
    if rel.is_empty()
        || rel.contains('\\')
        || p.components().count() > limits::PATH_SEGMENTS
        || p.components().any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("包内路径不合法".into());
    }
    Ok(p)
}

/// host.packs.read：目录形态按包内相对路径分块读取一个文件，返回 `{ size, bytes }`（bytes 为这一块的 base64）。
/// 先打开（最后一段不跟随链接），再由句柄核对真实路径仍在包根内，之后只经该句柄读；单文件超过 TBD 15 上限即拒。
/// 每块至多 MAX_RANGE（64 MiB，与 ZIP 范围读取相同，设计文稿附录 D Q81），整文件、base64 与 JSON 不会同时整份留在宿主里。
pub fn read(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let e = entry(state, body, Form::Directory)?;
    let p = params(body);
    let rel = p.get("path").and_then(Value::as_str).ok_or("缺少 path")?;
    let offset = p.get("offset").and_then(Value::as_u64).unwrap_or(0);
    let length = p.get("length").and_then(Value::as_u64).unwrap_or(MAX_RANGE);
    if length > MAX_RANGE {
        return Err("单次读取过长".into());
    }
    let mut file = fsguard::open_file_within(&e.path, &e.path.join(check_relative(rel)?))?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size > limits::FILE_BYTES {
        return Err("单个文件超出上限".into());
    }
    if offset > size {
        return Err("读取越界".into());
    }
    let take = length.min(size - offset);
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::with_capacity(take as usize);
    file.take(take).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if (bytes.len() as u64) != take {
        return Err("文件在读取期间发生变化".into());
    }
    Ok(json!({ "size": size, "bytes": base64(&bytes) }))
}

/// host.packs.archive：ZIP 形态的外部归档文件信息（大小、修改时间、所有者）。
pub fn archive(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    let e = entry(state, body, Form::Zip)?;
    // 与 range() 使用同一份句柄核验：登记后的 ZIP 若被替换成链接或其他路径对象，
    // 不能先把其元数据交给前端，再让后续随机读取看到另一份文件。
    let file = fsguard::open_exact(&e.path)?;
    let meta = file.metadata().map_err(|error| error.to_string())?;
    Ok(json!({ "size": meta.len(), "archive": source_info(&file, &meta, &mut Owners::default()) }))
}

/// host.packs.range：ZIP 形态按偏移读取一段字节，供前端 ZIP 读取器随机访问。
pub fn range(state: &HostState, body: &InvokeBody) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let e = entry(state, body, Form::Zip)?;
    let p = params(body);
    let offset = p
        .get("offset")
        .and_then(Value::as_u64)
        .ok_or("缺少 offset")?;
    let length = p
        .get("length")
        .and_then(Value::as_u64)
        .ok_or("缺少 length")?;
    if length > MAX_RANGE {
        return Err("单次读取过长".into());
    }
    // 归档文件本身同样先打开、再核对真实路径与登记时一致（P1-04）
    let mut f = fsguard::open_exact(&e.path)?;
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
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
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
        let names: Vec<_> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["b.zip", "demo"]);
        let dir_handle = listed[1]["handle"].as_str().unwrap().to_string();
        let zip_handle = listed[0]["handle"].as_str().unwrap().to_string();
        // 同一路径复用句柄
        assert_eq!(
            list(&s, &InvokeBody::Json(Value::Null)).unwrap()[1]["handle"],
            json!(dir_handle)
        );

        let listed_files = files(&s, &InvokeBody::Json(json!({ "handle": dir_handle }))).unwrap();
        let mut paths: Vec<_> = listed_files
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["path"].as_str().unwrap().to_string())
            .collect();
        paths.sort();
        assert_eq!(paths, ["code/index.js", "pack.json"]);
        assert!(listed_files[0]["modifiedAt"].is_u64());
        assert!(listed_files[0]["owner"]["id"].is_string());

        let body = |p: &str| InvokeBody::Json(json!({ "handle": dir_handle, "path": p }));
        assert_eq!(
            read(&s, &body("code/index.js")).unwrap(),
            json!({ "size": 8, "bytes": base64(b"export{}") })
        );
        // 分块：偏移与长度
        let chunk = |o: u64, l: u64| read(&s, &InvokeBody::Json(json!({ "handle": dir_handle, "path": "code/index.js", "offset": o, "length": l })));
        assert_eq!(chunk(2, 3).unwrap(), json!({ "size": 8, "bytes": base64(b"por") }));
        assert_eq!(chunk(6, 100).unwrap(), json!({ "size": 8, "bytes": base64(b"{}") }));
        assert_eq!(chunk(8, 1).unwrap(), json!({ "size": 8, "bytes": "" }));
        assert!(chunk(9, 1).is_err(), "越界");
        assert!(chunk(0, MAX_RANGE + 1).is_err(), "单块过长");
        for bad in [
            "../x",
            "/etc/passwd",
            "code\\index.js",
            "./pack.json",
            "",
            "code/../pack.json",
        ] {
            assert!(read(&s, &body(bad)).is_err(), "{bad}");
        }
        // 句柄形态不符、伪造句柄
        assert!(read(
            &s,
            &InvokeBody::Json(json!({ "handle": zip_handle, "path": "pack.json" }))
        )
        .is_err());
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": "nope" }))).is_err());

        let info = archive(&s, &InvokeBody::Json(json!({ "handle": zip_handle }))).unwrap();
        assert_eq!(info["size"], json!(13));
        assert!(info["archive"]["modifiedAt"].is_u64());
        let r = |o: u64, l: u64| {
            range(
                &s,
                &InvokeBody::Json(json!({ "handle": zip_handle, "offset": o, "length": l })),
            )
        };
        assert_eq!(r(0, 2).unwrap(), json!(base64(b"PK")));
        assert!(r(10, 5).is_err());
        assert!(r(0, MAX_RANGE + 1).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    /// 用 junction 模拟「检查之后把包内一级目录或包根换成链接」（P1-04）：不需要管理员权限。
    #[cfg(windows)]
    #[test]
    fn junctions_inside_or_replacing_the_pack_cannot_redirect_reads() {
        let d = temp();
        fs::create_dir_all(d.join("outside")).unwrap();
        fs::write(d.join("outside/secret.txt"), b"secret").unwrap();
        let junction = |link: &Path, target: &Path| {
            // mklink 不认正斜杠
            let win = |p: &Path| p.to_string_lossy().replace('/', "\\");
            let ok = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(win(link))
                .arg(win(target))
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "mklink /J 失败");
        };
        let s = state_with(&d);
        let listed = list(&s, &InvokeBody::Json(Value::Null)).unwrap();
        let handle = listed[1]["handle"].as_str().unwrap().to_string();
        let body = |p: &str| InvokeBody::Json(json!({ "handle": handle, "path": p }));
        // 包内某一级换成指向包外的 junction：真实路径在包根外，拒绝
        junction(&d.join("packs/demo/up"), &d.join("outside"));
        assert!(read(&s, &body("up/secret.txt")).is_err());
        assert!(
            files(&s, &InvokeBody::Json(json!({ "handle": handle }))).is_err(),
            "列举遇到链接即拒"
        );
        fs::remove_dir(d.join("packs/demo/up")).unwrap();
        assert_eq!(
            read(&s, &body("code/index.js")).unwrap(),
            json!({ "size": 8, "bytes": base64(b"export{}") })
        );
        // 包根本身换成 junction：读取与列举都拒绝，不跟着走
        fs::rename(d.join("packs/demo"), d.join("packs/demo-moved")).unwrap();
        fs::create_dir_all(d.join("outside/code")).unwrap();
        fs::write(d.join("outside/code/index.js"), b"stolen").unwrap();
        junction(&d.join("packs/demo"), &d.join("outside"));
        assert!(read(&s, &body("code/index.js")).is_err());
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": handle }))).is_err());
        fs::remove_dir(d.join("packs/demo")).unwrap();
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn listing_stops_after_the_file_count_budget_and_reports_real_errors() {
        let s = crate::tests::state();
        let mut s = s;
        let d = std::env::temp_dir().join(format!("adv-packs-{}", crate::random_token()));
        s.packs_dir = Some(d.join("missing"));
        assert_eq!(
            list(&s, &InvokeBody::Json(Value::Null)).unwrap(),
            json!([]),
            "目录尚未建立即没有包"
        );
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("not-a-dir"), b"x").unwrap();
        s.packs_dir = Some(d.join("not-a-dir"));
        assert!(
            list(&s, &InvokeBody::Json(Value::Null)).is_err(),
            "其他错误如实报出"
        );
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn listing_counts_directories_files_and_bytes_separately() {
        let d = temp();
        let root = fs::canonicalize(d.join("packs/demo")).unwrap();
        fs::create_dir_all(root.join("a/b")).unwrap();
        fs::write(root.join("a/b/x.bin"), [0u8; 10]).unwrap();
        let limit = |files, dirs| Limits { files, dirs };
        // code/、a/、a/b/ 三个目录：上限 2 即报目录数超限，说法与前端识别的一致
        assert_eq!(walk_within(&root, limit(100, 2)).unwrap_err(), limits::DIRECTORY_LIMIT);
        let listed = walk_within(&root, limit(100, 3)).unwrap();
        // 不按字节截止：大小照实列出（Q80）
        assert_eq!(listed.len(), 3);
        assert_eq!(listed.iter().map(|v| v["size"].as_u64().unwrap()).sum::<u64>(), 2 + 8 + 10);
        // 文件数超出即停，多列出的那一项让前端按预算拒绝
        assert_eq!(walk_within(&root, limit(1, 3)).unwrap().len(), 2);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn handles_unused_for_24_hours_are_reclaimed_on_the_next_registration() {
        let d = temp();
        let s = state_with(&d);
        let listed = list(&s, &InvokeBody::Json(Value::Null)).unwrap();
        let old = listed[1]["handle"].as_str().unwrap().to_string();
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": old }))).is_ok());
        // 24 小时之后回收：旧句柄失效，同一路径再登记拿到新句柄
        s.pack_handles.lock().unwrap().sweep_at(Instant::now() + limits::HANDLE_IDLE);
        let again = list(&s, &InvokeBody::Json(Value::Null)).unwrap();
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": old }))).is_err());
        assert_ne!(again[1]["handle"].as_str().unwrap(), old);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn read_paths_have_at_most_256_segments() {
        let deep = |n: usize| (0..n).map(|i| format!("d{i}")).collect::<Vec<_>>().join("/");
        assert!(check_relative(&deep(limits::PATH_SEGMENTS)).is_ok());
        assert!(check_relative(&deep(limits::PATH_SEGMENTS + 1)).is_err());
    }

    #[test]
    fn replacing_a_pack_with_another_form_gets_a_new_handle() {
        let d = temp();
        let s = state_with(&d);
        let path = fs::canonicalize(d.join("packs"))
            .unwrap()
            .join("switch.zip");
        fs::create_dir(&path).unwrap();
        let directory = register(&s, path.clone(), Form::Directory).unwrap();
        let old = directory["handle"].as_str().unwrap().to_owned();

        fs::remove_dir(&path).unwrap();
        fs::write(&path, b"PK").unwrap();
        let zip = register(&s, path.clone(), Form::Zip).unwrap();
        let new = zip["handle"].as_str().unwrap();
        assert_ne!(new, old, "形态变化时不能复用旧句柄");
        assert_eq!(zip["form"], json!("zip"));
        assert!(archive(&s, &InvokeBody::Json(json!({ "handle": new }))).is_ok());
        assert!(files(&s, &InvokeBody::Json(json!({ "handle": old }))).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn list_rejects_a_symlinked_packs_root() {
        let d = temp();
        let outside = d.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.txt"), b"x").unwrap();
        fs::rename(d.join("packs"), d.join("packs-real")).unwrap();
        std::os::unix::fs::symlink(&outside, d.join("packs")).unwrap();
        let state = state_with(&d);
        assert!(list(&state, &InvokeBody::Json(Value::Null)).is_err());
        fs::remove_file(d.join("packs")).unwrap();
        fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn archive_rejects_a_replaced_symlink_before_reporting_metadata() {
        let d = temp();
        let state = state_with(&d);
        let listed = list(&state, &InvokeBody::Json(Value::Null)).unwrap();
        let handle = listed[0]["handle"].as_str().unwrap().to_owned();
        let zip = d.join("packs/b.zip");
        let moved = d.join("packs/b-real.zip");
        fs::rename(&zip, &moved).unwrap();
        std::os::unix::fs::symlink(&moved, &zip).unwrap();
        assert!(archive(&state, &InvokeBody::Json(json!({ "handle": handle }))).is_err());
        fs::remove_file(&zip).unwrap();
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn pick_without_native_picker_is_unsupported() {
        let s = crate::tests::state();
        assert!(pick(&s, &InvokeBody::Json(json!({ "form": "zip" }))).is_err());
        assert!(pick(&s, &InvokeBody::Json(json!({ "form": "other" }))).is_err());
    }
}
