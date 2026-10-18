use super::*;

struct Item<'a> {
    name: &'a [u8],
    data: &'a [u8],
    method: u16,
    flags: u16,
    /// 覆盖中央目录里声明的解压长度（构造炸弹或不符时用）。
    declared_size: Option<u32>,
    crc: Option<u32>,
}

fn item<'a>(name: &'a str, data: &'a [u8], method: u16) -> Item<'a> {
    Item { name: name.as_bytes(), data, method, flags: 0x800, declared_size: None, crc: None }
}

/// 按 APPNOTE 拼一个最小 ZIP：本地文件头 + 数据，随后中央目录与结尾记录。
fn build(items: &[Item]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for it in items {
        let stored = if it.method == 8 { miniz_oxide::deflate::compress_to_vec(it.data, 6) } else { it.data.to_vec() };
        let size = it.declared_size.unwrap_or(it.data.len() as u32);
        let crc = it.crc.unwrap_or_else(|| crc32(it.data));
        let offset = out.len() as u32;
        out.extend_from_slice(&LFH_SIG.to_le_bytes());
        out.extend_from_slice(&[20, 0]);
        out.extend_from_slice(&it.flags.to_le_bytes());
        out.extend_from_slice(&it.method.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(stored.len() as u32).to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(it.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(it.name);
        out.extend_from_slice(&stored);
        cd.extend_from_slice(&CDH_SIG.to_le_bytes());
        cd.extend_from_slice(&[20, 0, 20, 0]);
        cd.extend_from_slice(&it.flags.to_le_bytes());
        cd.extend_from_slice(&it.method.to_le_bytes());
        cd.extend_from_slice(&[0; 4]);
        cd.extend_from_slice(&crc.to_le_bytes());
        cd.extend_from_slice(&(stored.len() as u32).to_le_bytes());
        cd.extend_from_slice(&size.to_le_bytes());
        cd.extend_from_slice(&(it.name.len() as u16).to_le_bytes());
        cd.extend_from_slice(&[0; 12]);
        cd.extend_from_slice(&offset.to_le_bytes());
        cd.extend_from_slice(it.name);
    }
    let cd_offset = out.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(&EOCD_SIG.to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&(items.len() as u16).to_le_bytes());
    out.extend_from_slice(&(items.len() as u16).to_le_bytes());
    out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&[0, 0]);
    out
}

fn open(zip: &[u8]) -> Result<Vec<Entry>, String> {
    let size = zip.len() as u64;
    let tail = &zip[zip.len().saturating_sub(TAIL_LEN as usize)..];
    let l = locate(tail, size)?;
    directory(&zip[l.cd_offset as usize..(l.cd_offset + l.cd_size) as usize], l.total, size)
}

fn read(zip: &[u8], e: &Entry) -> Result<Vec<u8>, String> {
    let lho = e.local_header_offset as usize;
    let start = data_offset(&zip[lho..lho + 30], e.local_header_offset, e.compressed, zip.len() as u64)? as usize;
    extract(e.method, e.size, e.crc32, &zip[start..start + e.compressed as usize])
}

#[test]
fn stored_and_deflate_entries_round_trip_and_directories_are_skipped() {
    let text = "原创剧本".repeat(50);
    let zip = build(&[item("dir/", b"", 0), item("a/story.json", text.as_bytes(), 8), item("b.bin", &[0, 1, 2, 255], 0)]);
    let entries = open(&zip).unwrap();
    assert_eq!(entries.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(), ["a/story.json", "b.bin"]);
    assert_eq!(read(&zip, &entries[0]).unwrap(), text.as_bytes());
    assert_eq!(read(&zip, &entries[1]).unwrap(), [0, 1, 2, 255]);
}

#[test]
fn refuses_unsupported_or_unsafe_entries() {
    let cases: Vec<(Vec<u8>, &str)> = vec![
        (build(&[Item { flags: 0x801, ..item("a", b"x", 0) }]), "加密"),
        (build(&[item("a", b"x", 12)]), "压缩方式"),
        (build(&[item("../a", b"x", 0)]), "路径"),
        (build(&[item("/a", b"x", 0)]), "路径"),
        (build(&[item("a\\b", b"x", 0)]), "路径"),
        (build(&[item("a/./b", b"x", 0)]), "路径"),
        // 目录项同样先过安全路径检查（TBD 7）
        (build(&[item("../dir/", b"", 0)]), "路径"),
        (build(&[item("/", b"", 0)]), "路径"),
        (build(&[item("a", b"x", 0), item("a", b"y", 0)]), "重名"),
        (build(&[Item { flags: 0, ..item("é", b"x", 0) }]), "UTF-8"),
        (build(&[Item { declared_size: Some(5000), ..item("a", &[0u8; 30], 8) }]), "解压比"),
    ];
    for (zip, expected) in cases {
        let error = open(&zip).unwrap_err();
        assert!(error.contains(expected), "{error} 应提到 {expected}");
    }
}

#[test]
fn refuses_zip64_multi_disk_and_broken_tails() {
    let mut zip = build(&[item("a", b"x", 0)]);
    let n = zip.len();
    assert!(open(&zip[..n - 22]).unwrap_err().contains("中央目录结尾"));
    zip[n - 12..n - 10].copy_from_slice(&0xffffu16.to_le_bytes());
    assert!(open(&zip).unwrap_err().contains("ZIP64"));
    let mut zip = build(&[item("a", b"x", 0)]);
    zip[n - 18] = 1;
    assert!(open(&zip).unwrap_err().contains("分卷"));
    assert!(locate(&[0; 10], 10).unwrap_err().contains("不是 ZIP"));
}

#[test]
fn checks_length_and_crc_when_extracting() {
    let zip = build(&[Item { crc: Some(1), ..item("a", b"abc", 0) }]);
    assert!(read(&zip, &open(&zip).unwrap()[0]).unwrap_err().contains("CRC32"));
    let data = "原创".repeat(100);
    let zip = build(&[Item { declared_size: Some(10), ..item("a", data.as_bytes(), 8) }]);
    assert!(read(&zip, &open(&zip).unwrap()[0]).unwrap_err().contains("超出目录声明"));
    let zip = build(&[item("a", b"abc", 0)]);
    let e = &open(&zip).unwrap()[0];
    assert!(data_offset(&[0; 30], e.local_header_offset, e.compressed, zip.len() as u64).unwrap_err().contains("本地文件头"));
    assert!(data_offset(&zip[..30], 0, e.compressed, 31).unwrap_err().contains("越界"));
}

#[test]
fn entries_json_escapes_names() {
    let e = Entry { path: "a\"b\\c\u{1}".into(), size: 1, compressed: 1, method: 0, crc32: 7, local_header_offset: 0 };
    assert_eq!(
        entries_json(&[e]),
        r#"[{"path":"a\"b\\c\u0001","size":1,"compressedSize":1,"method":0,"crc32":7,"localHeaderOffset":0}]"#
    );
}
