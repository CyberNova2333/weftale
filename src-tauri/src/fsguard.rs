// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 按句柄核对的文件打开（漏洞审计报告 P1-04／P2-18）。
//!
//! 「先检查路径、再按路径重开」之间，路径中的任何一级都可能被换成符号链接或 junction。这里改为先打开
//! （最后一段不跟随链接），再由句柄取出真实路径核对；核对通过后只经这个句柄读写，不再按路径重开。
//!
//! 列举、删除与改名（复核审计报告 P1-04）：
//! - 目录先以 [`open_dir`] 打开并核对，列举出的每一项再以 [`open_child`] 打开、核对真实路径正是「目录/名称」，
//!   元数据取自该句柄。目录在列举之后被换掉时，换进来的条目对不上，即报「发生变化」，不把别处的名称与元数据交出去。
//! - Windows 上 [`open_dir`] 不给「共享删除」：持有期间该目录及其各级上级都不能被改名（2026-10-17 本机实测，
//!   NTFS 对上级改名报拒绝访问、对目录本身报共享冲突；目录内照常增删），按路径访问它下面的内容不会被换到别处。
//! - unix 没有这种保护：删除与改名改用相对目录句柄的系统调用（`unlinkat`、`renameat2`／`renameatx_np`）。
use std::ffi::OsStr;
use std::fs::{File, Metadata, OpenOptions};
use std::path::{Path, PathBuf};

/// 句柄核对不符时的统一说法：不带条目名称，免得把换进来的别处名称交出去。
pub const CHANGED: &str = "包目录发生变化";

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

/// 元数据所指的是不是链接：符号链接，Windows 上还包括 junction 等一切重解析点。
pub fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

/// 打开一个已存在的目录：最后一段不跟随链接，句柄须是目录、不是链接。Windows 上不给「共享删除」，
/// 持有期间该目录及其上级都不能被改名（见模块说明）。
pub fn open_dir(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE};
        options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if is_link(&meta) || !meta.is_dir() {
        return Err("目标不是普通目录".into());
    }
    Ok(file)
}

/// 打开并核对一个目录：真实路径须与 `expected`（已 canonicalize）完全一致。
pub fn open_dir_exact(expected: &Path) -> Result<File, String> {
    let file = open_dir(expected)?;
    if real_path(&file)? != expected {
        return Err(CHANGED.into());
    }
    Ok(file)
}

/// 只为取元数据打开一个条目（不读内容），最后一段不跟随链接：链接打开的是链接本身。
/// Linux／Android 用 O_PATH，不会触发设备文件之类的打开副作用；Windows 只要属性与安全描述符的读取权限，
/// 共享给足（含删除），不妨碍别处随后删除或改名。
fn open_entry(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL,
        };
        options
            .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.read(true).custom_flags(libc::O_PATH | libc::O_NOFOLLOW);
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.read(true).custom_flags(libc::O_SYMLINK | libc::O_NONBLOCK);
    }
    options.open(path)
}

/// 已核对的目录（真实路径 `dir`）下的一项。
pub struct Child {
    pub file: File,
    pub meta: Metadata,
    pub path: PathBuf,
}

/// 打开 `dir`（已核对的真实路径）下名为 `name` 的条目：句柄的真实路径须正是 `dir/name`，元数据取自该句柄。
/// 条目在列举之后消失的返回 `Ok(None)`；对不上即报 [`CHANGED`]。
pub fn open_child(dir: &Path, name: &OsStr) -> Result<Option<Child>, String> {
    let path = dir.join(name);
    let file = match open_entry(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(CHANGED.into()),
    };
    if real_path(&file)? != path {
        return Err(CHANGED.into());
    }
    let meta = file.metadata().map_err(|e| e.to_string())?;
    Ok(Some(Child { file, meta, path }))
}

/// 删除已核对目录（句柄 `dir`，真实路径 `dir_path`）下名为 `name` 的条目及其整棵子树，链接只删链接本身。
pub fn remove_child(dir: &File, dir_path: &Path, name: &OsStr) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        // 调用方持有 dir（不共享删除）：dir_path 及其上级不会被改名，按路径删除不会落到别处；
        // 标准库的 remove_dir_all 不跟随子树里的链接
        let _ = dir;
        let path = dir_path.join(name);
        let meta = std::fs::symlink_metadata(&path)?;
        if is_link(&meta) {
            std::fs::remove_file(&path).or_else(|_| std::fs::remove_dir(&path))
        } else if meta.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        }
    }
    #[cfg(unix)]
    {
        let _ = dir_path;
        unix::remove_tree_at(dir, name)
    }
}

/// 在已核对的目录（句柄 `dir`，真实路径 `dir_path`）下逐级建子目录、再新建文件（已存在即失败），全程相对目录句柄：
/// unix 用 mkdirat／openat；Windows 逐级打开并持有各级目录（持有期间它们及其上级不能被改名），再按路径建文件。
/// 建好后仍按句柄核对真实路径正是「目录/各段」（设计文稿附录 D Q81）。
pub fn create_file_in(dir: &File, dir_path: &Path, parts: &[&str]) -> Result<File, String> {
    let (last, parents) = parts.split_last().ok_or("产物路径不合法")?;
    let mut expected = dir_path.to_path_buf();
    for part in parents {
        expected.push(part);
    }
    expected.push(last);
    #[cfg(windows)]
    let file = {
        let _ = dir;
        let mut held = Vec::with_capacity(parents.len());
        let mut at = dir_path.to_path_buf();
        for part in parents {
            at.push(part);
            match std::fs::create_dir(&at) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.to_string()),
            }
            held.push(open_dir_exact(&at).map_err(|_| "产物路径越出暂存目录".to_string())?);
        }
        let file = no_follow(OpenOptions::new().write(true).create_new(true)).open(&expected).map_err(|e| e.to_string())?;
        drop(held);
        file
    };
    #[cfg(unix)]
    let file = unix::create_file_at(dir, parents, last).map_err(|e| e.to_string())?;
    if real_path(&file)? != expected {
        return Err("产物路径越出暂存目录".into());
    }
    Ok(file)
}

/// 把已核对目录 `from`（句柄、真实路径）下的 `from_name` 改名为已核对目录 `to` 下的 `to_name`；目标已存在即失败。
pub fn rename_child_new(from: &File, from_path: &Path, from_name: &OsStr, to: &File, to_path: &Path, to_name: &OsStr) -> Result<(), String> {
    #[cfg(windows)]
    {
        // 两个目录都由调用方持有（不共享删除）：它们及其上级都不会被改名，按路径改名不会落到别处
        use std::os::windows::ffi::OsStrExt;
        let _ = (from, to);
        let wide = |p: PathBuf| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (source, destination) = (wide(from_path.join(from_name)), wide(to_path.join(to_name)));
        if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(source.as_ptr(), destination.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        Err(std::io::Error::last_os_error().to_string())
    }
    #[cfg(unix)]
    {
        let _ = (from_path, to_path);
        unix::rename_at_new(from, from_name, to, to_name).map_err(|e| e.to_string())
    }
}

#[cfg(unix)]
mod unix {
    use std::ffi::{CStr, CString, OsStr};
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, RawFd};
    use std::os::unix::ffi::OsStrExt;

    fn name(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "名称含 NUL"))
    }

    fn check(rc: libc::c_int) -> io::Result<()> {
        if rc == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
    }

    /// 不跟随链接地判断 `dir` 下的 `name` 是不是目录。
    fn is_dir_at(dir: RawFd, name: &CStr) -> io::Result<bool> {
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY：st 是本函数的局部变量，name 为 NUL 结尾串
        check(unsafe { libc::fstatat(dir, name.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) })?;
        // 32 位 Android 上 st_mode 是 u32 而 mode_t 是 u16（文件类型位 0o170000 放得下 16 位）；64 位上两者同为 u32
        #[allow(clippy::unnecessary_cast)]
        let mode = st.st_mode as libc::mode_t;
        Ok(mode & libc::S_IFMT == libc::S_IFDIR)
    }

    /// 打开 `dir` 下的子目录（不跟随链接）并列出其中的名称。
    fn open_listed(dir: RawFd, name: &CStr) -> io::Result<(File, Vec<CString>)> {
        // SAFETY：name 为 NUL 结尾串；成功返回的描述符随即交给 File 管理
        let raw = unsafe { libc::openat(dir, name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_fd(raw) };
        // fdopendir 接管传入的描述符：另复制一份，原描述符仍由 File 管理
        let copy = unsafe { libc::dup(file.as_raw_fd()) };
        if copy < 0 {
            return Err(io::Error::last_os_error());
        }
        let stream = unsafe { libc::fdopendir(copy) };
        if stream.is_null() {
            let error = io::Error::last_os_error();
            unsafe { libc::close(copy) };
            return Err(error);
        }
        let mut names = Vec::new();
        loop {
            // 读到末尾或出错都返回空指针；漏读的条目会让随后的删除目录报「非空」，不会静默成功
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                break;
            }
            let entry = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if entry.to_bytes() != b"." && entry.to_bytes() != b".." {
                names.push(entry.to_owned());
            }
        }
        unsafe { libc::closedir(stream) };
        Ok((file, names))
    }

    /// 删除 `parent` 下的 `name` 及其整棵子树：全程相对目录描述符操作，链接只删链接本身；显式栈，不递归。
    pub fn remove_tree_at(parent: &File, name: &OsStr) -> io::Result<()> {
        let top = self::name(name)?;
        if !is_dir_at(parent.as_raw_fd(), &top)? {
            return check(unsafe { libc::unlinkat(parent.as_raw_fd(), top.as_ptr(), 0) });
        }
        struct Frame {
            dir: File,
            names: Vec<CString>,
            name: CString,
        }
        let (dir, names) = open_listed(parent.as_raw_fd(), &top)?;
        let mut stack = vec![Frame { dir, names, name: top }];
        while let Some(frame) = stack.last_mut() {
            let fd = frame.dir.as_raw_fd();
            match frame.names.pop() {
                Some(child) if is_dir_at(fd, &child)? => {
                    let (dir, names) = open_listed(fd, &child)?;
                    stack.push(Frame { dir, names, name: child });
                }
                Some(child) => check(unsafe { libc::unlinkat(fd, child.as_ptr(), 0) })?,
                None => {
                    let done = stack.pop().expect("栈非空");
                    drop(done.dir);
                    let owner = stack.last().map_or(parent.as_raw_fd(), |f| f.dir.as_raw_fd());
                    check(unsafe { libc::unlinkat(owner, done.name.as_ptr(), libc::AT_REMOVEDIR) })?;
                }
            }
        }
        Ok(())
    }

    /// 相对目录描述符逐级建子目录（已存在即沿用，不跟随链接）、再独占新建文件。
    pub fn create_file_at(root: &File, parents: &[&str], last: &str) -> io::Result<File> {
        let mut current: Option<File> = None;
        for part in parents {
            let fd = current.as_ref().unwrap_or(root).as_raw_fd();
            let name = self::name(OsStr::new(part))?;
            // SAFETY：name 为 NUL 结尾串；目录已存在即沿用，随后的 openat 以 O_NOFOLLOW 拒绝链接
            if unsafe { libc::mkdirat(fd, name.as_ptr(), 0o755) } != 0 {
                let error = io::Error::last_os_error();
                if error.kind() != io::ErrorKind::AlreadyExists {
                    return Err(error);
                }
            }
            let raw = unsafe { libc::openat(fd, name.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC) };
            if raw < 0 {
                return Err(io::Error::last_os_error());
            }
            current = Some(unsafe { File::from_raw_fd(raw) });
        }
        let fd = current.as_ref().unwrap_or(root).as_raw_fd();
        let name = self::name(OsStr::new(last))?;
        let raw = unsafe { libc::openat(fd, name.as_ptr(), libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o644 as libc::c_uint) };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_fd(raw) })
    }

    /// 相对目录描述符改名，目标已存在即失败。
    pub fn rename_at_new(from: &File, from_name: &OsStr, to: &File, to_name: &OsStr) -> io::Result<()> {
        let (source, destination) = (name(from_name)?, name(to_name)?);
        #[cfg(any(target_os = "linux", target_os = "android"))]
        let rc = unsafe {
            libc::syscall(libc::SYS_renameat2, from.as_raw_fd(), source.as_ptr(), to.as_raw_fd(), destination.as_ptr(), libc::RENAME_NOREPLACE) as libc::c_int
        };
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        let rc = unsafe { libc::renameatx_np(from.as_raw_fd(), source.as_ptr(), to.as_raw_fd(), destination.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios")))]
        let rc = {
            let _ = (from, to, source, destination);
            return Err(io::Error::new(io::ErrorKind::Unsupported, "本平台不支持不覆盖目标的原子提交"));
        };
        check(rc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("adv-fsguard-{}", crate::random_token()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn real_path_matches_canonicalize() {
        let dir = temp();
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

    #[test]
    fn children_are_verified_and_trees_removed_in_place() {
        let dir = temp();
        fs::create_dir_all(dir.join("a/b/c")).unwrap();
        fs::write(dir.join("a/b/c/f.txt"), b"x").unwrap();
        fs::write(dir.join("a/g.txt"), b"y").unwrap();
        let held = open_dir_exact(&dir).unwrap();
        assert!(open_dir_exact(&dir.join("a/g.txt")).is_err(), "文件不是目录");
        let child = open_child(&dir, OsStr::new("a")).unwrap().unwrap();
        assert!(child.meta.is_dir() && !is_link(&child.meta));
        assert_eq!(child.path, dir.join("a"));
        assert!(open_child(&dir, OsStr::new("missing")).unwrap().is_none(), "已消失的条目");
        drop(child);
        // 不覆盖已有目标；改名后原处为空
        fs::create_dir(dir.join("taken")).unwrap();
        assert!(rename_child_new(&held, &dir, OsStr::new("a"), &held, &dir, OsStr::new("taken")).is_err());
        rename_child_new(&held, &dir, OsStr::new("a"), &held, &dir, OsStr::new("moved")).unwrap();
        assert!(fs::symlink_metadata(dir.join("a")).is_err());
        remove_child(&held, &dir, OsStr::new("moved")).unwrap();
        assert!(fs::symlink_metadata(dir.join("moved")).is_err());
        drop(held);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn files_are_created_relative_to_the_checked_directory() {
        use std::io::Write;
        let dir = temp();
        let held = open_dir_exact(&dir).unwrap();
        let mut file = create_file_in(&held, &dir, &["a", "b", "c.txt"]).unwrap();
        file.write_all(b"x").unwrap();
        drop(file);
        assert_eq!(fs::read(dir.join("a/b/c.txt")).unwrap(), b"x");
        // 已存在即失败，不覆盖；已有的中间目录照常沿用
        assert!(create_file_in(&held, &dir, &["a", "b", "c.txt"]).is_err());
        assert!(create_file_in(&held, &dir, &["a", "d.txt"]).is_ok());
        drop(held);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 中间一级是指向别处的链接：不跟随，不在别处建文件。
    #[cfg(unix)]
    #[test]
    fn creation_does_not_follow_a_linked_parent() {
        let dir = temp();
        fs::create_dir_all(dir.join("root")).unwrap();
        fs::create_dir_all(dir.join("outside")).unwrap();
        std::os::unix::fs::symlink(dir.join("outside"), dir.join("root/up")).unwrap();
        let root = fs::canonicalize(dir.join("root")).unwrap();
        let held = open_dir_exact(&root).unwrap();
        assert!(create_file_in(&held, &root, &["up", "x.txt"]).is_err());
        assert!(fs::read_dir(dir.join("outside")).unwrap().next().is_none());
        drop(held);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Windows：持有目录句柄期间，它和它的上级都不能被改名（模块说明里的前提）。
    #[cfg(windows)]
    #[test]
    fn held_directories_and_their_parents_cannot_be_renamed() {
        let dir = temp();
        fs::create_dir_all(dir.join("a/b")).unwrap();
        let held = open_dir_exact(&dir.join("a/b")).unwrap();
        assert!(fs::rename(dir.join("a"), dir.join("a2")).is_err(), "上级不能改名");
        assert!(fs::rename(dir.join("a/b"), dir.join("a/b2")).is_err(), "本身不能改名");
        fs::create_dir(dir.join("a/b/c")).unwrap();
        fs::remove_dir(dir.join("a/b/c")).unwrap();
        drop(held);
        fs::rename(dir.join("a"), dir.join("a2")).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let dir = temp();
        fs::create_dir_all(dir.join("root")).unwrap();
        fs::create_dir_all(dir.join("outside/keep")).unwrap();
        fs::write(dir.join("secret"), b"s").unwrap();
        std::os::unix::fs::symlink(dir.join("secret"), dir.join("root/link")).unwrap();
        std::os::unix::fs::symlink(&dir, dir.join("root/up")).unwrap();
        let root = fs::canonicalize(dir.join("root")).unwrap();
        assert!(open_file_within(&root, &root.join("link")).is_err(), "最后一段是链接");
        assert!(open_file_within(&root, &root.join("up/secret")).is_err(), "中间一级是链接，真实路径在根外");
        assert!(open_dir(&root.join("up")).is_err(), "目录链接不当目录打开");
        let link = open_child(&root, OsStr::new("up")).unwrap().unwrap();
        assert!(is_link(&link.meta), "链接打开的是链接本身");
        drop(link);
        // 删除子树里的链接只删链接本身，链接指向的内容不动
        fs::create_dir(root.join("tree")).unwrap();
        std::os::unix::fs::symlink(dir.join("outside"), root.join("tree/out")).unwrap();
        let held = open_dir_exact(&root).unwrap();
        remove_child(&held, &root, OsStr::new("tree")).unwrap();
        remove_child(&held, &root, OsStr::new("up")).unwrap();
        assert!(dir.join("outside/keep").is_dir() && dir.join("secret").is_file());
        fs::remove_dir_all(&dir).unwrap();
    }
}
