//! 文件系统所有者查询（设计文稿 TBD 17、附录 D Q29）。
//! Windows：读文件安全描述符里的所有者 SID，再反查账户名；macOS／Linux／Android：取 uid，再反查用户名。
//! 名称查不到时缺省（界面显示「未知」），系统标识仍保留；整个查询失败返回 None。
use serde_json::{json, Value};
use std::path::Path;

pub struct Owner {
    pub kind: &'static str,
    pub id: String,
    pub name: Option<String>,
}

impl Owner {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "kind": self.kind, "id": self.id });
        if let Some(name) = &self.name {
            v["name"] = Value::String(name.clone());
        }
        v
    }
}

#[cfg(windows)]
pub fn owner(path: &Path) -> Option<Owner> {
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
    use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{LookupAccountSidW, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut sid: PSID = null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY：所有输出指针都指向本函数的局部变量；sd 由系统分配，下面用 LocalFree 释放，sid 指向 sd 内部。
    let rc = unsafe {
        GetNamedSecurityInfoW(wide.as_ptr(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &mut sid, null_mut(), null_mut(), null_mut(), &mut sd)
    };
    if rc != ERROR_SUCCESS || sid.is_null() {
        if !sd.is_null() {
            unsafe { LocalFree(sd as _) };
        }
        return None;
    }

    let mut text: *mut u16 = null_mut();
    // SAFETY：sid 来自上面成功的调用；text 由系统分配，用后 LocalFree。
    let id = if unsafe { ConvertSidToStringSidW(sid, &mut text) } != 0 && !text.is_null() {
        let len = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
        let s = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) });
        unsafe { LocalFree(text as _) };
        Some(s)
    } else {
        None
    };

    let (mut name_len, mut domain_len, mut kind) = (0u32, 0u32, 0i32);
    // 第一次调用只取缓冲区长度
    unsafe { LookupAccountSidW(null(), sid, null_mut(), &mut name_len, null_mut(), &mut domain_len, &mut kind) };
    let name = if name_len > 0 {
        let mut n = vec![0u16; name_len as usize];
        let mut d = vec![0u16; domain_len.max(1) as usize];
        let ok = unsafe { LookupAccountSidW(null(), sid, n.as_mut_ptr(), &mut name_len, d.as_mut_ptr(), &mut domain_len, &mut kind) };
        if ok != 0 {
            let n = String::from_utf16_lossy(&n[..name_len as usize]);
            let d = String::from_utf16_lossy(&d[..domain_len as usize]);
            Some(if d.is_empty() { n } else { format!("{d}\\{n}") })
        } else {
            None
        }
    } else {
        None
    };
    unsafe { LocalFree(sd as _) };
    id.map(|id| Owner { kind: "sid", id, name })
}

#[cfg(unix)]
pub fn owner(path: &Path) -> Option<Owner> {
    use std::os::unix::fs::MetadataExt;
    let uid = std::fs::symlink_metadata(path).ok()?.uid();
    Some(Owner { kind: "uid", id: uid.to_string(), name: user_name(uid) })
}

#[cfg(unix)]
fn user_name(uid: u32) -> Option<String> {
    let mut buf = vec![0 as libc::c_char; 16 * 1024];
    // SAFETY：passwd 与缓冲区都是本函数的局部变量，getpwuid_r 只写入它们；result 非空时 pw_name 指向 buf 内的 NUL 结尾串。
    let mut pwd: libc::passwd = unsafe { std::mem::zeroed() };
    let mut result: *mut libc::passwd = std::ptr::null_mut();
    let rc = unsafe { libc::getpwuid_r(uid, &mut pwd, buf.as_mut_ptr(), buf.len(), &mut result) };
    if rc != 0 || result.is_null() || pwd.pw_name.is_null() {
        return None;
    }
    unsafe { std::ffi::CStr::from_ptr(pwd.pw_name) }.to_str().ok().map(str::to_string)
}

#[cfg(not(any(windows, unix)))]
pub fn owner(_path: &Path) -> Option<Owner> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn owner_of_a_fresh_file_is_known() {
        let dir = std::env::temp_dir().join(format!("adv-owner-{}", crate::random_token()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, b"x").unwrap();
        let owner = super::owner(&file).expect("查不到刚创建文件的所有者");
        #[cfg(windows)]
        assert!(owner.id.starts_with("S-1-"), "{}", owner.id);
        #[cfg(unix)]
        assert!(owner.id.parse::<u32>().is_ok());
        assert!(owner.to_json()["kind"].is_string());
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }
}
