#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""用独立 Git 对象和原创小夹具验证源码导出，不读取私有设计或调用网络。"""
import copy
import hashlib
import importlib.util
import json
import os
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("pages_source", ROOT / "build/pages-source.py")
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)


class SourceExport(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="weftale-source-test-")
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.repo = self.base / "repo"
        self.repo.mkdir()
        self.git("init", "--quiet", "--initial-branch=main")
        self.public = {
            "LICENSE": b"Original license\r\nDo not normalize.\r\n",
            "LICENSE-ADDITIONAL_TERMS-zh-CN.md": "原创许可夹具：中文。\n".encode(),
            "LICENSE-ADDITIONAL_TERMS-en.md": b"Original additional terms.\n",
            "ASSETS_LICENSES.md": b"Original notices and attributions.\n",
            "README.md": b"Approved source instructions.\n",
            "src/core/app.ts": "export const text = '原创夹具';\n".encode(),
            "src/tools/run.sh": b"#!/bin/sh\nexit 0\n",
            "builtin/sample/entry.js": b"export const sample = 1;\n",
            "public/brand.png": b"\x89PNG\r\n\x1a\n\x00fixture",
            "schema/story.json": b'{"type":"object"}\n',
            "acgcore/src/lib.rs": b"pub fn example() {}\n",
            "build/web.mjs": b"export const fixture = true;\n",
            "docs-site/.vitepress/theme/style.css": b"body { color: inherit; }\n",
            "docs-site/.vitepress/theme/toggle.ts": b"export const toggle = true;\n",
            "docs-site/public/brand/icon-256.png": b"approved icon 256",
            "docs-site/public/brand/icon-32.png": b"approved icon 32",
            "keys/root.pub": b"approved public verification key\n",
            "keys/signing-list.json": b'{"keys":[]}\n',
        }
        self.excluded = {
            "AGENTS.md": b"Not part of corresponding source.\n",
            "DESIGN.md": b"Private design fixture.\n",
            ".github/workflows/private.yml": b"name: excluded\n",
            "docs-site/docs/private.md": b"Unapproved documentation fixture.\n",
            "build/not-approved.py": b"raise SystemExit()\n",
            "repo-docs/private.md": b"Excluded guide fixture.\n",
            "keys/local.key": b"Excluded credential fixture, not a real key.\n",
        }
        for name, data in {**self.public, **self.excluded}.items():
            self.put(name, data)
        (self.repo / "src/tools/run.sh").chmod(0o755)
        self.commit_count = 0
        self.head = None
        self.commit = self.commit_tree()

    def git(self, *args, input=None):
        env = dict(os.environ)
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
                     "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"):
            env.pop(name, None)
        result = subprocess.run(
            ["git", "--no-replace-objects", "-C", str(self.repo),
             "-c", "user.name=Source fixture", "-c", "user.email=fixture@example.invalid",
             "-c", "commit.gpgsign=false", *args],
            input=input, capture_output=True, check=True, env=env, timeout=30,
        )
        return result.stdout.strip()

    def put(self, name, data):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def commit_tree(self):
        # 仅在本测试临时仓库建立对象，不执行项目提交钩子或改写真实仓库。
        self.git("add", "--all", ".")
        tree = self.git("write-tree").decode()
        self.commit_count += 1
        args = ["commit-tree", tree, "-m", "独立源码导出夹具 " + str(self.commit_count)]
        if self.head:
            args += ["-p", self.head]
        self.head = self.git(*args).decode()
        self.git("update-ref", "refs/heads/main", self.head)
        return self.head

    def export(self, name="source.zip", commit=None):
        path = self.base / name
        result = m.export_source(self.repo, commit or self.commit, path)
        return path, result

    def rewrite(self, source, target, change=None, extra=None, comment=None):
        with zipfile.ZipFile(source) as old, zipfile.ZipFile(target, "w") as new:
            new.comment = old.comment if comment is None else comment
            members = [(copy.copy(info), old.read(info)) for info in old.infolist()]
            if extra is not None:
                members.append(extra)
            for info, data in members:
                if change is not None:
                    item = change(info, data)
                    if item is None:
                        continue
                    info, data = item
                attrs = info.external_attr
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    new.writestr(info, data)
                # zipfile 自动填充的权限不是 git archive 的普通文件模式。
                new.filelist[-1].external_attr = attrs

    def test_exact_committed_bytes_modes_and_approved_new_code(self):
        self.put("src/core/app.ts", b"unstaged change\n")
        self.put("src/untracked.ts", b"untracked change\n")
        self.put("README.md", b"staged change\n")
        self.git("add", "README.md")
        path, result = self.export()
        self.assertEqual(set(result), {"commit", "sha256", "bytes", "files"})
        self.assertEqual(result["commit"], self.commit)
        self.assertEqual(result["files"], len(self.public))
        self.assertEqual(result["bytes"], path.stat().st_size)
        self.assertEqual(result["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
        with zipfile.ZipFile(path) as z:
            files = {i.filename: z.read(i) for i in z.infolist() if not i.is_dir()}
            self.assertEqual(files, self.public)
            self.assertEqual(z.comment, self.commit.encode())
            self.assertEqual(z.getinfo("src/tools/run.sh").external_attr >> 16, stat.S_IFREG | 0o755)
        self.assertEqual(m.verify_archive(self.repo, self.commit, path), result)

    def test_replace_reference_cannot_change_requested_commit(self):
        self.put("src/core/app.ts", b"newer committed version\n")
        newer = self.commit_tree()
        self.git("replace", self.commit, newer)
        path, _ = self.export()
        with zipfile.ZipFile(path) as z:
            self.assertEqual(z.read("src/core/app.ts"), self.public["src/core/app.ts"])
            self.assertEqual(z.comment, self.commit.encode())
        with self.assertRaises(ValueError):
            m.verify_archive(self.repo, newer, path)

    def test_output_file_directory_or_symlink_is_never_overwritten(self):
        target = self.base / "keep"
        target.write_bytes(b"preserve this file")
        directory = self.base / "directory"
        directory.mkdir()
        link = self.base / "link"
        link.symlink_to(target)
        for path in (target, directory, link):
            with self.subTest(path=path.name), self.assertRaises(ValueError):
                m.export_source(self.repo, self.commit, path)
        self.assertEqual(target.read_bytes(), b"preserve this file")
        self.assertTrue(directory.is_dir())
        self.assertTrue(link.is_symlink())

    def test_requires_full_commit_object_and_all_original_licenses(self):
        tree = self.git("rev-parse", self.commit + "^{tree}").decode()
        for revision in ("HEAD", self.commit[:12], self.commit.upper(), tree):
            with self.subTest(revision=revision), self.assertRaises(ValueError):
                m.export_source(self.repo, revision, self.base / "bad.zip")
        (self.repo / "LICENSE").unlink()
        missing = self.commit_tree()
        with self.assertRaisesRegex(ValueError, "四份原始许可"):
            m.export_source(self.repo, missing, self.base / "missing.zip")
        self.assertFalse((self.base / "missing.zip").exists())

    def test_rejects_selected_symlink_and_gitlink(self):
        link = self.repo / "src/link"
        link.symlink_to("../LICENSE")
        linked = self.commit_tree()
        with self.assertRaisesRegex(ValueError, "符号链接"):
            m.export_source(self.repo, linked, self.base / "link.zip")
        link.unlink()
        self.git("add", "--all", ".")
        self.git("update-index", "--add", "--cacheinfo", "160000," + self.commit + ",src/vendor")
        tree = self.git("write-tree").decode()
        submodule = self.git("commit-tree", tree, "-m", "独立子模块夹具").decode()
        with self.assertRaisesRegex(ValueError, "子模块"):
            m.export_source(self.repo, submodule, self.base / "submodule.zip")

    def test_forbidden_files_inside_automatic_prefixes_fail_closed(self):
        for name in ("src/AGENTS.md", "builtin/.github/workflows/ci.yml", "public/local.key", "src/.env"):
            with self.subTest(name=name):
                self.put(name, b"excluded fixture")
                commit = self.commit_tree()
                with self.assertRaisesRegex(ValueError, "禁止公开"):
                    m.export_source(self.repo, commit, self.base / "blocked.zip")
                (self.repo / name).unlink()
        self.assertFalse((self.base / "blocked.zip").exists())

    def test_private_key_material_and_budget_are_rejected(self):
        self.put("src/key-fixture.txt", b"-----BEGIN PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----\n")
        commit = self.commit_tree()
        with self.assertRaisesRegex(ValueError, "私钥材料"):
            m.export_source(self.repo, commit, self.base / "key.zip")
        (self.repo / "src/key-fixture.txt").unlink()
        self.put("src/oversize.bin", b"x" * 8192)
        large = self.commit_tree()
        self.assertEqual(m.MAX_BYTES, 100 * 1024 * 1024)
        with patch.object(m, "MAX_BYTES", 4096), self.assertRaisesRegex(ValueError, "预算"):
            m.export_source(self.repo, large, self.base / "large.zip")
        self.assertFalse((self.base / "key.zip").exists())
        self.assertFalse((self.base / "large.zip").exists())

    def test_git_archive_attributes_cannot_omit_or_substitute_blobs(self):
        for attribute in ("export-ignore", "export-subst"):
            with self.subTest(attribute=attribute):
                self.put(".gitattributes", ("src/core/app.ts " + attribute + "\n").encode())
                self.put("src/core/app.ts", b"$Format:%H$\n")
                commit = self.commit_tree()
                with self.assertRaises(ValueError):
                    m.export_source(self.repo, commit, self.base / (attribute + ".zip"))
                self.assertFalse((self.base / (attribute + ".zip")).exists())

    def test_verifier_checks_content_commit_members_and_modes(self):
        original, _ = self.export()
        normal = self.base / "reencoded.zip"
        self.rewrite(original, normal)
        m.verify_archive(self.repo, self.commit, normal)
        tampered = self.base / "tampered.zip"
        self.rewrite(original, tampered, change=lambda i, b: (i, b"X" * len(b)) if i.filename == "LICENSE" else (i, b))
        with self.assertRaisesRegex(ValueError, "Git blob"):
            m.verify_archive(self.repo, self.commit, tampered)
        wrong_commit = self.base / "wrong-commit.zip"
        self.rewrite(original, wrong_commit, comment=b"a" * 40)
        with self.assertRaisesRegex(ValueError, "提交绑定"):
            m.verify_archive(self.repo, self.commit, wrong_commit)
        wrong_mode = self.base / "wrong-mode.zip"
        def symlink_mode(info, data):
            if info.filename == "LICENSE":
                info.create_system = 3
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            return info, data
        self.rewrite(original, wrong_mode, change=symlink_mode)
        with self.assertRaisesRegex(ValueError, "文件模式"):
            m.verify_archive(self.repo, self.commit, wrong_mode)
        with zipfile.ZipFile(original) as z:
            template = copy.copy(z.getinfo("LICENSE"))
            duplicate = (copy.copy(template), z.read("LICENSE"))
        for label, name in (("duplicate", "LICENSE"), ("traversal", "src/../private.txt"),
                            ("absolute", "/private.txt"), ("unexpected", ".github/workflows/private.yml")):
            extra = copy.copy(template)
            extra.filename = name
            bad = self.base / (label + ".zip")
            self.rewrite(original, bad, extra=duplicate if label == "duplicate" else (extra, b"fixture"))
            with self.subTest(label=label), self.assertRaises(ValueError):
                m.verify_archive(self.repo, self.commit, bad)

    def test_verifier_rejects_encryption_and_trailing_data(self):
        original, _ = self.export()
        raw = bytearray(original.read_bytes())
        central = raw.index(b"PK\x01\x02")
        struct.pack_into("<H", raw, central + 8, struct.unpack_from("<H", raw, central + 8)[0] | 1)
        local = raw.index(b"PK\x03\x04")
        struct.pack_into("<H", raw, local + 6, struct.unpack_from("<H", raw, local + 6)[0] | 1)
        encrypted = self.base / "encrypted.zip"
        encrypted.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, "加密"):
            m.verify_archive(self.repo, self.commit, encrypted)
        trailing = self.base / "trailing.zip"
        trailing.write_bytes(original.read_bytes() + b"unregistered bytes")
        with self.assertRaises(ValueError):
            m.verify_archive(self.repo, self.commit, trailing)

    def test_cli_reports_verified_json_without_exporting_uncommitted_helpers(self):
        shutil.copyfile(ROOT / "build/pages-source.py", self.repo / "build/pages-source.py")
        shutil.copyfile(ROOT / "build/pages-source-allowlist.json", self.repo / "build/pages-source-allowlist.json")
        output = self.base / "cli.zip"
        result = subprocess.run(
            [sys.executable, str(self.repo / "build/pages-source.py"), "--commit", self.commit, "--out", str(output)],
            cwd=self.base, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["files"], len(self.public))
        self.assertEqual(report, m.verify_archive(self.repo, self.commit, output))


if __name__ == "__main__":
    unittest.main()
