#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""公开仓库双源预览发布回归：确定性 trust 构建对照、单版本站点组装、回执核对与只读在线期望校验。"""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


M = load_module("pages_preview_subject", ROOT / "build/pages-preview.py")
VERIFY = load_module("pages_live_verify", ROOT / "test/research/pages-live/verify.py")

REPO = "example/weftale"
COMMIT = "a" * 40
BUILD_DATE = "2026.12.08"
ORIGINS = {"shell": "https://weftale.example", "trust": "https://trust.weftale.example"}


def put(root, name, text):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf8")


def build_raw_fixtures(base):
    raw = base / "runtime"
    editor = base / "editor"
    scope_id = "b" * 64
    for folder, role in ((raw, "runtime"), (editor, "editor")):
        put(folder, "pages-build.json", json.dumps({"target": role, "origins": ORIGINS}))
        put(folder, "rpm.json", json.dumps({
            "buildChannel": "release",
            "buildId": f"{BUILD_DATE}-{COMMIT[:8]}",
            "manifestHash": "fixture",
        }))
        put(folder, "web-shell.csp", "default-src 'self'; script-src 'self'; frame-src " + ORIGINS["trust"])
        put(folder, "web-trust.csp", "default-src 'self'; frame-ancestors " + ORIGINS["shell"])
        put(folder, "codec-sandbox.csp", "default-src 'none'")
    for folder in (raw, editor, raw / "offline-app" / scope_id, raw / "offline-trust" / scope_id):
        put(folder, "licenses/runtime-dependencies.txt", "third-party license fixture")
    put(raw, "index.html", "<html><head></head><body>runtime</body></html>")
    put(raw, f"offline-app/{scope_id}/rpm.json", "{}")
    put(raw, f"offline-trust/{scope_id}/trust.html", "<html><head></head><body>trust</body></html>")
    put(editor, "editor.html", "<html><head></head><body>editor</body></html>")
    put(editor, "assets/editor.js", "export const value = 'editor';")
    put(editor, ".vite/manifest.json", json.dumps({"editor.html": {"file": "assets/editor.js"}}))
    return raw, editor


class PublicPreviewTests(unittest.TestCase):
    def test_stage_and_trust_only_deterministic_match(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw, editor = build_raw_fixtures(root / "raw")
            work = root / "work"
            out = root / "site"
            with patch.dict(os.environ, {"GITHUB_OUTPUT": ""}):
                M.stage(
                    commit=COMMIT,
                    build_date=BUILD_DATE,
                    shell_origin=ORIGINS["shell"],
                    trust_origin=ORIGINS["trust"],
                    docs_url="https://docs.example/weftale/",
                    shop_url="https://shop.example/",
                    repo=REPO,
                    work=work,
                    out=out,
                    runtime_dir=raw,
                    editor_dir=editor,
                    skip_git_check=True,
                    skip_signature_check=True,
                )

            # 无 --trust-only 的 stage 与独立仓库用的 --trust-only 产出必须完全字节一致。
            trust_only = root / "trust-only"
            subprocess.run(
                [
                    "node",
                    str(ROOT / "build/pages-stage.mjs"),
                    "--trust-only",
                    f"--runtime={raw}",
                    f"--out={trust_only}",
                ],
                check=True,
                cwd=ROOT,
                stdout=subprocess.DEVNULL,
            )
            trust_meta = M.read_json(trust_only / "trust-versions.json")
            expected = M.read_json(work / "expected-release.json")
            self.assertEqual(trust_meta["trust"], expected["versions"]["trust"])
            receipt_bytes, files = M.compute_trust_receipt(
                trust_only / "trust", COMMIT, trust_meta["trust"]["version"]
            )
            self.assertEqual(M.sha256_bytes(receipt_bytes), expected["trustReceiptSha256"])
            self.assertEqual(files, expected["trustFiles"])

            # 站点只包含单版本离线应用、固定公开回执和公开仓库源码页，不含任何源码/候选 ZIP 或文档移交目录。
            zips = list(out.rglob("*.zip"))
            self.assertEqual(zips, [])
            self.assertFalse((out / "central-docs-transfer").exists())
            home_html = (out / "index.html").read_text(encoding="utf8")
            self.assertIn("进入扩展商店", home_html)
            self.assertIn("https://shop.example/", home_html)
            src_html = (out / "corresponding-source/index.html").read_text(encoding="utf8")
            self.assertIn("https://shop.example/", src_html)
            self.assertIn(f"https://github.com/{REPO}/tree/{COMMIT}", src_html)
            self.assertIn(f"https://github.com/{REPO}/archive/{COMMIT}.zip", src_html)
            for notice in M.NOTICES:
                self.assertTrue((out / "corresponding-source" / COMMIT / notice).is_file())

            # live verify.py 必须完全兼容 stage 生成的 expected-release.json
            loaded = VERIFY.load_expectations(work / "expected-release.json")
            self.assertEqual(loaded, M.read_json(out / "experience-release.json"))

    def test_promote_trust_verify_final_and_live_config(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            raw, editor = build_raw_fixtures(root / "raw")
            work = root / "work"
            out = root / "site"
            with patch.dict(os.environ, {"GITHUB_OUTPUT": ""}):
                M.stage(
                    commit=COMMIT,
                    build_date=BUILD_DATE,
                    shell_origin=ORIGINS["shell"],
                    trust_origin=ORIGINS["trust"],
                    docs_url="",
                    repo=REPO,
                    work=work,
                    out=out,
                    runtime_dir=raw,
                    editor_dir=editor,
                    skip_git_check=True,
                    skip_signature_check=True,
                )

            expected = M.read_json(work / "expected-release.json")
            staged_trust = work / "staged/trust"
            receipt_bytes = M.canonical_json({
                "schema": 1,
                "commit": COMMIT,
                "trustVersion": expected["versions"]["trust"]["version"],
                "files": expected["trustFiles"],
            })

            live_routes = {
                ORIGINS["trust"] + "/release-receipt.json": receipt_bytes,
                ORIGINS["shell"] + "/experience-release.json": (out / "experience-release.json").read_bytes(),
                **{
                    ORIGINS["trust"] + "/" + rel: (staged_trust / rel).read_bytes()
                    for rel in expected["trustFiles"]
                },
            }

            def fake_fetch(url, *, missing=False, limit=M.MAX_JSON):
                value = live_routes.get(url)
                if isinstance(value, list):
                    value = value.pop(0) if len(value) > 1 else value[0]
                if value is None:
                    if missing:
                        return None
                    raise OSError("404: " + url)
                return value

            # 1. 公网回执已一致时，promote-trust 保持幂等且不触发工作流派发
            with patch.object(M, "fetch_public", side_effect=fake_fetch), \
                    patch.object(M, "api", side_effect=AssertionError("幂等命中不应派发工作流")):
                M.promote_trust(work)
            M.verify_trust_target = None

            # 2. 公网尚未更新时，自动派发 trust-weftale 确定性构建工作流并等待收敛
            dispatches = []
            live_routes[ORIGINS["trust"] + "/release-receipt.json"] = [None, receipt_bytes]

            def fake_api(endpoint, *, method="GET", payload=None, token=None):
                dispatches.append((endpoint, method, payload, token))
                return None

            with patch.dict(os.environ, {"PREVIEW_TRUST_REPOSITORY": "trust-weftale", "PREVIEW_EVENT_TOKEN": "tok"}), \
                    patch.object(M, "fetch_public", side_effect=fake_fetch), \
                    patch.object(M, "api", side_effect=fake_api), \
                    patch.object(M.time, "sleep"):
                M.promote_trust(work, timeout=60, interval=1)

            self.assertEqual(len(dispatches), 1)
            self.assertEqual(dispatches[0][0], "repos/example/trust-weftale/actions/workflows/preview-pages.yml/dispatches")
            self.assertEqual(dispatches[0][2], {
                "ref": "main",
                "inputs": {
                    "source_commit": COMMIT,
                    "build_date": BUILD_DATE,
                    "trust_version": expected["versions"]["trust"]["version"],
                    "receipt_sha256": expected["trustReceiptSha256"],
                },
            })

            # 3. 临部署验证、最终回执验证和 live-config 导出
            live_routes[ORIGINS["trust"] + "/release-receipt.json"] = receipt_bytes
            with patch.object(M, "fetch_public", side_effect=fake_fetch):
                M.verify_trust(work)
                M.verify_final(work, timeout=10, interval=1)
                with patch.dict(os.environ, {"GITHUB_OUTPUT": ""}):
                    M.live_config(ORIGINS["shell"], root / "live-cfg")
            self.assertEqual(
                VERIFY.load_expectations(root / "live-cfg/expected-release.json"),
                M.read_json(out / "experience-release.json"),
            )

            # 4. 公网信任文件被篡改或回执摘要不一致时必须 fail-closed 拒绝
            tampered = dict(live_routes)
            worker_key = ORIGINS["trust"] + "/offline-trust/" + expected["versions"]["trust"]["version"] + "/worker.js"
            tampered[worker_key] = b"tampered"
            with patch.object(M, "fetch_public", side_effect=lambda u, **kw: tampered.get(u)), \
                    self.assertRaisesRegex(ValueError, "文件摘要不符"):
                M.promote_trust(work)

            bad_receipt_routes = dict(live_routes)
            bad_receipt_routes[ORIGINS["trust"] + "/release-receipt.json"] = M.canonical_json({
                **json.loads(receipt_bytes),
                "commit": "f" * 40,
            })
            with patch.object(M, "fetch_public", side_effect=lambda u, **kw: bad_receipt_routes.get(u)), \
                    self.assertRaisesRegex(ValueError, "摘要不符"):
                M.live_config(ORIGINS["shell"], root / "bad-cfg")

    def test_duplicate_json_keys_and_unsigned_commit_rejected(self):
        with self.assertRaisesRegex(ValueError, "重复字段"):
            M.parse_json(b'{"a":1,"a":2}')
        fake_item = {"sha": COMMIT, "commit": {"verification": {"verified": False}}}
        with patch.object(M, "api", return_value=fake_item), \
                self.assertRaisesRegex(ValueError, "有效签名"):
            M.verified_commit(REPO, COMMIT)


if __name__ == "__main__":
    unittest.main(verbosity=2)
