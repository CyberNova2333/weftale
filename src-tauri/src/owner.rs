// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 文件系统所有者查询（设计文稿 TBD 17、附录 D Q29）。
//! Windows：读文件安全描述符里的所有者 SID，再反查账户名；macOS／Linux／Android：取 uid，再反查用户名。
//! 名称查不到时缺省（界面显示「未知」），系统标识仍保留；整个查询失败返回 None。
//! 只从已核对的句柄查（复核审计报告 P1-04），不按路径重新解析；同一次列举里账户名按标识缓存，不逐个文件反查。
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{File, Metadata};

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

/// 一次列举内共用的查询：账户名按系统标识缓存。
#[derive(Default)]
pub struct Owners {
    names: HashMap<String, Option<String>>,
}

impl Owners {
    /// 句柄所指对象的所有者；`meta` 为同一句柄的元数据。
    pub fn of(&mut self, file: &File, meta: &Metadata) -> Option<Owner> {
        #[cfg(windows)]
        {
            let _ = meta;
            let (id, sid) = windows::owner_sid(file)?;
            let name = self.names.entry(id.clone()).or_insert_with(|| windows::account_name(&sid)).clone();
            Some(Owner { kind: "sid", id, name })
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let _ = file;
            let uid = meta.uid();
            let id = uid.to_string();
            let name = self.names.entry(id.clone()).or_insert_with(|| user_name(uid)).clone();
            Some(Owner { kind: "uid", id, name })
        }
        #[cfg(not(any(windows, unix)))]
        {
            let _ = (file, meta, &mut self.names);
            None
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::fs::File;
    use std::os::windows::io::AsRawHandle;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
    use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, GetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{CopySid, GetLengthSid, LookupAccountSidW, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID};

    /// 所有者 SID 的字符串形式与一份 SID 副本（供反查账户名）。句柄须带 READ_CONTROL 权限。
    pub fn owner_sid(file: &File) -> Option<(String, Vec<u8>)> {
        let mut sid: PSID = null_mut();
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY：所有输出指针都指向本函数的局部变量；sd 由系统分配，下面用 LocalFree 释放，sid 指向 sd 内部。
        let rc = unsafe {
            GetSecurityInfo(file.as_raw_handle() as _, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, &mut sid, null_mut(), null_mut(), null_mut(), &mut sd)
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
        // SID 在 sd 内部：释放 sd 之前复制一份
        let length = unsafe { GetLengthSid(sid) };
        let mut copy = vec![0u8; length as usize];
        let copied = unsafe { CopySid(length, copy.as_mut_ptr() as PSID, sid) } != 0;
        unsafe { LocalFree(sd as _) };
        Some((id?, if copied { copy } else { Vec::new() }))
    }

    /// 由 SID 反查「域\账户」；查不到返回 None。
    pub fn account_name(sid: &[u8]) -> Option<String> {
        if sid.is_empty() {
            return None;
        }
        let sid = sid.as_ptr() as PSID;
        let (mut name_len, mut domain_len, mut kind) = (0u32, 0u32, 0i32);
        // 第一次调用只取缓冲区长度
        unsafe { LookupAccountSidW(null(), sid, null_mut(), &mut name_len, null_mut(), &mut domain_len, &mut kind) };
        if name_len == 0 {
            return None;
        }
        let mut n = vec![0u16; name_len as usize];
        let mut d = vec![0u16; domain_len.max(1) as usize];
        let ok = unsafe { LookupAccountSidW(null(), sid, n.as_mut_ptr(), &mut name_len, d.as_mut_ptr(), &mut domain_len, &mut kind) };
        if ok == 0 {
            return None;
        }
        let n = String::from_utf16_lossy(&n[..name_len as usize]);
        let d = String::from_utf16_lossy(&d[..domain_len as usize]);
        Some(if d.is_empty() { n } else { format!("{d}\\{n}") })
    }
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

#[cfg(test)]
mod tests {
    #[test]
    fn owner_of_a_fresh_file_is_known() {
        let dir = std::env::temp_dir().join(format!("adv-owner-{}", crate::random_token()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, b"x").unwrap();
        let root = std::fs::canonicalize(&dir).unwrap();
        let child = crate::fsguard::open_child(&root, std::ffi::OsStr::new("a.txt")).unwrap().unwrap();
        let mut owners = super::Owners::default();
        let owner = owners.of(&child.file, &child.meta).expect("查不到刚创建文件的所有者");
        #[cfg(windows)]
        assert!(owner.id.starts_with("S-1-"), "{}", owner.id);
        #[cfg(unix)]
        assert!(owner.id.parse::<u32>().is_ok());
        assert!(owner.to_json()["kind"].is_string());
        // 同一标识第二次查询走缓存，结果相同
        let again = owners.of(&child.file, &child.meta).unwrap();
        assert_eq!((again.id, again.name), (owner.id, owner.name));
        drop(child);
        std::fs::remove_file(&file).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }
}
