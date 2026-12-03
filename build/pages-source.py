#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""仅导出获准范围内的精确 Git 对象；工作树、索引和替换引用均不参与。"""
import argparse
import hashlib
import json
import os
import re
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
ALLOWLIST = Path(__file__).with_name("pages-source-allowlist.json")
MAX_BYTES = 100 * 1024 * 1024
COMMIT = re.compile(r"[a-f0-9]{40}")
NOTICES = {
    "LICENSE", "LICENSE-ADDITIONAL_TERMS-zh-CN.md",
    "LICENSE-ADDITIONAL_TERMS-en.md", "ASSETS_LICENSES.md",
}
PRIVATE_KEY = re.compile(rb"(?m)^-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\r?$")
FORBIDDEN_PARTS = {".git", ".github", ".gitlab", ".agents", ".codex", ".claude", ".agentdock"}
FORBIDDEN_NAMES = {
    "agents.md", "claude.md", "design.md", "design.txt", "设计文稿.md", "设计文稿.txt",
    "credentials", "credentials.json", "credentials.yaml", "credentials.yml",
    "secrets.json", "secrets.yaml", "secrets.yml",
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def safe_path(name):
    require(isinstance(name, str) and bool(name) and "\\" not in name
            and not any(ord(c) < 32 or ord(c) == 127 for c in name),
            "源码路径不合格")
    require(not PurePosixPath(name).is_absolute()
            and all(p not in ("", ".", "..") for p in name.split("/"))
            and all(c not in name for c in ':*?"<>|'),
            "源码路径含非法路径段")
    return name


def forbidden_path(name):
    parts = [part.casefold() for part in name.split("/")]
    base = parts[-1]
    return (bool(set(parts) & FORBIDDEN_PARTS) or base in FORBIDDEN_NAMES
            or base == ".env" or base.startswith(".env.")
            or base.startswith(("id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"))
            or base.endswith((".key", ".pem", ".p12", ".pfx", ".jks", ".keystore")))


def load_allowlist():
    require(ALLOWLIST.is_file() and not ALLOWLIST.is_symlink(), "缺少批准的源码范围")
    raw = ALLOWLIST.read_bytes()
    require(len(raw) <= 64 * 1024, "源码范围清单超出预算")
    policy = json.loads(raw)
    require(isinstance(policy, dict) and set(policy) == {"schema", "prefixes", "files"}
            and policy["schema"] == 1, "源码范围清单格式不合格")
    require(isinstance(policy["prefixes"], list) and isinstance(policy["files"], list),
            "源码范围清单须显式列出目录和文件")
    prefixes, files = policy["prefixes"], policy["files"]
    require(all(isinstance(p, str) and p.endswith("/") for p in prefixes), "目录前缀须以斜线结束")
    for prefix in prefixes:
        safe_path(prefix[:-1])
        require(not forbidden_path(prefix[:-1]), "目录前缀超出公开范围")
    for name in files:
        safe_path(name)
        require(not forbidden_path(name), "明确文件超出公开范围")
    require(len(set(prefixes)) == len(prefixes) and len(set(files)) == len(files),
            "源码范围清单存在重复")
    require(NOTICES <= set(files), "源码范围清单缺少四份原始许可")
    return prefixes, set(files)


def git(repo, *args, stdout=subprocess.PIPE):
    # 防止外部 Git 环境把命令重定向到另一个仓库；不更改任何 Git 配置。
    env = dict(os.environ)
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
                 "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
        env.pop(name, None)
    env["GIT_OPTIONAL_LOCKS"] = "0"
    result = subprocess.run(
        ["git", "--no-replace-objects", "-C", str(repo), *args],
        stdout=stdout, stderr=subprocess.PIPE, env=env, timeout=120,
    )
    require(result.returncode == 0, "无法读取指定 Git 对象或生成源码归档")
    return result.stdout


def selected_entries(repo, commit):
    require(isinstance(commit, str) and COMMIT.fullmatch(commit), "须提供完整的 40 位提交标识")
    require(git(repo, "cat-file", "-t", commit).strip() == b"commit", "来源必须是精确提交对象")
    prefixes, files = load_allowlist()
    entries = {}
    folded = set()
    total = 0
    for record in git(repo, "ls-tree", "-r", "-l", "-z", "--full-tree", commit).split(b"\0"):
        if not record:
            continue
        metadata, raw_name = record.split(b"\t", 1)
        try:
            name = raw_name.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ValueError("Git 树含不可辨识的路径编码") from exc
        if name not in files and not any(name == p[:-1] or name.startswith(p) for p in prefixes):
            continue
        safe_path(name)
        require(not forbidden_path(name), "获准目录内含禁止公开的路径")
        mode, kind, oid, size = metadata.split()
        require(mode in (b"100644", b"100755") and kind == b"blob",
                "对应源码拒绝符号链接、子模块和特殊文件")
        require(name.casefold() not in folded, "源码路径在大小写不敏感文件系统上冲突")
        folded.add(name.casefold())
        count = int(size)
        total += count
        require(0 <= count <= MAX_BYTES and total <= MAX_BYTES, "对应源码超出 100 MiB 预算")
        entries[name] = {"mode": mode.decode(), "oid": oid.decode(), "bytes": count}
    require(NOTICES <= set(entries), "指定提交缺少四份原始许可")
    paths = sorted(set(entries) & files)
    paths += [p[:-1] for p in prefixes if any(name.startswith(p) for name in entries)]
    return entries, paths


def verify_zip(archive, commit, entries):
    """逐条校验归档元数据、许可及所有解压字节对应的 Git blob。"""
    require(archive.is_file() and not archive.is_symlink(), "源码归档须为普通文件")
    size = archive.stat().st_size
    require(0 < size <= MAX_BYTES, "源码归档超出 100 MiB 预算")
    directories = {str(parent) + "/" for name in entries
                   for parent in PurePosixPath(name).parents if str(parent) != "."}
    expected = set(entries) | directories
    seen = set()
    with zipfile.ZipFile(archive) as z:
        require(z.comment == commit.encode("ascii"), "源码归档的提交绑定不符")
        # 拒绝多卷、尾随数据和未计入归档目录的前缀；本产物不需要 ZIP64。
        with archive.open("rb") as f:
            require(size >= 62, "源码归档结构不完整")
            f.seek(-62, os.SEEK_END)
            footer = f.read(62)
        signature, disk, start_disk, disk_count, count, central_size, offset, comment_size = struct.unpack("<4s4H2LH", footer[:22])
        require(signature == b"PK\x05\x06" and disk == start_disk == 0
                and disk_count == count == len(z.infolist())
                and offset + central_size == size - 62 and comment_size == 40
                and footer[22:] == commit.encode("ascii"), "源码归档目录或结束记录不合格")
        require(bool(z.infolist()) and min(i.header_offset for i in z.infolist()) == 0,
                "源码归档含未登记的前缀")
        for item in z.infolist():
            name = item.filename
            safe_path(name[:-1] if item.is_dir() else name)
            require(item.orig_filename == name and name not in seen, "源码归档含重复或截断路径")
            require(name in expected, "源码归档含未批准路径")
            require(not item.flag_bits & 1 and not item.comment, "源码归档不得加密或含额外条目注释")
            require(item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                    "源码归档压缩方式不合格")
            seen.add(name)
            if item.is_dir():
                require(name in directories and item.file_size == 0
                        and item.create_system == 0 and item.external_attr == 16,
                        "源码归档目录模式不合格")
                continue
            entry = entries[name]
            # git archive 的普通文件使用 DOS 普通模式，可执行文件保留 Unix 100755。
            system, attrs = (3, (stat.S_IFREG | 0o755) << 16) if entry["mode"] == "100755" else (0, 0)
            require(item.create_system == system and item.external_attr == attrs,
                    "源码归档文件模式与 Git 对象不符")
            require(item.file_size == entry["bytes"], "源码归档文件大小与 Git 对象不符")
            blob = hashlib.sha1(b"blob " + str(entry["bytes"]).encode() + b"\0")
            count = 0
            tail = b""
            with z.open(item) as stream:
                while block := stream.read(64 * 1024):
                    count += len(block)
                    require(count <= entry["bytes"], "源码归档解压字节超出 Git 对象")
                    require(not PRIVATE_KEY.search(tail + block), "对应源码中检测到私钥材料")
                    tail = (tail + block)[-256:]
                    blob.update(block)
            require(count == entry["bytes"] and blob.hexdigest() == entry["oid"],
                    "源码归档内容与 Git blob 不符")
        require(seen == expected, "源码归档缺少获准文件或目录")
    with archive.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    return {"commit": commit, "sha256": digest, "bytes": size, "files": len(entries)}


def verify_archive(repo, commit, archive):
    """重新读取指定提交的批准范围，验证已有源码 ZIP。"""
    entries, _ = selected_entries(Path(repo), commit)
    return verify_zip(Path(archive), commit, entries)


def export_source(repo, commit, output):
    """生成并完整验证后以不可覆盖方式公开输出，失败不留下部分归档。"""
    repo, output = Path(repo), Path(output).absolute()
    require(not os.path.lexists(output), "输出路径已经存在，拒绝覆盖")
    require(output.parent.is_dir(), "输出目录不存在")
    entries, paths = selected_entries(repo, commit)
    with tempfile.TemporaryDirectory(prefix=".pages-source-", dir=output.parent) as temporary:
        archive = Path(temporary) / "source.zip"
        with archive.open("xb") as f:
            git(repo, "archive", "--format=zip", commit, "--",
                *[":(literal)" + path for path in paths], stdout=f)
        result = verify_zip(archive, commit, entries)
        # 同一文件系统内建立新名字；并发创建、文件或符号链接均不覆盖。
        os.link(archive, output)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = export_source(ROOT, args.commit, args.out)
    except (ValueError, OSError, subprocess.SubprocessError, zipfile.BadZipFile, RuntimeError) as exc:
        print("对应源码导出失败：" + str(exc), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
