//! 按句柄核对的文件打开（漏洞审计报告 P1-04／P2-18）。
//!
//! 「先检查路径、再按路径重开」之间，路径中的任何一级都可能被换成符号链接或 junction。这里改为先打开
//! （最后一段不跟随链接），再由句柄取出真实路径核对；核对通过后只经这个句柄读写，不再按路径重开。
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

/// 最后一段不跟随链接：Windows 打开重解析点本身，unix 用 O_NOFOLLOW。
pub fn no_follow(options: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    options
}

/// 句柄所指对象的真实路径（与 `fs::canonicalize` 同一写法，可直接比较）。
pub fn real_path(file: &File) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED, VOLUME_NAME_DOS};
        let handle = file.as_raw_handle();
        let mut buf = vec![0u16; 512];
        loop {
            let n = unsafe { GetFinalPathNameByHandleW(handle as _, buf.as_mut_ptr(), buf.len() as u32, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) } as usize;
            if n == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            if n < buf.len() {
                return Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])));
            }
            buf.resize(n + 1, 0);
        }
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        use std::os::fd::AsRawFd;
        std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).map_err(|e| e.to_string())
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let mut buf = vec![0u8; libc::PATH_MAX as usize];
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) } == -1 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
        Ok(PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..end])))
    }
}

/// 打开一个已存在的普通文件读取：最后一段不跟随链接，真实路径须在 `root`（已 canonicalize）之内。
pub fn open_file_within(root: &Path, path: &Path) -> Result<File, String> {
    let file = no_follow(OpenOptions::new().read(true)).open(path).map_err(|_| "包内没有该文件".to_string())?;
    check_regular(&file)?;
    if !real_path(&file)?.starts_with(root) {
        return Err("包内路径越出包根".into());
    }
    Ok(file)
}

/// 打开一个已登记的文件本身（ZIP 归档）：真实路径须与登记时完全一致。
pub fn open_exact(path: &Path) -> Result<File, String> {
    let file = no_follow(OpenOptions::new().read(true)).open(path).map_err(|e| e.to_string())?;
    check_regular(&file)?;
    if real_path(&file)? != path {
        return Err("归档文件发生变化".into());
    }
    Ok(file)
}

pub fn check_regular(file: &File) -> Result<(), String> {
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("目标不是普通文件".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn real_path_matches_canonicalize() {
        let dir = std::env::temp_dir().join(format!("adv-fsguard-{}", crate::random_token()));
        fs::create_dir_all(dir.join("a")).unwrap();
        fs::write(dir.join("a/f.txt"), b"x").unwrap();
        let root = fs::canonicalize(&dir).unwrap();
        let file = open_file_within(&root, &root.join("a/f.txt")).unwrap();
        assert_eq!(real_path(&file).unwrap(), fs::canonicalize(dir.join("a/f.txt")).unwrap());
        assert!(open_file_within(&root.join("a"), &root.join("a/f.txt")).is_ok());
        assert!(open_file_within(&root.join("b"), &root.join("a/f.txt")).is_err());
        assert!(open_file_within(&root, &root.join("a")).is_err(), "目录不是普通文件");
        assert!(open_exact(&root.join("a/f.txt")).is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let dir = std::env::temp_dir().join(format!("adv-fsguard-{}", crate::random_token()));
        fs::create_dir_all(dir.join("root")).unwrap();
        fs::write(dir.join("secret"), b"s").unwrap();
        std::os::unix::fs::symlink(dir.join("secret"), dir.join("root/link")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("root/up")).unwrap();
        let root = fs::canonicalize(dir.join("root")).unwrap();
        assert!(open_file_within(&root, &root.join("link")).is_err(), "最后一段是链接");
        assert!(open_file_within(&root, &root.join("up/secret")).is_err(), "中间一级是链接，真实路径在根外");
        fs::remove_dir_all(&dir).unwrap();
    }
}
