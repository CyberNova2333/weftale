// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! 字体子集化（设计文稿附录 D Q56／Q57）：sfnt 封装的 TrueType（`glyf`）与 OpenType（`CFF `）单字体。
//!
//! 做法（Q57 F1）：保留原字形编号，用不到的字形清空——`glyf` 里长度为 0，`CFF ` 的 CharStrings 里只剩 `endchar`；
//! 复合字形引用的部件一并保留；重建 `cmap`，只含要保留的字符，缺字交给浏览器的回退字体而不是显示成空白；
//! 统计保留字形可达的 `CFF ` 全局与局部子程序（Subrs），未用 FD 整池剔除、已用池中未达条目替换为 1 字节 `return`（遇动态运算保守保留全池），分别搬运私有 DICT 与 LocalSubrs，其余表原样保留（字形编号不变，`hmtx`、`GSUB` 等仍然有效），只去掉失效的 `DSIG`。
//! WOFF／WOFF2／字体集合（TTC）与 `CFF2` 报不支持。依据 OpenType 规范自写，不引入第三方库。

use std::collections::{BTreeMap, BTreeSet};

fn be16(d: &[u8], i: usize) -> Result<u16, String> {
    let end = i.checked_add(2).ok_or("字体数据不完整")?;
    d.get(i..end).map(|b| u16::from_be_bytes([b[0], b[1]])).ok_or_else(|| "字体数据不完整".to_string())
}
fn be32(d: &[u8], i: usize) -> Result<u32, String> {
    let end = i.checked_add(4).ok_or("字体数据不完整")?;
    d.get(i..end).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(|| "字体数据不完整".to_string())
}
fn slice(d: &[u8], at: usize, len: usize) -> Result<&[u8], String> {
    d.get(at..at.checked_add(len).ok_or("字体数据不完整")?).ok_or_else(|| "字体数据不完整".to_string())
}

struct Font<'a> {
    data: &'a [u8],
    tables: BTreeMap<[u8; 4], (usize, usize)>,
}

impl<'a> Font<'a> {
    fn parse(data: &'a [u8]) -> Result<Self, String> {
        match slice(data, 0, 4)? {
            b"wOFF" | b"wOF2" => return Err("不支持 WOFF／WOFF2 字体".into()),
            b"ttcf" => return Err("不支持字体集合（TTC）".into()),
            [0, 1, 0, 0] | b"true" | b"OTTO" => {}
            _ => return Err("不是 sfnt 字体".into()),
        }
        let count = be16(data, 4)? as usize;
        let mut tables = BTreeMap::new();
        for i in 0..count {
            let r = 12 + i * 16;
            let tag: [u8; 4] = slice(data, r, 4)?.try_into().unwrap();
            let offset = be32(data, r + 8)? as usize;
            let length = be32(data, r + 12)? as usize;
            slice(data, offset, length)?;
            tables.insert(tag, (offset, length));
        }
        Ok(Font { data, tables })
    }
    fn table(&self, tag: &[u8; 4]) -> Result<&'a [u8], String> {
        let &(o, l) = self.tables.get(tag).ok_or_else(|| format!("字体缺少 {} 表", String::from_utf8_lossy(tag)))?;
        Ok(&self.data[o..o + l])
    }
}

// —— cmap：查要保留的字符对应的字形 ——

fn cmap_lookup(cmap: &[u8], chars: &BTreeSet<u32>) -> Result<BTreeMap<u32, u16>, String> {
    let count = be16(cmap, 2)? as usize;
    let (mut f12, mut f4) = (None, None);
    for i in 0..count {
        let r = 4 + i * 8;
        let (platform, encoding, offset) = (be16(cmap, r)?, be16(cmap, r + 2)?, be32(cmap, r + 4)? as usize);
        let format = be16(cmap, offset)?;
        let unicode = platform == 0 || (platform == 3 && (encoding == 1 || encoding == 10));
        if !unicode {
            continue;
        }
        if format == 12 && f12.is_none() {
            f12 = Some(offset);
        } else if format == 4 && f4.is_none() {
            f4 = Some(offset);
        }
    }
    let mut out = BTreeMap::new();
    if let Some(o) = f12 {
        let groups_at = o.checked_add(12).ok_or("字体数据不完整")?;
        let groups = be32(cmap, groups_at)? as usize;
        let table_at = o.checked_add(16).ok_or("字体数据不完整")?;
        let table_bytes = groups.checked_mul(12).ok_or("字体数据不完整")?;
        // 先校验全部 group 记录都落入 cmap 切片，再按组数预分配，避免畸形头触发无界分配
        slice(cmap, table_at, table_bytes)?;
        let mut list = Vec::with_capacity(groups);
        for g in 0..groups {
            let r = table_at + g * 12;
            list.push((be32(cmap, r)?, be32(cmap, r + 4)?, be32(cmap, r + 8)?));
        }
        for &c in chars {
            if let Ok(i) = list.binary_search_by(|&(s, e, _)| if c < s { std::cmp::Ordering::Greater } else if c > e { std::cmp::Ordering::Less } else { std::cmp::Ordering::Equal }) {
                let (s, _, g) = list[i];
                let gid = g.checked_add(c - s).ok_or("字体 cmap 字形编号溢出")?;
                if gid > 0 && gid <= 0xFFFF {
                    out.insert(c, gid as u16);
                }
            }
        }
        return Ok(out);
    }
    let o = f4.ok_or("字体的 cmap 没有可用的 Unicode 子表（格式 4 或 12）")?;
    let seg_x2 = be16(cmap, o.checked_add(6).ok_or("字体数据不完整")?)? as usize;
    let ends = o.checked_add(14).ok_or("字体数据不完整")?;
    let starts = ends.checked_add(seg_x2).and_then(|v| v.checked_add(2)).ok_or("字体数据不完整")?;
    let deltas = starts.checked_add(seg_x2).ok_or("字体数据不完整")?;
    let ranges = deltas.checked_add(seg_x2).ok_or("字体数据不完整")?;
    for &c in chars {
        if c > 0xFFFF {
            continue;
        }
        for s in 0..seg_x2 / 2 {
            let end = be16(cmap, ends + s * 2)? as u32;
            if c > end {
                continue;
            }
            let start = be16(cmap, starts + s * 2)? as u32;
            if c < start {
                break;
            }
            let delta = be16(cmap, deltas + s * 2)?;
            let range = be16(cmap, ranges + s * 2)? as usize;
            let gid = if range == 0 {
                (c as u16).wrapping_add(delta)
            } else {
                let at = ranges
                    .checked_add(s * 2)
                    .and_then(|v| v.checked_add(range))
                    .and_then(|v| v.checked_add((c - start) as usize * 2))
                    .ok_or("字体数据不完整")?;
                let g = be16(cmap, at)?;
                if g == 0 { 0 } else { g.wrapping_add(delta) }
            };
            if gid != 0 {
                out.insert(c, gid);
            }
            break;
        }
    }
    Ok(out)
}

/// 重建 cmap：(3,1) 格式 4（只放 BMP 字符，放不下就省略）与 (3,10) 格式 12。
fn build_cmap(map: &BTreeMap<u32, u16>) -> Vec<u8> {
    // 连续的字符对应连续的字形即合为一段
    let mut runs: Vec<(u32, u32, u16)> = Vec::new();
    for (&c, &g) in map {
        match runs.last_mut() {
            Some((s, e, sg)) if *e + 1 == c && (*sg as u32 + (c - *s)) == g as u32 => *e = c,
            _ => runs.push((c, c, g)),
        }
    }
    let mut f12 = Vec::new();
    f12.extend_from_slice(&12u16.to_be_bytes());
    f12.extend_from_slice(&0u16.to_be_bytes());
    f12.extend_from_slice(&((16 + runs.len() * 12) as u32).to_be_bytes());
    f12.extend_from_slice(&0u32.to_be_bytes());
    f12.extend_from_slice(&(runs.len() as u32).to_be_bytes());
    for &(s, e, g) in &runs {
        f12.extend_from_slice(&s.to_be_bytes());
        f12.extend_from_slice(&e.to_be_bytes());
        f12.extend_from_slice(&(g as u32).to_be_bytes());
    }
    // 格式 4：BMP 内的段（同一段内不能跨过 0xFFFF），再加结尾段 0xFFFF
    let mut segs: Vec<(u16, u16, u16)> = runs.iter().filter(|r| r.1 < 0xFFFF).map(|&(s, e, g)| (s as u16, e as u16, g.wrapping_sub(s as u16))).collect();
    segs.push((0xFFFF, 0xFFFF, 1));
    let n = segs.len();
    let length = 16 + n * 8;
    let f4 = if length <= 0xFFFF {
        let mut f = Vec::with_capacity(length);
        let mut sr = 1usize;
        let mut es = 0u16;
        while sr * 2 <= n {
            sr *= 2;
            es += 1;
        }
        for v in [4u16, length as u16, 0, (n * 2) as u16, (sr * 2) as u16, es, (n * 2 - sr * 2) as u16] {
            f.extend_from_slice(&v.to_be_bytes());
        }
        for s in &segs {
            f.extend_from_slice(&s.1.to_be_bytes());
        }
        f.extend_from_slice(&0u16.to_be_bytes());
        for s in &segs {
            f.extend_from_slice(&s.0.to_be_bytes());
        }
        for s in &segs {
            f.extend_from_slice(&s.2.to_be_bytes());
        }
        for _ in &segs {
            f.extend_from_slice(&0u16.to_be_bytes());
        }
        Some(f)
    } else {
        None
    };
    let records = if f4.is_some() { 2 } else { 1 };
    let mut out = Vec::new();
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&(records as u16).to_be_bytes());
    let mut offset = 4 + records * 8;
    if let Some(f) = &f4 {
        out.extend_from_slice(&3u16.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        offset += f.len();
    }
    out.extend_from_slice(&3u16.to_be_bytes());
    out.extend_from_slice(&10u16.to_be_bytes());
    out.extend_from_slice(&(offset as u32).to_be_bytes());
    if let Some(f) = f4 {
        out.extend_from_slice(&f);
    }
    out.extend_from_slice(&f12);
    out
}

// —— TrueType：glyf／loca ——

fn subset_glyf(font: &Font, keep: &mut BTreeSet<u16>, glyphs: usize) -> Result<(Vec<u8>, Vec<u8>), String> {
    let head = font.table(b"head")?;
    let long = be16(head, 50)? != 0;
    let loca = font.table(b"loca")?;
    let glyf = font.table(b"glyf")?;
    let at = |g: usize| -> Result<usize, String> { Ok(if long { be32(loca, g * 4)? as usize } else { be16(loca, g * 2)? as usize * 2 }) };
    let range = |g: usize| -> Result<(usize, usize), String> {
        let (s, e) = (at(g)?, at(g + 1)?);
        if s > e || e > glyf.len() {
            return Err(format!("第 {g} 个字形的 loca 偏移不合法"));
        }
        Ok((s, e))
    };
    // 复合字形：把部件一并保留（递归）
    let mut stack: Vec<u16> = keep.iter().copied().collect();
    while let Some(g) = stack.pop() {
        if g as usize >= glyphs {
            continue;
        }
        let (s, e) = range(g as usize)?;
        if e - s < 10 || (be16(glyf, s)? as i16) >= 0 {
            continue;
        }
        let mut p = s + 10;
        loop {
            let flags = be16(glyf, p)?;
            let component = be16(glyf, p + 2)?;
            if keep.insert(component) {
                stack.push(component);
            }
            p += 4 + if flags & 0x0001 != 0 { 4 } else { 2 };
            p += if flags & 0x0008 != 0 { 2 } else if flags & 0x0040 != 0 { 4 } else if flags & 0x0080 != 0 { 8 } else { 0 };
            if flags & 0x0020 == 0 {
                break;
            }
        }
    }
    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((glyphs + 1) * 4);
    for g in 0..glyphs {
        new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
        if keep.contains(&(g as u16)) {
            let (s, e) = range(g)?;
            new_glyf.extend_from_slice(&glyf[s..e]);
            while new_glyf.len() % 4 != 0 {
                new_glyf.push(0);
            }
        }
    }
    new_loca.extend_from_slice(&(new_glyf.len() as u32).to_be_bytes());
    Ok((new_glyf, new_loca))
}

// —— CFF ——

struct Index<'a> {
    items: Vec<&'a [u8]>,
    len: usize,
}

fn read_index(d: &[u8], at: usize) -> Result<Index<'_>, String> {
    let count = be16(d, at)? as usize;
    if count == 0 {
        return Ok(Index { items: Vec::new(), len: 2 });
    }
    let size = *d.get(at.checked_add(2).ok_or("CFF 数据不完整")?).ok_or("CFF 数据不完整")? as usize;
    if !(1..=4).contains(&size) {
        return Err("CFF INDEX 的偏移宽度不合法".into());
    }
    let off_table = at.checked_add(3).ok_or("CFF INDEX 越界")?;
    let off_bytes = (count + 1).checked_mul(size).ok_or("CFF INDEX 越界")?;
    slice(d, off_table, off_bytes)?;
    let base = off_table.checked_add(off_bytes).ok_or("CFF INDEX 越界")?;
    let off = |i: usize| -> Result<usize, String> {
        let b = slice(d, off_table + i * size, size)?;
        b.iter()
            .try_fold(0usize, |v, &x| v.checked_shl(8).and_then(|s| s.checked_add(x as usize)))
            .ok_or_else(|| "CFF INDEX 的偏移越界".to_string())
    };
    let mut items = Vec::with_capacity(count);
    let mut prev = off(0)?;
    if prev == 0 {
        return Err("CFF INDEX 的偏移不合法".into());
    }
    for i in 0..count {
        let s = prev;
        let e = off(i + 1)?;
        if s == 0 || s > e {
            return Err("CFF INDEX 的偏移不合法".into());
        }
        let item_at = base.checked_add(s - 1).ok_or("CFF INDEX 越界")?;
        items.push(slice(d, item_at, e - s)?);
        prev = e;
    }
    let end = base.checked_add(prev - 1).ok_or("CFF INDEX 越界")?;
    if end > d.len() {
        return Err("CFF 数据不完整".into());
    }
    let len = end.checked_sub(at).ok_or("CFF INDEX 越界")?;
    Ok(Index { items, len })
}

fn write_index(items: &[&[u8]]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(items.len() as u16).to_be_bytes());
    if items.is_empty() {
        return out;
    }
    let total: usize = items.iter().map(|i| i.len()).sum::<usize>() + 1;
    let size = if total < 0x100 { 1 } else if total < 0x1_0000 { 2 } else if total < 0x100_0000 { 3 } else { 4 };
    out.push(size as u8);
    let mut o = 1usize;
    for i in 0..=items.len() {
        out.extend_from_slice(&o.to_be_bytes()[std::mem::size_of::<usize>() - size..]);
        if i < items.len() {
            o += items[i].len();
        }
    }
    for i in items {
        out.extend_from_slice(i);
    }
    out
}

/// DICT 的一项：运算符（双字节运算符记作 1200 + 第二字节）与各操作数的原始字节。
struct Entry {
    op: u16,
    operands: Vec<Vec<u8>>,
}

fn parse_dict(d: &[u8]) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    let mut operands: Vec<Vec<u8>> = Vec::new();
    let mut p = 0;
    while p < d.len() {
        let b = d[p];
        let start = p;
        match b {
            0..=21 => {
                let op = if b == 12 {
                    p += 1;
                    1200 + *d.get(p).ok_or("CFF DICT 不完整")? as u16
                } else {
                    b as u16
                };
                p += 1;
                out.push(Entry { op, operands: std::mem::take(&mut operands) });
                continue;
            }
            28 => p += 3,
            29 => p += 5,
            30 => {
                p += 1;
                loop {
                    let x = *d.get(p).ok_or("CFF DICT 不完整")?;
                    p += 1;
                    if x & 0x0F == 0x0F || x >> 4 == 0x0F {
                        break;
                    }
                }
            }
            32..=246 => p += 1,
            247..=254 => p += 2,
            _ => return Err("CFF DICT 含无法识别的字节".into()),
        }
        operands.push(slice(d, start, p - start)?.to_vec());
    }
    Ok(out)
}

fn int_value(raw: &[u8]) -> Result<i64, String> {
    let b0 = raw[0] as i64;
    Ok(match raw[0] {
        28 => i16::from_be_bytes([raw[1], raw[2]]) as i64,
        29 => i32::from_be_bytes([raw[1], raw[2], raw[3], raw[4]]) as i64,
        32..=246 => b0 - 139,
        247..=250 => (b0 - 247) * 256 + raw[1] as i64 + 108,
        251..=254 => -(b0 - 251) * 256 - raw[1] as i64 - 108,
        _ => return Err("CFF DICT 的偏移不是整数".into()),
    })
}

/// 固定 5 字节的整数编码：改写偏移时 DICT 长度不变。
fn int5(v: usize) -> Vec<u8> {
    let mut b = vec![29];
    b.extend_from_slice(&(v as i32).to_be_bytes());
    b
}

fn write_dict(entries: &[Entry]) -> Vec<u8> {
    let mut out = Vec::new();
    for e in entries {
        for o in &e.operands {
            out.extend_from_slice(o);
        }
        if e.op >= 1200 {
            out.push(12);
            out.push((e.op - 1200) as u8);
        } else {
            out.push(e.op as u8);
        }
    }
    out
}

fn get<'e>(entries: &'e [Entry], op: u16) -> Option<&'e Entry> {
    entries.iter().find(|e| e.op == op)
}

fn set(entries: &mut [Entry], op: u16, values: &[usize]) {
    if let Some(e) = entries.iter_mut().find(|e| e.op == op) {
        e.operands = values.iter().map(|&v| int5(v)).collect();
    }
}

/// 私有 DICT 与其可选 LocalSubr INDEX（分开持有，避免多个 FD 紧邻排布时重复搬运 Subrs）。
struct PrivateBlock<'a> {
    entries: Vec<Entry>,
    local_subrs: Option<Index<'a>>,
}

fn parse_private_block(cff: &[u8], size: usize, offset: usize) -> Result<PrivateBlock<'_>, String> {
    let dict = slice(cff, offset, size)?;
    let entries = parse_dict(dict)?;
    let local_subrs = if let Some(e) = get(&entries, 19) {
        let raw = int_value(e.operands.first().ok_or("CFF Subrs 偏移缺失")?)?;
        let subrs = usize::try_from(raw).map_err(|_| "CFF Subrs 偏移无效")?;
        let subrs_at = offset.checked_add(subrs).ok_or("CFF Subrs 偏移越界")?;
        Some(read_index(cff, subrs_at)?)
    } else {
        None
    };
    Ok(PrivateBlock { entries, local_subrs })
}

fn serialize_private(mut block: PrivateBlock<'_>, kept_subrs: Option<&[bool]>) -> (usize, Vec<u8>) {
    const RETURN: &[u8] = &[11];
    if let (Some(subrs), Some(flags)) = (&block.local_subrs, kept_subrs) {
        if flags.iter().any(|&used| used) && !subrs.items.is_empty() {
            let items: Vec<&[u8]> = (0..subrs.items.len())
                .map(|i| if flags.get(i).copied().unwrap_or(false) { subrs.items[i] } else { RETURN })
                .collect();
            let subrs_bytes = write_index(&items);
            set(&mut block.entries, 19, &[0]);
            let dict_len = write_dict(&block.entries).len();
            set(&mut block.entries, 19, &[dict_len]);
            let mut out = write_dict(&block.entries);
            debug_assert_eq!(out.len(), dict_len);
            out.extend_from_slice(&subrs_bytes);
            return (dict_len, out);
        }
    }
    block.entries.retain(|e| e.op != 19);
    let out = write_dict(&block.entries);
    (out.len(), out)
}

fn charset_len(cff: &[u8], at: usize, glyphs: usize) -> Result<usize, String> {
    if glyphs == 0 {
        return Err("CFF 字形数量不能为 0".into());
    }
    let format = *cff.get(at).ok_or("CFF charset 不完整")?;
    let mut p = at.checked_add(1).ok_or("CFF charset 越界")?;
    match format {
        0 => {
            let bytes = glyphs.saturating_sub(1).checked_mul(2).ok_or("CFF charset 越界")?;
            p = p.checked_add(bytes).ok_or("CFF charset 越界")?;
        }
        1 | 2 => {
            let mut covered = 1usize;
            while covered < glyphs {
                let off = p.checked_add(2).ok_or("CFF charset 越界")?;
                let left = if format == 1 {
                    *cff.get(off).ok_or("CFF charset 不完整")? as usize
                } else {
                    be16(cff, off)? as usize
                };
                covered = covered.saturating_add(left + 1);
                p = p.checked_add(if format == 1 { 3 } else { 4 }).ok_or("CFF charset 越界")?;
            }
        }
        _ => return Err("CFF charset 格式不支持".into()),
    }
    slice(cff, at, p - at)?;
    Ok(p - at)
}

fn encoding_len(cff: &[u8], at: usize) -> Result<usize, String> {
    let format = *cff.get(at).ok_or("CFF Encoding 不完整")?;
    let count_at = at.checked_add(1).ok_or("CFF Encoding 越界")?;
    let n = *cff.get(count_at).ok_or("CFF Encoding 不完整")? as usize;
    let body = match format & 0x7F {
        0 => n,
        1 => n.checked_mul(2).ok_or("CFF Encoding 越界")?,
        _ => return Err("CFF Encoding 格式不支持".into()),
    };
    let mut p = at.checked_add(2).and_then(|v| v.checked_add(body)).ok_or("CFF Encoding 越界")?;
    if format & 0x80 != 0 {
        let sups = *cff.get(p).ok_or("CFF Encoding 不完整")? as usize;
        let extra = sups.checked_mul(3).and_then(|v| v.checked_add(1)).ok_or("CFF Encoding 越界")?;
        p = p.checked_add(extra).ok_or("CFF Encoding 越界")?;
    }
    slice(cff, at, p - at)?;
    Ok(p - at)
}

fn fdselect_len(cff: &[u8], at: usize, glyphs: usize) -> Result<usize, String> {
    let len = match *cff.get(at).ok_or("CFF FDSelect 不完整")? {
        0 => 1usize.checked_add(glyphs).ok_or("CFF FDSelect 越界")?,
        3 => {
            let n_ranges = be16(cff, at.checked_add(1).ok_or("CFF FDSelect 越界")?)? as usize;
            n_ranges
                .checked_mul(3)
                .and_then(|v| v.checked_add(5))
                .ok_or("CFF FDSelect 越界")?
        }
        _ => return Err("CFF FDSelect 格式不支持".into()),
    };
    slice(cff, at, len)?;
    Ok(len)
}

fn fdselect_lookup(cff: &[u8], at: usize, glyphs: usize, gid: u16) -> Result<u8, String> {
    if (gid as usize) >= glyphs {
        return Err("CFF FDSelect 字形越界".into());
    }
    let format = *cff.get(at).ok_or("CFF FDSelect 不完整")?;
    match format {
        0 => cff
            .get(at.checked_add(1).and_then(|v| v.checked_add(gid as usize)).ok_or("CFF FDSelect 越界")?)
            .copied()
            .ok_or_else(|| "CFF FDSelect 越界".to_string()),
        3 => {
            let n_ranges = be16(cff, at.checked_add(1).ok_or("CFF FDSelect 越界")?)? as usize;
            if n_ranges == 0 {
                return Err("CFF FDSelect 不完整".into());
            }
            let ranges_at = at.checked_add(3).ok_or("CFF FDSelect 越界")?;
            let sentinel_at = ranges_at.checked_add(n_ranges.checked_mul(3).ok_or("CFF FDSelect 越界")?).ok_or("CFF FDSelect 越界")?;
            let sentinel = be16(cff, sentinel_at)? as usize;
            if (gid as usize) >= sentinel {
                return Err("CFF FDSelect 越界".into());
            }
            let mut lo = 0usize;
            let mut hi = n_ranges;
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                let first = be16(cff, ranges_at + mid * 3)?;
                if first <= gid {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            if lo == 0 {
                return Err("CFF FDSelect 越界".into());
            }
            let idx = lo - 1;
            let next_first = if idx + 1 < n_ranges {
                be16(cff, ranges_at + (idx + 1) * 3)? as usize
            } else {
                sentinel
            };
            if (gid as usize) >= next_first {
                return Err("CFF FDSelect 范围顺序不合法".into());
            }
            cff.get(ranges_at + idx * 3 + 2).copied().ok_or_else(|| "CFF FDSelect 越界".to_string())
        }
        _ => Err("CFF FDSelect 格式不支持".into()),
    }
}

fn subr_bias(count: usize) -> i64 {
    if count < 1240 { 107 } else if count < 33900 { 1131 } else { 32768 }
}

enum TraceStop {
    Continue,
    EndChar,
}

struct TraceState<'a> {
    gsubrs: &'a Index<'a>,
    local_subrs: &'a [Option<&'a Index<'a>>],
    g_reached: Vec<bool>,
    l_reached: Vec<Vec<bool>>,
    g_fallback: bool,
    l_fallback: Vec<bool>,
    steps: usize,
}

fn trace_charstring(
    state: &mut TraceState<'_>,
    code: &[u8],
    slot: Option<usize>,
    stack: &mut Vec<Option<i32>>,
    stem_count: &mut usize,
    depth: usize,
) -> Result<TraceStop, ()> {
    const MAX_DEPTH: usize = 64;
    const MAX_STEPS: usize = 500_000;
    if depth > MAX_DEPTH {
        return Err(());
    }
    let mut i = 0usize;
    while i < code.len() {
        state.steps += 1;
        if state.steps > MAX_STEPS {
            return Err(());
        }
        let b = code[i];
        match b {
            10 => {
                // callsubr：用当前 slot 对应的 LocalSubr INDEX
                let slot_idx = slot.ok_or(())?;
                let local = state.local_subrs.get(slot_idx).and_then(|s| *s).ok_or(())?;
                let arg = stack.pop().flatten().ok_or(())?;
                let target = arg as i64 + subr_bias(local.items.len());
                if target < 0 || (target as usize) >= local.items.len() {
                    return Err(());
                }
                let t = target as usize;
                state.l_reached[slot_idx][t] = true;
                i += 1;
                match trace_charstring(state, local.items[t], slot, stack, stem_count, depth + 1)? {
                    TraceStop::Continue => {}
                    TraceStop::EndChar => return Ok(TraceStop::EndChar),
                }
            }
            29 => {
                // callgsubr
                let arg = stack.pop().flatten().ok_or(())?;
                let target = arg as i64 + subr_bias(state.gsubrs.items.len());
                if target < 0 || (target as usize) >= state.gsubrs.items.len() {
                    return Err(());
                }
                let t = target as usize;
                state.g_reached[t] = true;
                i += 1;
                match trace_charstring(state, state.gsubrs.items[t], slot, stack, stem_count, depth + 1)? {
                    TraceStop::Continue => {}
                    TraceStop::EndChar => return Ok(TraceStop::EndChar),
                }
            }
            11 => return Ok(TraceStop::Continue),
            14 => return Ok(TraceStop::EndChar),
            1 | 3 | 18 | 23 => {
                *stem_count = stem_count.saturating_add(stack.len() / 2);
                stack.clear();
                i += 1;
            }
            19 | 20 => {
                *stem_count = stem_count.saturating_add(stack.len() / 2);
                stack.clear();
                let mask_bytes = stem_count.div_ceil(8);
                i = i.checked_add(1).and_then(|v| v.checked_add(mask_bytes)).ok_or(())?;
                if i > code.len() {
                    return Err(());
                }
            }
            4 | 5 | 6 | 7 | 8 | 21 | 22 | 24 | 25 | 26 | 27 | 30 | 31 => {
                stack.clear();
                i += 1;
            }
            12 => {
                let op2 = *code.get(i + 1).ok_or(())?;
                match op2 {
                    0 | 34 | 35 | 36 | 37 => {
                        stack.clear();
                        i += 2;
                    }
                    // 含算术、布尔、存储与条件指令（如 12 9..30）时保守保留全池，避免推算误删
                    _ => return Err(()),
                }
            }
            28 => {
                let b1 = *code.get(i + 1).ok_or(())?;
                let b2 = *code.get(i + 2).ok_or(())?;
                stack.push(Some(i16::from_be_bytes([b1, b2]) as i32));
                i += 3;
            }
            32..=246 => {
                stack.push(Some((b as i32) - 139));
                i += 1;
            }
            247..=250 => {
                let b1 = *code.get(i + 1).ok_or(())?;
                stack.push(Some(((b as i32) - 247) * 256 + (b1 as i32) + 108));
                i += 2;
            }
            251..=254 => {
                let b1 = *code.get(i + 1).ok_or(())?;
                stack.push(Some(-((b as i32) - 251) * 256 - (b1 as i32) - 108));
                i += 2;
            }
            255 => {
                if i + 4 >= code.len() {
                    return Err(());
                }
                stack.push(None);
                i += 5;
            }
            _ => return Err(()),
        }
    }
    Ok(TraceStop::Continue)
}

fn subset_cff(cff: &[u8], keep: &BTreeSet<u16>) -> Result<Vec<u8>, String> {
    let hdr = *cff.get(2).ok_or("CFF 数据不完整")? as usize;
    let names = read_index(cff, hdr)?;
    if names.items.len() != 1 {
        return Err("只支持单字体的 CFF".into());
    }
    let top_at = hdr.checked_add(names.len).ok_or("CFF 数据不完整")?;
    let tops = read_index(cff, top_at)?;
    let mut top = parse_dict(tops.items.first().ok_or("CFF 缺少 Top DICT")?)?;
    let strings_at = top_at.checked_add(tops.len).ok_or("CFF 数据不完整")?;
    let strings = read_index(cff, strings_at)?;
    let gsubrs_at = strings_at.checked_add(strings.len).ok_or("CFF 数据不完整")?;
    let gsubrs = read_index(cff, gsubrs_at)?;

    let offset_of = |entries: &[Entry], op: u16| -> Result<Option<usize>, String> {
        get(entries, op)
            .map(|e| {
                let raw = int_value(e.operands.last().ok_or("CFF DICT 缺少操作数")?)?;
                usize::try_from(raw).map_err(|_| "CFF DICT 偏移无效".to_string())
            })
            .transpose()
    };
    let cs_at = offset_of(&top, 17)?.ok_or("CFF 缺少 CharStrings")?;
    let charstrings = read_index(cff, cs_at)?;
    let glyphs = charstrings.items.len();
    let charset = offset_of(&top, 15)?.filter(|&o| o > 2);
    let encoding = offset_of(&top, 16)?.filter(|&o| o > 1);
    let fdselect = offset_of(&top, 1237)?;
    let fdarray = offset_of(&top, 1236)?;
    let private_meta = get(&top, 18).map(|e| -> Result<(usize, usize), String> {
        let size = usize::try_from(int_value(e.operands.first().ok_or("CFF Private 缺少大小")?)?)
            .map_err(|_| "CFF Private 大小无效".to_string())?;
        let off = usize::try_from(int_value(e.operands.get(1).ok_or("CFF Private 缺少偏移")?)?)
            .map_err(|_| "CFF Private 偏移无效".to_string())?;
        Ok((size, off))
    }).transpose()?;

    // 清空用不到的字形：CharStrings 只剩 endchar
    const ENDCHAR: &[u8] = &[14];
    const RETURN: &[u8] = &[11];
    let new_cs_items: Vec<&[u8]> = (0..glyphs).map(|g| if keep.contains(&(g as u16)) { charstrings.items[g] } else { ENDCHAR }).collect();
    let new_cs = write_index(&new_cs_items);

    // 搬运的数据块：charset、Encoding、FDSelect、Top Private、FDArray 各字典及其 PrivateBlock
    let charset_bytes = charset.map(|o| charset_len(cff, o, glyphs).and_then(|n| slice(cff, o, n))).transpose()?;
    let encoding_bytes = encoding.map(|o| encoding_len(cff, o).and_then(|n| slice(cff, o, n))).transpose()?;
    let fdselect_bytes = fdselect.map(|o| fdselect_len(cff, o, glyphs).and_then(|n| slice(cff, o, n))).transpose()?;
    let private_block = private_meta.map(|(size, o)| parse_private_block(cff, size, o)).transpose()?;
    let mut fds: Vec<(Vec<Entry>, Option<PrivateBlock<'_>>)> = Vec::new();
    if let Some(o) = fdarray {
        for fd in read_index(cff, o)?.items {
            let entries = parse_dict(fd)?;
            let p = get(&entries, 18).map(|e| -> Result<PrivateBlock<'_>, String> {
                let size = usize::try_from(int_value(e.operands.first().ok_or("CFF Private 缺少大小")?)?)
                    .map_err(|_| "CFF Private 大小无效".to_string())?;
                let off = usize::try_from(int_value(e.operands.get(1).ok_or("CFF Private 缺少偏移")?)?)
                    .map_err(|_| "CFF Private 偏移无效".to_string())?;
                parse_private_block(cff, size, off)
            }).transpose()?;
            fds.push((entries, p));
        }
    }

    // 统计各保留字形可达的全局与局部子程序；任一保留字形遇动态算术或未知操作码时仅回落对应池为全保留
    let is_cid = !fds.is_empty();
    let local_refs: Vec<Option<&Index<'_>>> = if is_cid {
        fds.iter().map(|(_, p)| p.as_ref().and_then(|b| b.local_subrs.as_ref())).collect()
    } else {
        vec![private_block.as_ref().and_then(|b| b.local_subrs.as_ref())]
    };
    let mut trace = TraceState {
        gsubrs: &gsubrs,
        local_subrs: &local_refs,
        g_reached: vec![false; gsubrs.items.len()],
        l_reached: local_refs.iter().map(|s| vec![false; s.map_or(0, |idx| idx.items.len())]).collect(),
        g_fallback: false,
        l_fallback: vec![false; local_refs.len()],
        steps: 0,
    };
    if is_cid && fdselect.is_none() {
        trace.g_fallback = true;
        for f in &mut trace.l_fallback {
            *f = true;
        }
    } else {
        for &gid in keep {
            let g_idx = gid as usize;
            if g_idx >= glyphs {
                continue;
            }
            let slot = if is_cid {
                let fd = fdselect_lookup(cff, fdselect.unwrap(), glyphs, gid)? as usize;
                if fd >= fds.len() {
                    return Err("CFF FDSelect 索引越界".into());
                }
                Some(fd)
            } else if private_block.is_some() {
                Some(0)
            } else {
                None
            };
            trace.steps = 0;
            let mut stack = Vec::new();
            let mut stem_count = 0usize;
            if trace_charstring(&mut trace, charstrings.items[g_idx], slot, &mut stack, &mut stem_count, 0).is_err() {
                trace.g_fallback = true;
                if let Some(s) = slot {
                    trace.l_fallback[s] = true;
                }
            }
        }
    }

    let new_gsubrs_items: Vec<&[u8]> = if trace.g_fallback {
        gsubrs.items.clone()
    } else if trace.g_reached.iter().any(|&used| used) {
        (0..gsubrs.items.len())
            .map(|i| if trace.g_reached[i] { gsubrs.items[i] } else { RETURN })
            .collect()
    } else {
        Vec::new()
    };
    let new_gsubrs = write_index(&new_gsubrs_items);
    let TraceState { l_reached, l_fallback, .. } = trace;

    let serialized_private = private_block.map(|b| {
        if is_cid {
            serialize_private(b, None)
        } else if l_fallback.first().copied().unwrap_or(false) {
            let all = vec![true; b.local_subrs.as_ref().map_or(0, |s| s.items.len())];
            serialize_private(b, Some(&all))
        } else {
            serialize_private(b, l_reached.first().map(Vec::as_slice))
        }
    });
    let mut fd_serialized: Vec<Option<(usize, Vec<u8>)>> = Vec::with_capacity(fds.len());
    for (idx, (_, p)) in fds.iter_mut().enumerate() {
        let block = p.take();
        fd_serialized.push(block.map(|b| {
            if l_fallback[idx] {
                let all = vec![true; b.local_subrs.as_ref().map_or(0, |s| s.items.len())];
                serialize_private(b, Some(&all))
            } else {
                serialize_private(b, Some(&l_reached[idx]))
            }
        }));
    }

    // 先用占位值把会改写的偏移统一成 5 字节，再算布局；DICT 长度与偏移的具体值无关
    for op in [15u16, 16, 17, 1236, 1237] {
        if get(&top, op).is_some() && !(op == 15 && charset.is_none()) && !(op == 16 && encoding.is_none()) {
            set(&mut top, op, &[0]);
        }
    }
    if serialized_private.is_some() {
        set(&mut top, 18, &[0, 0]);
    }
    for ((entries, _), sp) in fds.iter_mut().zip(&fd_serialized) {
        if sp.is_some() {
            set(entries, 18, &[0, 0]);
        }
    }
    let top_len = write_index(&[&write_dict(&top)]).len();
    let mut at = hdr
        .checked_add(names.len)
        .and_then(|v| v.checked_add(top_len))
        .and_then(|v| v.checked_add(strings.len))
        .and_then(|v| v.checked_add(new_gsubrs.len()))
        .ok_or("CFF 重排后长度越界")?;
    let mut place = |len: usize| -> Result<usize, String> {
        let o = at;
        at = at.checked_add(len).ok_or("CFF 重排后长度越界")?;
        i32::try_from(at).map_err(|_| "CFF 重排后超出 32 位大小上限")?;
        Ok(o)
    };
    let charset_at = charset_bytes.map(|b| place(b.len())).transpose()?;
    let encoding_at = encoding_bytes.map(|b| place(b.len())).transpose()?;
    let fdselect_at = fdselect_bytes.map(|b| place(b.len())).transpose()?;
    let cs_new_at = place(new_cs.len())?;
    let fd_dicts_len = write_index(&fds.iter().map(|(e, _)| write_dict(e)).collect::<Vec<_>>().iter().map(|v| v.as_slice()).collect::<Vec<_>>()).len();
    let fdarray_at = fdarray.map(|_| place(fd_dicts_len)).transpose()?;
    let private_at = serialized_private.as_ref().map(|(_, b)| place(b.len())).transpose()?;
    let fd_private_at: Vec<Option<usize>> = fd_serialized.iter().map(|sp| sp.as_ref().map(|(_, b)| place(b.len())).transpose()).collect::<Result<Vec<_>, _>>()?;

    if let Some(o) = charset_at {
        set(&mut top, 15, &[o]);
    }
    if let Some(o) = encoding_at {
        set(&mut top, 16, &[o]);
    }
    if let Some(o) = fdselect_at {
        set(&mut top, 1237, &[o]);
    }
    set(&mut top, 17, &[cs_new_at]);
    if let Some(o) = fdarray_at {
        set(&mut top, 1236, &[o]);
    }
    if let (Some(o), Some((dict_len, _))) = (private_at, serialized_private.as_ref()) {
        set(&mut top, 18, &[*dict_len, o]);
    }
    for (((entries, _), sp), o) in fds.iter_mut().zip(&fd_serialized).zip(&fd_private_at) {
        if let (Some((dict_len, _)), Some(o)) = (sp, o) {
            set(entries, 18, &[*dict_len, *o]);
        }
    }

    let mut out = Vec::with_capacity(at);
    out.extend_from_slice(slice(cff, 0, top_at)?);
    let top_index = write_index(&[&write_dict(&top)]);
    debug_assert_eq!(top_index.len(), top_len);
    out.extend_from_slice(&top_index);
    out.extend_from_slice(slice(cff, strings_at, strings.len)?);
    out.extend_from_slice(&new_gsubrs);
    for b in [charset_bytes, encoding_bytes, fdselect_bytes].into_iter().flatten() {
        out.extend_from_slice(b);
    }
    out.extend_from_slice(&new_cs);
    if fdarray.is_some() {
        let dicts: Vec<Vec<u8>> = fds.iter().map(|(e, _)| write_dict(e)).collect();
        out.extend_from_slice(&write_index(&dicts.iter().map(|v| v.as_slice()).collect::<Vec<_>>()));
    }
    if let Some((_, b)) = &serialized_private {
        out.extend_from_slice(b);
    }
    for sp in &fd_serialized {
        if let Some((_, b)) = sp {
            out.extend_from_slice(b);
        }
    }
    if out.len() != at {
        return Err("CFF 重排后的长度与布局不符".into());
    }
    Ok(out)
}

// —— 组装 sfnt ——

fn checksum(d: &[u8]) -> u32 {
    let mut sum = 0u32;
    for chunk in d.chunks(4) {
        let mut b = [0u8; 4];
        b[..chunk.len()].copy_from_slice(chunk);
        sum = sum.wrapping_add(u32::from_be_bytes(b));
    }
    sum
}

/// 子集化：只保留 `chars` 里字体实际收录的字符。
pub fn subset(data: &[u8], chars: &[u32]) -> Result<Vec<u8>, String> {
    let font = Font::parse(data)?;
    if font.tables.contains_key(b"CFF2") {
        return Err("不支持 CFF2 字体".into());
    }
    let glyphs = be16(font.table(b"maxp")?, 4)? as usize;
    let wanted: BTreeSet<u32> = chars.iter().copied().collect();
    let map = cmap_lookup(font.table(b"cmap")?, &wanted)?;
    let mut keep: BTreeSet<u16> = map.values().copied().filter(|&g| (g as usize) < glyphs).collect();
    keep.insert(0);

    let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    for (&tag, &(o, l)) in &font.tables {
        if &tag != b"DSIG" {
            tables.insert(tag, data[o..o + l].to_vec());
        }
    }
    if font.tables.contains_key(b"glyf") {
        let (glyf, loca) = subset_glyf(&font, &mut keep, glyphs)?;
        tables.insert(*b"glyf", glyf);
        tables.insert(*b"loca", loca);
        let head = tables.get_mut(b"head").ok_or("字体缺少 head 表")?;
        if head.len() < 54 {
            return Err("字体的 head 表不完整".into());
        }
        head[50..52].copy_from_slice(&1u16.to_be_bytes());
    } else if font.tables.contains_key(b"CFF ") {
        let cff = subset_cff(font.table(b"CFF ")?, &keep)?;
        tables.insert(*b"CFF ", cff);
    } else {
        return Err("字体既没有 glyf 也没有 CFF 轮廓".into());
    }
    let kept: BTreeMap<u32, u16> = map.into_iter().filter(|(_, g)| keep.contains(g)).collect();
    tables.insert(*b"cmap", build_cmap(&kept));
    if let Some(head) = tables.get_mut(b"head") {
        if head.len() < 54 {
            return Err("字体的 head 表不完整".into());
        }
        head[8..12].copy_from_slice(&0u32.to_be_bytes());
    }

    let n = tables.len();
    let mut sr = 1usize;
    let mut es = 0u16;
    while sr * 2 <= n {
        sr *= 2;
        es += 1;
    }
    let mut out = Vec::new();
    out.extend_from_slice(&data[0..4]);
    for v in [n as u16, (sr * 16) as u16, es, (n * 16 - sr * 16) as u16] {
        out.extend_from_slice(&v.to_be_bytes());
    }
    let mut offset = 12 + n * 16;
    let mut head_at = None;
    for (tag, t) in &tables {
        out.extend_from_slice(tag);
        out.extend_from_slice(&checksum(t).to_be_bytes());
        out.extend_from_slice(&(offset as u32).to_be_bytes());
        out.extend_from_slice(&(t.len() as u32).to_be_bytes());
        if tag == b"head" {
            head_at = Some(offset);
        }
        offset += t.len().div_ceil(4) * 4;
    }
    for t in tables.values() {
        out.extend_from_slice(t);
        while out.len() % 4 != 0 {
            out.push(0);
        }
    }
    if let Some(h) = head_at {
        let adjust = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
        out[h + 8..h + 12].copy_from_slice(&adjust.to_be_bytes());
    }
    Ok(out)
}

/// 读字体收录了哪些字符（测试与诊断用）：返回 cmap 里 `chars` 中有映射的字符与字形。
pub fn lookup(data: &[u8], chars: &[u32]) -> Result<Vec<(u32, u16)>, String> {
    let font = Font::parse(data)?;
    Ok(cmap_lookup(font.table(b"cmap")?, &chars.iter().copied().collect())?.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODE: &[u8] = include_bytes!("../../src/trust/fonts/SourceCodePro-Regular.otf");

    #[test]
    fn rejects_other_containers() {
        assert!(subset(b"wOFF\0\0\0\0\0\0\0\0", &[65]).unwrap_err().contains("WOFF"));
        assert!(subset(b"ttcf\0\0\0\0\0\0\0\0", &[65]).unwrap_err().contains("TTC"));
        assert!(subset(b"nope", &[65]).is_err());
    }

    #[test]
    fn cff_subset_keeps_only_requested_chars() {
        let out = subset(CODE, &[0x41, 0x62, 0x4E2D]).unwrap();
        assert!(out.len() < CODE.len() / 2, "子集 {} 字节、原字体 {} 字节", out.len(), CODE.len());
        let before = lookup(CODE, &[0x41, 0x62, 0x43]).unwrap();
        let after = lookup(&out, &[0x41, 0x62, 0x43, 0x4E2D]).unwrap();
        // 字形编号不变；没要的字符与字体本来就没有的字符都不在新 cmap 里
        assert_eq!(after, before.into_iter().filter(|(c, _)| *c != 0x43).collect::<Vec<_>>());
        // 结构仍可解析，整体校验和调整值正确
        let font = Font::parse(&out).unwrap();
        assert!(font.tables.contains_key(b"CFF ") && !font.tables.contains_key(b"DSIG"));
        assert_eq!(checksum(&out), 0xB1B0_AFBA);
        let cff = font.table(b"CFF ").unwrap();
        let top = read_index(cff, cff[2] as usize + read_index(cff, cff[2] as usize).unwrap().len).unwrap();
        let entries = parse_dict(top.items[0]).unwrap();
        let cs = read_index(cff, int_value(&get(&entries, 17).unwrap().operands[0]).unwrap() as usize).unwrap();
        let empty = cs.items.iter().filter(|i| **i == [14u8]).count();
        assert!(empty >= cs.items.len() - 3);
    }

    /// 合成一个极小的 TrueType 字体：字形 1 为简单字形（A），字形 3 为引用字形 2 的复合字形（B）。
    fn tiny_ttf() -> Vec<u8> {
        let simple = |tag: u8| -> Vec<u8> { let mut g = vec![0, 1, 0, 0, 0, 0, 0, 10, 0, 10]; g.extend_from_slice(&[0, 0, 0, 0, 1, tag, 0, 0]); g };
        let mut composite = vec![0xFF, 0xFF, 0, 0, 0, 0, 0, 10, 0, 10];
        composite.extend_from_slice(&[0x00, 0x00, 0x00, 0x02, 0x00, 0x00]); // 标志：无更多部件，参数为字节；部件为字形 2
        let glyphs = [Vec::new(), simple(1), simple(2), composite];
        let mut glyf = Vec::new();
        let mut loca = Vec::new();
        for g in &glyphs {
            loca.extend_from_slice(&((glyf.len() / 2) as u16).to_be_bytes());
            glyf.extend_from_slice(g);
            if glyf.len() % 2 != 0 {
                glyf.push(0);
            }
        }
        loca.extend_from_slice(&((glyf.len() / 2) as u16).to_be_bytes());
        let mut head = vec![0u8; 54];
        head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        let mut maxp = 0x0000_5000u32.to_be_bytes().to_vec();
        maxp.extend_from_slice(&(glyphs.len() as u16).to_be_bytes());
        let mut map = BTreeMap::new();
        map.insert(0x41u32, 1u16);
        map.insert(0x42u32, 3u16);
        let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
        tables.insert(*b"cmap", build_cmap(&map));
        tables.insert(*b"glyf", glyf);
        tables.insert(*b"head", head);
        tables.insert(*b"loca", loca);
        tables.insert(*b"maxp", maxp);
        let mut out = 0x0001_0000u32.to_be_bytes().to_vec();
        out.extend_from_slice(&(tables.len() as u16).to_be_bytes());
        out.extend_from_slice(&[0; 6]);
        let mut offset = 12 + tables.len() * 16;
        for (tag, t) in &tables {
            out.extend_from_slice(tag);
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&(offset as u32).to_be_bytes());
            out.extend_from_slice(&(t.len() as u32).to_be_bytes());
            offset += t.len().div_ceil(4) * 4;
        }
        for t in tables.values() {
            out.extend_from_slice(t);
            while out.len() % 4 != 0 {
                out.push(0);
            }
        }
        out
    }

    #[test]
    fn glyf_subset_keeps_components_and_empties_the_rest() {
        let out = subset(&tiny_ttf(), &[0x42]).unwrap();
        let font = Font::parse(&out).unwrap();
        assert_eq!(be16(font.table(b"head").unwrap(), 50).unwrap(), 1, "改为长格式 loca");
        let loca = font.table(b"loca").unwrap();
        let at = |g: usize| be32(loca, g * 4).unwrap();
        let len = |g: usize| at(g + 1) - at(g);
        // 字形 0 原本为空；字形 1（A）没要，清空；字形 2 是 B 的部件，保留；字形 3（B）保留
        assert_eq!([len(0), len(1)], [0, 0]);
        assert!(len(2) > 0 && len(3) > 0);
        assert_eq!(lookup(&out, &[0x41, 0x42]).unwrap(), vec![(0x42, 3)]);
        assert_eq!(checksum(&out), 0xB1B0_AFBA);
    }

    #[test]
    fn cmap_round_trip_formats() {
        let mut map = BTreeMap::new();
        for (i, c) in [0x41u32, 0x42, 0x43, 0x100, 0x1F600].iter().enumerate() {
            map.insert(*c, 10 + i as u16);
        }
        let cmap = build_cmap(&map);
        let all: BTreeSet<u32> = map.keys().copied().collect();
        assert_eq!(cmap_lookup(&cmap, &all).unwrap(), map);
    }

    #[test]
    fn cff_helpers_reject_malformed_spans_without_panic() {
        assert!(charset_len(&[0, 0, 0], 0, 0).unwrap_err().contains("不能为 0"));
        assert!(charset_len(&[0], 0, 4).unwrap_err().contains("不完整"));
        assert!(charset_len(&[1, 0, 1], 0, 5).unwrap_err().contains("不完整"));
        assert!(encoding_len(&[0, 10, 1], 0).unwrap_err().contains("不完整"));
        assert!(encoding_len(&[0x80, 0, 2], 0).unwrap_err().contains("不完整"));
        let empty_private = Entry { op: 18, operands: vec![] };
        assert_eq!(empty_private.operands.first().ok_or("CFF Private 缺少大小"), Err("CFF Private 缺少大小"));
    }

    #[test]
    fn cmap_and_cff_reject_overflow_and_negative_offsets_without_panic() {
        // 1. 格式 12 cmap 声明超大组数（0xFFFF_FFFF）：不能先分配巨大 Vec 导致 OOM/capacity overflow
        let mut huge_groups = vec![
            0u8, 0, 0, 1, // version=0, numTables=1
            0, 3, 0, 10, 0, 0, 0, 12, // platform=3, enc=10, offset=12
            0, 12, 0, 0, 0, 0, 0, 16, 0, 0, 0, 0, // format=12
        ];
        huge_groups.extend_from_slice(&0xFFFF_FFFFu32.to_be_bytes());
        assert!(cmap_lookup(&huge_groups, &BTreeSet::from([0x41])).is_err());

        // 2. 格式 12 cmap 的 startGlyphID + (c - s) 溢出 u32
        let mut gid_overflow = vec![
            0u8, 0, 0, 1,
            0, 3, 0, 10, 0, 0, 0, 12,
            0, 12, 0, 0, 0, 0, 0, 28, 0, 0, 0, 0,
        ];
        gid_overflow.extend_from_slice(&1u32.to_be_bytes()); // numGroups=1
        gid_overflow.extend_from_slice(&0x41u32.to_be_bytes()); // startCharCode
        gid_overflow.extend_from_slice(&0x45u32.to_be_bytes()); // endCharCode
        gid_overflow.extend_from_slice(&0xFFFF_FFFEu32.to_be_bytes()); // startGlyphID
        assert!(cmap_lookup(&gid_overflow, &BTreeSet::from([0x44])).is_err());

        // 3. CFF INDEX size=4 极大偏移（构造 32 位回绕型偏移 0xFFFF_FFFC..0xFFFF_FFFC）
        let mut bad_idx = vec![0, 1, 4]; // count=1, offSize=4
        bad_idx.extend_from_slice(&0xFFFF_FFFCu32.to_be_bytes());
        bad_idx.extend_from_slice(&0xFFFF_FFFCu32.to_be_bytes());
        assert!(read_index(&bad_idx, 0).is_err());

        // 4. parse_private_block 负 Subrs 偏移（CFF 5 字节整数 -4）与 fdselect_len / fdselect_lookup 超大范围计数
        let mut neg_subrs = vec![29];
        neg_subrs.extend_from_slice(&(-4i32).to_be_bytes());
        neg_subrs.push(19);
        let mut buf = vec![0u8; 16];
        buf[8..8 + neg_subrs.len()].copy_from_slice(&neg_subrs);
        assert!(parse_private_block(&buf, neg_subrs.len(), 8).is_err());
        assert!(fdselect_len(&[3, 0xFF, 0xFF], 0, 1).is_err());
        assert!(fdselect_lookup(&[3, 0, 0], 0, 1, 0).is_err());

        // 5. subset_cff 负 CharStrings 偏移（op 17 = -1）
        let mut neg_top_dict = vec![29];
        neg_top_dict.extend_from_slice(&(-1i32).to_be_bytes());
        neg_top_dict.push(17);
        let top_idx = write_index(&[&neg_top_dict]);
        let name_idx = write_index(&[b"Test"]);
        let empty_idx = write_index(&[]);
        let mut cff = vec![1, 0, 4, 1];
        cff.extend_from_slice(&name_idx);
        cff.extend_from_slice(&top_idx);
        cff.extend_from_slice(&empty_idx); // String INDEX
        cff.extend_from_slice(&empty_idx); // Global Subr INDEX
        assert!(subset_cff(&cff, &BTreeSet::from([0u16])).is_err());
    }

    fn wrap_cff_in_sfnt(cff: Vec<u8>, map: BTreeMap<u32, u16>, glyphs: u16) -> Vec<u8> {
        let mut head = vec![0u8; 54];
        head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes());
        let mut maxp = 0x0000_5000u32.to_be_bytes().to_vec();
        maxp.extend_from_slice(&glyphs.to_be_bytes());
        let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
        tables.insert(*b"CFF ", cff);
        tables.insert(*b"cmap", build_cmap(&map));
        tables.insert(*b"head", head);
        tables.insert(*b"maxp", maxp);
        let mut out = b"OTTO".to_vec();
        out.extend_from_slice(&(tables.len() as u16).to_be_bytes());
        out.extend_from_slice(&[0; 6]);
        let mut offset = 12 + tables.len() * 16;
        for (tag, t) in &tables {
            out.extend_from_slice(tag);
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&(offset as u32).to_be_bytes());
            out.extend_from_slice(&(t.len() as u32).to_be_bytes());
            offset += t.len().div_ceil(4) * 4;
        }
        for t in tables.values() {
            out.extend_from_slice(t);
            while out.len() % 4 != 0 {
                out.push(0);
            }
        }
        out
    }

    fn encode_t2_int(v: i32) -> Vec<u8> {
        if (-107..=107).contains(&v) {
            vec![(v + 139) as u8]
        } else {
            let mut b = vec![28];
            b.extend_from_slice(&(v as i16).to_be_bytes());
            b
        }
    }

    #[test]
    fn cid_subr_pruning_avoids_duplicate_spans_and_drops_unreached_subrs() {
        // 构造双 FD、Private DICT 紧邻排布、随后顺序放置两个 LocalSubrs INDEX 的合成 CID CFF
        let name_idx = write_index(&[b"SynCID"]);
        let string_idx = write_index(&[]);
        let g0 = [139u8, 139, 21, 11]; // rmoveto + return（区别于孤立 [11] 占位）
        let g1 = [145u8, 145, 21, 11]; // 未达全局子程序
        let gsubrs_idx = write_index(&[&g0, &g1]);

        let charset = vec![0u8, 0, 1, 0, 2]; // format 0，GID 1..2 的 SID
        let fdselect = vec![3u8, 0, 2, 0, 0, 0, 0, 2, 1, 0, 3]; // GID 0..1 -> FD 0, GID 2 -> FD 1

        // GID 1：调 FD 0 的 LocalSubr[0] 定义 2 组 stem 并 hintmask，再调 LocalSubr[1] 间接调用 GSubr[0]
        let mut cs1 = Vec::new();
        cs1.extend_from_slice(&encode_t2_int(-107));
        cs1.push(10); // callsubr(0)
        cs1.extend_from_slice(&[19, 0xC0]); // hintmask（需要 1 字节掩码）
        cs1.extend_from_slice(&encode_t2_int(-106));
        cs1.push(10); // callsubr(1) -> callgsubr(0)
        cs1.push(14); // endchar

        let mut cs2 = Vec::new();
        cs2.extend_from_slice(&encode_t2_int(-107));
        cs2.push(10); // callsubr(0)
        cs2.push(14);
        let cs_idx = write_index(&[&[14u8], &cs1, &cs2]);

        let l0_0 = vec![139u8, 140, 141, 142, 1, 11]; // hstem + return
        let mut l0_1 = encode_t2_int(-107);
        l0_1.extend_from_slice(&[29, 11]); // callgsubr(0) + return
        let mut l0_2 = vec![140u8; 300];
        l0_2.push(11); // 未达的大号 LocalSubr
        let lsubrs0_idx = write_index(&[&l0_0, &l0_1, &l0_2]);

        let mut l1_0 = vec![141u8; 500];
        l1_0.push(11);
        let lsubrs1_idx = write_index(&[&l1_0]);

        let p_tpl = vec![Entry { op: 19, operands: vec![int5(0)] }];
        let p_len = write_dict(&p_tpl).len();
        let fd_tpl = vec![Entry { op: 18, operands: vec![int5(0), int5(0)] }];
        let fd_idx_len = write_index(&[&write_dict(&fd_tpl), &write_dict(&fd_tpl)]).len();

        let top_tpl = vec![
            Entry { op: 15, operands: vec![int5(0)] },
            Entry { op: 17, operands: vec![int5(0)] },
            Entry { op: 1236, operands: vec![int5(0)] },
            Entry { op: 1237, operands: vec![int5(0)] },
        ];
        let top_len = write_index(&[&write_dict(&top_tpl)]).len();

        let charset_at = 4 + name_idx.len() + top_len + string_idx.len() + gsubrs_idx.len();
        let fdsel_at = charset_at + charset.len();
        let cs_at = fdsel_at + fdselect.len();
        let fda_at = cs_at + cs_idx.len();
        let p0_at = fda_at + fd_idx_len;
        let p1_at = p0_at + p_len; // 两个 Private DICT 紧邻，模仿实际 CID 字体排布
        let l0_at = p1_at + p_len;
        let l1_at = l0_at + lsubrs0_idx.len();

        let mut p0_dict = vec![Entry { op: 19, operands: vec![int5(l0_at - p0_at)] }];
        let mut p1_dict = vec![Entry { op: 19, operands: vec![int5(l1_at - p1_at)] }];
        let fd_entries = vec![
            vec![Entry { op: 18, operands: vec![int5(p_len), int5(p0_at)] }],
            vec![Entry { op: 18, operands: vec![int5(p_len), int5(p1_at)] }],
        ];
        let top_dict = vec![
            Entry { op: 15, operands: vec![int5(charset_at)] },
            Entry { op: 17, operands: vec![int5(cs_at)] },
            Entry { op: 1236, operands: vec![int5(fda_at)] },
            Entry { op: 1237, operands: vec![int5(fdsel_at)] },
        ];
        let fd_idx = write_index(&fd_entries.iter().map(|e| write_dict(e)).collect::<Vec<_>>().iter().map(|v| v.as_slice()).collect::<Vec<_>>());
        let mut cff = vec![1u8, 0, 4, 1];
        cff.extend_from_slice(&name_idx);
        cff.extend_from_slice(&write_index(&[&write_dict(&top_dict)]));
        cff.extend_from_slice(&string_idx);
        cff.extend_from_slice(&gsubrs_idx);
        cff.extend_from_slice(&charset);
        cff.extend_from_slice(&fdselect);
        cff.extend_from_slice(&cs_idx);
        cff.extend_from_slice(&fd_idx);
        cff.extend_from_slice(&write_dict(&mut p0_dict));
        cff.extend_from_slice(&write_dict(&mut p1_dict));
        cff.extend_from_slice(&lsubrs0_idx);
        cff.extend_from_slice(&lsubrs1_idx);

        let sfnt = wrap_cff_in_sfnt(cff, BTreeMap::from([(0x41u32, 1u16), (0x42u32, 2u16)]), 3);
        let out = subset(&sfnt, &[0x41]).unwrap();
        let parsed = Font::parse(&out).unwrap();
        let sub_cff = parsed.table(b"CFF ").unwrap();
        let n_idx = read_index(sub_cff, sub_cff[2] as usize).unwrap();
        let t_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len).unwrap();
        let top_parsed = parse_dict(t_idx.items[0]).unwrap();
        let s_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len + t_idx.len).unwrap();
        let g_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len + t_idx.len + s_idx.len).unwrap();
        assert_eq!(g_idx.items[0], &g0);
        assert_eq!(g_idx.items[1], &[11u8]); // 未达全局子程序已替换为 return

        let fda_parsed = read_index(sub_cff, int_value(&get(&top_parsed, 1236).unwrap().operands[0]).unwrap() as usize).unwrap();
        let fd0_priv_entry = get(&parse_dict(fda_parsed.items[0]).unwrap(), 18).unwrap().operands.clone();
        let fd0_priv = parse_private_block(sub_cff, int_value(&fd0_priv_entry[0]).unwrap() as usize, int_value(&fd0_priv_entry[1]).unwrap() as usize).unwrap();
        let fd0_subrs = fd0_priv.local_subrs.unwrap();
        assert_eq!(fd0_subrs.items[0], l0_0.as_slice());
        assert_eq!(fd0_subrs.items[1], l0_1.as_slice());
        assert_eq!(fd0_subrs.items[2], &[11u8]); // 大号未达局部子程序已裁剪

        let fd1_priv_entry = get(&parse_dict(fda_parsed.items[1]).unwrap(), 18).unwrap().operands.clone();
        let fd1_priv = parse_private_block(sub_cff, int_value(&fd1_priv_entry[0]).unwrap() as usize, int_value(&fd1_priv_entry[1]).unwrap() as usize).unwrap();
        assert!(fd1_priv.local_subrs.is_none()); // 未用 FD 的 LocalSubrs 已整池剔除，也无重复搬运
    }

    #[test]
    fn cff_dynamic_arithmetic_triggers_conservative_subr_fallback() {
        let name_idx = write_index(&[b"SynDyn"]);
        let string_idx = write_index(&[]);
        let g0 = [139u8, 139, 21, 11];
        let g1 = [142u8, 142, 21, 11];
        let gsubrs_idx = write_index(&[&g0, &g1]);

        let l0 = [140u8, 140, 21, 11];
        let l1 = [143u8, 143, 21, 11];
        let lsubrs_idx = write_index(&[&l0, &l1]);

        // GID 1：利用 12 10 (add) 动态计算子程序号并 callsubr
        let cs1 = vec![139u8 + 2 - 139, 139, 12, 10, 10, 14];
        let cs_idx = write_index(&[&[14u8], &cs1]);

        let p_tpl = vec![Entry { op: 19, operands: vec![int5(0)] }];
        let p_len = write_dict(&p_tpl).len();
        let top_tpl = vec![
            Entry { op: 17, operands: vec![int5(0)] },
            Entry { op: 18, operands: vec![int5(0), int5(0)] },
        ];
        let top_len = write_index(&[&write_dict(&top_tpl)]).len();
        let cs_at = 4 + name_idx.len() + top_len + string_idx.len() + gsubrs_idx.len();
        let p_at = cs_at + cs_idx.len();
        let mut p_dict = vec![Entry { op: 19, operands: vec![int5(p_len)] }];
        let top_dict = vec![
            Entry { op: 17, operands: vec![int5(cs_at)] },
            Entry { op: 18, operands: vec![int5(p_len), int5(p_at)] },
        ];
        let mut cff = vec![1u8, 0, 4, 1];
        cff.extend_from_slice(&name_idx);
        cff.extend_from_slice(&write_index(&[&write_dict(&top_dict)]));
        cff.extend_from_slice(&string_idx);
        cff.extend_from_slice(&gsubrs_idx);
        cff.extend_from_slice(&cs_idx);
        cff.extend_from_slice(&write_dict(&mut p_dict));
        cff.extend_from_slice(&lsubrs_idx);

        let sfnt = wrap_cff_in_sfnt(cff, BTreeMap::from([(0x41u32, 1u16)]), 2);
        let out = subset(&sfnt, &[0x41]).unwrap();
        let parsed = Font::parse(&out).unwrap();
        let sub_cff = parsed.table(b"CFF ").unwrap();
        let n_idx = read_index(sub_cff, sub_cff[2] as usize).unwrap();
        let t_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len).unwrap();
        let top_parsed = parse_dict(t_idx.items[0]).unwrap();
        let s_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len + t_idx.len).unwrap();
        let g_idx = read_index(sub_cff, sub_cff[2] as usize + n_idx.len + t_idx.len + s_idx.len).unwrap();
        assert_eq!(g_idx.items, vec![&g0[..], &g1[..]]);

        let priv_op = &get(&top_parsed, 18).unwrap().operands;
        let priv_blk = parse_private_block(sub_cff, int_value(&priv_op[0]).unwrap() as usize, int_value(&priv_op[1]).unwrap() as usize).unwrap();
        assert_eq!(priv_blk.local_subrs.unwrap().items, vec![&l0[..], &l1[..]]);
    }

    #[test]
    fn source_han_sans_sc_22_chars_subset_is_small_and_valid() {
        const HAN: &[u8] = include_bytes!("../../src/trust/fonts/SourceHanSansSC-Regular.otf");
        let sample: Vec<u32> = "这是一段廿二字的测试台词文本用于验证裁剪效果".chars().map(|c| c as u32).collect();
        assert_eq!(sample.len(), 22);
        let out = subset(HAN, &sample).unwrap();
        let font = Font::parse(&out).unwrap();
        assert!(font.tables.contains_key(b"CFF "));
        assert_eq!(checksum(&out), 0xB1B0_AFBA);
        assert_eq!(lookup(&out, &sample).unwrap().len(), 22);
        assert!(out.len() < 2 * 1024 * 1024, "22 字 CJK 子集应远小于 2 MiB，实际为 {} 字节", out.len());
        eprintln!("[font-subset] SourceHanSansSC-Regular.otf 22 字子集实测 {} 字节（原 {} 字节）", out.len(), HAN.len());
    }
}
