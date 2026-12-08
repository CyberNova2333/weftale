#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""预览发布回归：原创小夹具、本地 Node 重组与模拟远端；不下载、不部署。"""
import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]

def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result

M = module("preview_test_subject", ROOT / "build/pages-preview.py")
F = module("preview_publication_fixture", ROOT / "test/host/pages-publish-test.py")
BASE = "a" * 40
CANDIDATE = "c" * 40
CONTROLLER = "d" * 40
REPOSITORY = "example/project"
MARKER = b"/* fixed-candidate-renderer */"

def raw(path):
    return path.read_bytes()

def rewrite_zip(path, change, comment=None):
    with zipfile.ZipFile(path) as archive:
        entries = [(item, archive.read(item)) for item in archive.infolist()]
        old_comment = archive.comment
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for item, data in entries:
            value = change(item.filename, data)
            if value is not None:
                archive.writestr(item, value)
        archive.comment = old_comment if comment is None else comment

def enhance_source(packet, lock, identity):
    commit = lock["commit"]
    with zipfile.ZipFile(packet) as archive:
        source_bytes = archive.read("sources/" + commit + ".zip")
    source = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source_bytes)) as original, zipfile.ZipFile(source, "w", compression=zipfile.ZIP_DEFLATED) as target:
        for item in original.infolist():
            target.writestr(item, original.read(item))
        for name in sorted(M.RENDER_FILES):
            data = raw(ROOT / name)
            if commit == CANDIDATE and name.endswith("/style.css"):
                data += b"\n" + MARKER + b"\n"
            target.writestr(name, data)
        target.comment = commit.encode("ascii")
    data = source.getvalue()
    rewrite_zip(packet, lambda name, old: data if name == "sources/" + commit + ".zip" else old)
    lock = copy.deepcopy(lock)
    lock["mode"] = "experience"
    lock["sources"][-1] = {"commit": commit, "sha256": M.sha(data), "bytes": len(data)}
    lock["asset"] = M.description(packet, identity)
    return lock

def receipt_for(plan, phase, *, ready=False):
    base = plan["base"] if phase == "pending" else plan["candidate"]
    result = {
        "schema": 1, "mode": "experience", "commit": base["commit"],
        "packageSha256": base["asset"]["sha256"],
        "retained": copy.deepcopy(plan["baseReceipt"]["retained"] if phase == "pending" else plan["retained"]),
        "sources": copy.deepcopy(plan["candidate"]["sources"]),
        "trustReceiptSha256": plan["trustReceiptSha256"] if ready or phase == "experience" else plan["baseReceipt"]["trustReceiptSha256"],
    }
    if phase == "pending":
        result["pending"] = {k: M.candidate_identity(plan)[k] for k in ("commit", "packageSha256", "trustReceiptSha256")}
    return result

def asset_metadata(spec, name):
    return {"id": spec["id"], "size": spec["bytes"], "digest": "sha256:" + spec["sha256"], "state": "uploaded", "name": name}

class OutputValues(unittest.TestCase):
    """直接检查真实输出函数，避免发布夹具的输出 Mock 掩盖环境文件回归。"""
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="weftale-preview-output-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def assert_rejected_without_write(self, values):
        previous = b"already=preserved\n"
        for exists in (False, True):
            output = self.root / ("existing-output" if exists else "missing-output")
            if exists:
                output.write_bytes(previous)
            else:
                self.assertFalse(output.exists())
            captured = io.StringIO()
            with self.subTest(existing_output=exists), \
                    patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}), \
                    contextlib.redirect_stdout(captured), \
                    self.assertRaisesRegex(ValueError, "输出字段不合格"):
                M.output_values(**values)
            if exists:
                self.assertEqual(output.read_bytes(), previous)
            else:
                self.assertFalse(output.exists())
            self.assertEqual(captured.getvalue(), "")

    def test_accepts_package_sha256_and_package_bytes_in_real_output_file(self):
        output = self.root / "github-output"
        output.write_bytes(b"already=preserved\n")
        digest = "c" * 64
        captured = io.StringIO()
        with patch.dict(os.environ, {"GITHUB_OUTPUT": str(output)}), contextlib.redirect_stdout(captured):
            M.output_values(package_sha256=digest, package_bytes=321, _artifact2="ready")
        self.assertEqual(output.read_bytes(),
                         ("already=preserved\npackage_sha256=" + digest +
                          "\npackage_bytes=321\n_artifact2=ready\n").encode("utf8"))
        self.assertEqual(json.loads(captured.getvalue()),
                         {"package_sha256": digest, "package_bytes": 321, "_artifact2": "ready"})

    def test_invalid_field_does_not_leave_partial_output(self):
        for name in ("", "2package", "Package_sha256", "package-sha256", "package sha256",
                     "package=sha256", "package\nsha256", "package\rsha256", "字段"):
            with self.subTest(name=name):
                self.assert_rejected_without_write({"package_bytes": 321, name: "rejected"})

    def test_cr_and_lf_values_do_not_leave_partial_output(self):
        for value in ("ready\ninjected=1", "ready\rinjected=1", "ready\r\ninjected=1"):
            with self.subTest(value=value):
                self.assert_rejected_without_write({"package_bytes": 321, "package_sha256": value})

    def test_missing_or_empty_output_still_validates_fields_and_values(self):
        for configured in (None, ""):
            for invalid in ({"package-sha256": "rejected"}, {"package_sha256": "x\ny"},
                            {"package_sha256": "x\ry"}):
                captured = io.StringIO()
                with self.subTest(configured=configured, invalid=invalid), patch.dict(os.environ), \
                        contextlib.redirect_stdout(captured):
                    os.environ.pop("GITHUB_OUTPUT", None)
                    if configured is not None:
                        os.environ["GITHUB_OUTPUT"] = configured
                    with self.assertRaisesRegex(ValueError, "输出字段不合格"):
                        M.output_values(package_bytes=321, **invalid)
                self.assertEqual(captured.getvalue(), "")

    def test_missing_output_prints_valid_values(self):
        captured = io.StringIO()
        with patch.dict(os.environ), contextlib.redirect_stdout(captured):
            os.environ.pop("GITHUB_OUTPUT", None)
            M.output_values(package_sha256="c" * 64, package_bytes=321)
        self.assertEqual(json.loads(captured.getvalue()),
                         {"package_sha256": "c" * 64, "package_bytes": 321})

class Preview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory(prefix="weftale-preview-fixtures-")
        root = Path(cls.folder.name)
        docs, base_packet, base_lock = F.fixture(root / "base", commit=BASE, label="旧版本原创夹具")
        base_lock = enhance_source(base_packet, base_lock, 11)
        source_ready = root / "source-ready"
        base_trust = root / "base-trust"
        M.PUB.prepare({**base_lock, "mode": "source-ready"}, docs, source_ready, packet=base_packet,
                      fetch=lambda *a, **k: None, trust_output=base_trust)
        def old_fetch(url, **kwargs):
            if url == F.ORIGINS["shell"] + "/experience-release.json":
                return raw(source_ready / "experience-release.json")
            if url.startswith(F.ORIGINS["trust"] + "/"):
                return raw(base_trust / url[len(F.ORIGINS["trust"]) + 1:])
            raise AssertionError(url)
        base_main = root / "base-main"
        M.PUB.prepare(base_lock, docs, base_main, packet=base_packet, fetch=old_fetch)
        _, candidate_packet, candidate_lock = F.fixture(root / "candidate", commit=CANDIDATE,
            label="新版本原创夹具", previous=(base_packet, base_lock))
        candidate_lock = enhance_source(candidate_packet, candidate_lock, 22)
        unpack, composed, composition, _ = M.PUB.stage_packet(candidate_lock, docs, root / "initial-composition",
                                                            candidate_packet, None)
        with zipfile.ZipFile(base_packet) as archive:
            base_versions = json.loads(archive.read("versions.json"))
        base_receipt = M.read_json(base_main / "experience-release.json")
        meta = {"schema": 1, "commit": CANDIDATE, "base": base_lock, "baseReceipt": base_receipt,
                "baseVersions": base_versions, "sources": candidate_lock["sources"],
                "versions": composition["versions"], "retained": composition["retained"]}
        rewrite_zip(candidate_packet, lambda name, data: data, M.encoded(meta))
        candidate_lock["asset"] = M.description(candidate_packet, 22)
        unpack, composed, composition, trust_receipt = M.PUB.stage_packet(candidate_lock, docs,
            root / "final-composition", candidate_packet, None)
        candidate_trust = root / "candidate-trust"
        shutil.copytree(composed / "trust", candidate_trust)
        (candidate_trust / "release-receipt.json").write_bytes(trust_receipt)
        publication_lock = root / "publication-lock.json"
        M.write_json(publication_lock, {"schema": 1, "mode": "release", "commit": CANDIDATE,
                                       "receiptSha256": M.sha(trust_receipt)})
        trust_zip = root / M.TRUST_NAME
        files = {"site/" + p.relative_to(candidate_trust).as_posix(): p for p in candidate_trust.rglob("*") if p.is_file()}
        files["publication-lock.json"] = publication_lock
        M.zip_files(files, trust_zip)
        plan = {"schema": 1, "repository": REPOSITORY, "commit": CANDIDATE, "base": base_lock,
                "baseReceipt": base_receipt, "baseVersions": base_versions, "candidate": candidate_lock,
                "versions": composition["versions"], "retained": composition["retained"],
                "trustReceiptSha256": M.sha(trust_receipt), "trustArchive": M.description(trust_zip, 33)}
        plan_path = root / M.PLAN_NAME
        M.write_json(plan_path, plan)
        cls.fixture = SimpleNamespace(root=root, docs=docs, base_packet=base_packet, base_lock=base_lock,
            base_main=base_main, base_trust=base_trust, candidate_packet=candidate_packet,
            candidate_lock=candidate_lock, candidate_trust=candidate_trust, trust_zip=trust_zip,
            plan=plan, ref=M.description(plan_path, 44), plan_path=plan_path, meta=meta)

    @classmethod
    def tearDownClass(cls):
        cls.folder.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="weftale-preview-case-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.work = self.root / "work"
        self.work.mkdir()
        self.plan = copy.deepcopy(self.fixture.plan)
        self.ref = copy.deepcopy(self.fixture.ref)
        self.live_main = self.root / "live-main"
        self.live_trust = self.root / "live-trust"
        shutil.copytree(self.fixture.base_main, self.live_main)
        shutil.copytree(self.fixture.base_trust, self.live_trust)
        self.assets = {
            11: self.fixture.base_packet, 22: self.fixture.candidate_packet,
            33: self.fixture.trust_zip, 44: self.fixture.plan_path,
        }
        self.api_calls = []
        self.signature = {}
        self.compare_status = "ahead"
        self.release_info = {"tag_name": M.release_tag(CANDIDATE), "draft": False, "assets": [
            asset_metadata(self.ref, M.PLAN_NAME),
            asset_metadata(self.plan["candidate"]["asset"], M.PACKAGE_NAME),
            asset_metadata(self.plan["trustArchive"], M.TRUST_NAME),
        ]}
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.dict(os.environ, {"GITHUB_REPOSITORY": REPOSITORY, "GITHUB_SHA": CANDIDATE,
                                                        "GITHUB_OUTPUT": ""}))
        self.stack.enter_context(patch.object(M, "public", side_effect=self.public))
        self.stack.enter_context(patch.object(M, "release_file", side_effect=self.release_file))
        self.stack.enter_context(patch.object(M, "api", side_effect=self.api))
        self.stack.enter_context(patch.object(M, "release", side_effect=lambda *a, **k: self.release_info))
        self.stack.enter_context(patch.object(M.PUB, "read_lock", return_value=copy.deepcopy(self.fixture.base_lock)))
        self.stack.enter_context(patch.object(M, "output_values"))
        self.stack.enter_context(patch("urllib.request.urlopen", side_effect=AssertionError("测试禁止网络")))
        self.stack.enter_context(patch("urllib.request.build_opener", return_value=SimpleNamespace(open=self.open_fixture)))

    def public(self, url, *, missing=False, limit=M.SMALL):
        for origin, folder in ((F.ORIGINS["shell"], self.live_main), (F.ORIGINS["trust"], self.live_trust)):
            if url.startswith(origin + "/"):
                path = folder / url[len(origin) + 1:]
                if path.is_dir():
                    path = path / "index.html"
                if not path.is_file():
                    if missing:
                        return None
                    raise OSError("夹具不存在：" + url)
                data = raw(path)
                if len(data) > limit:
                    raise ValueError("夹具响应超出预算")
                return data
        raise AssertionError("禁止非夹具地址：" + url)

    def open_fixture(self, request, timeout):
        # 标准库流式读取真实夹具字节，所有域名仍限定到本例的本地文件映射。
        address = request.full_url
        parsed = M.urllib.parse.urlsplit(address)
        original = M.urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
        data = self.public(original, limit=M.PUB.LIMIT)
        response = io.BytesIO(data)
        response.status = 200
        response.url = address
        response.headers = {"Content-Length": str(len(data)), "Content-Encoding": "identity"}
        return response

    def release_file(self, spec, output, **kwargs):
        M.asset(spec)
        source = self.assets[spec["id"]]
        self.assertEqual(M.description(source, spec["id"]), spec)
        output.parent.mkdir(parents=True, exist_ok=True)
        if output.exists():
            self.assertEqual(raw(output), raw(source))
        else:
            shutil.copyfile(source, output)
        return output

    def api(self, endpoint, **kwargs):
        self.api_calls.append((endpoint, kwargs))
        if "/commits/" in endpoint:
            commit = endpoint.rsplit("/", 1)[-1]
            return {"sha": commit, "commit": {"verification": {"verified": self.signature.get(commit, True)}}}
        if "/compare/" in endpoint:
            return {"status": self.compare_status}
        if endpoint.endswith("/dispatches"):
            return None
        raise AssertionError("未登记 API：" + endpoint)

    def published(self, phase, *, ready=False):
        M.write_json(self.live_main / "preview-release.json", M.state_for(self.plan, self.ref, phase))
        M.write_json(self.live_main / "experience-release.json", receipt_for(self.plan, phase, ready=ready))

    def test_valid_plan_and_both_pending_trust_states(self):
        self.assertEqual(M.validate_plan(self.plan), self.plan)
        for ready in (False, True):
            M.validate_pair(M.state_for(self.plan, self.ref, "pending"),
                            receipt_for(self.plan, "pending", ready=ready), self.plan, self.ref)
        M.validate_pair(M.state_for(self.plan, self.ref, "experience"),
                        receipt_for(self.plan, "experience"), self.plan, self.ref)

    def test_invalid_plan_identity_and_retention(self):
        changes = [
            lambda p: p.update(repository="other/project"),
            lambda p: p.update(commit=BASE),
            lambda p: p["candidate"].update(commit=BASE),
            lambda p: p["candidate"].update(shell="https://other.example.test"),
            lambda p: p["candidate"]["sources"].pop(0),
            lambda p: p["baseReceipt"].update(packageSha256="f" * 64),
            lambda p: p["versions"]["runtime"].update(scope="/offline-app/" + "f" * 64 + "/"),
            lambda p: p["retained"]["main"].remove(p["baseVersions"]["runtime"]["version"]),
            lambda p: p["trustArchive"].update(bytes=-1),
            lambda p: p.update(unexpected=True),
        ]
        for change in changes:
            plan = copy.deepcopy(self.plan)
            change(plan)
            with self.subTest(plan=repr(change)), self.assertRaises((ValueError, KeyError, TypeError)):
                M.validate_plan(plan)

    def test_json_duplicate_keys_are_rejected(self):
        with self.assertRaises(ValueError):
            M.decoded(b'{"phase":"pending","phase":"experience"}')

    def test_invalid_state_and_torn_receipt_are_rejected(self):
        pending = M.state_for(self.plan, self.ref, "pending")
        wrong = copy.deepcopy(pending)
        wrong["candidate"]["archive"]["sha256"] = "f" * 64
        for state, receipt in [
            (None, receipt_for(self.plan, "pending")),
            ([], receipt_for(self.plan, "pending")),
            (wrong, receipt_for(self.plan, "pending")),
            (pending, receipt_for(self.plan, "experience")),
            (pending, {**receipt_for(self.plan, "pending"), "trustReceiptSha256": "f" * 64}),
            (pending, {**receipt_for(self.plan, "pending"), "sources": self.plan["base"]["sources"]}),
        ]:
            with self.subTest(state=state), self.assertRaises((ValueError, KeyError, TypeError)):
                M.validate_pair(state, receipt, self.plan, self.ref)

    def test_wait_pair_retries_initial_missing_state(self):
        good = {"state": M.state_for(self.plan, self.ref, "pending"), "receipt": receipt_for(self.plan, "pending")}
        with patch.object(M, "snapshot", side_effect=[
            {"state": None, "receipt": self.plan["baseReceipt"]}, good,
        ]) as snap, patch.object(M.time, "sleep") as sleep:
            self.assertEqual(M.wait_pair(self.plan, self.ref, "pending", seconds=5), good)
        self.assertEqual(snap.call_count, 2)
        sleep.assert_called_once_with(3)

    def test_initial_fallback_requires_fixed_software(self):
        self.assertEqual(M.resolve_current(self.work)["lock"], self.fixture.base_lock)
        data = M.read_json(self.live_main / "experience-release.json")
        data["packageSha256"] = "f" * 64
        M.write_json(self.live_main / "experience-release.json", data)
        with self.assertRaises(ValueError):
            M.resolve_current(self.work)

    def test_missing_state_does_not_accept_new_current(self):
        M.write_json(self.live_main / "experience-release.json", receipt_for(self.plan, "experience"))
        with self.assertRaises(ValueError):
            M.resolve_current(self.work)

    def test_pending_and_final_resolve_from_same_immutable_plan(self):
        for phase in ("pending", "experience"):
            self.published(phase)
            current = M.resolve_current(self.work)
            self.assertEqual(current["planRef"], self.ref)
            self.assertEqual(current["lock"], M.phase_lock(self.plan, phase))

    def test_plan_assets_must_belong_to_one_release(self):
        self.release_info["assets"][1]["id"] = 999
        with self.assertRaises(ValueError):
            M.load_plan(self.ref, self.work, CANDIDATE)

    def test_actual_candidate_signature_is_checked(self):
        self.signature[CANDIDATE] = False
        with self.assertRaises(ValueError):
            M.load_plan(self.ref, self.work, CANDIDATE)

    def test_new_dispatch_requires_signed_descendant(self):
        self.release_info = None
        M.inspect(self.work)
        context = M.read_json(self.work / "context.json")
        self.assertEqual(context["action"], "build")
        self.assertEqual(context["base"], self.fixture.base_lock)
        for status in ("behind", "diverged", "identical"):
            self.compare_status = status
            with self.subTest(status=status), self.assertRaises(ValueError):
                M.inspect(self.work)

    def test_unsigned_controller_is_rejected(self):
        self.signature[CANDIDATE] = False
        with self.assertRaises(ValueError):
            M.inspect(self.work)
        self.assertFalse((self.work / "context.json").exists())

    def test_same_pending_reuses_without_build(self):
        self.published("pending")
        M.inspect(self.work)
        context = M.read_json(self.work / "context.json")
        self.assertEqual((context["action"], context["planRef"], context["candidateCommit"]),
                         ("reuse", self.ref, CANDIDATE))
        with self.assertRaises(ValueError):
            M.bundle(self.work)

    def test_different_pending_requires_explicit_resume(self):
        self.published("pending")
        with patch.dict(os.environ, {"GITHUB_SHA": CONTROLLER}):
            with self.assertRaises(ValueError):
                M.inspect(self.work)
            M.inspect(self.work, resume=True)
        context = M.read_json(self.work / "context.json")
        self.assertEqual(context["targetCommit"], CONTROLLER)
        self.assertEqual(context["candidateCommit"], CANDIDATE)
        self.assertEqual(context["planRef"], self.ref)
        self.assertEqual(context["action"], "reuse")

    def test_resume_rejects_unsigned_candidate_even_with_signed_controller(self):
        self.published("pending")
        self.signature[CANDIDATE] = False
        with patch.dict(os.environ, {"GITHUB_SHA": CONTROLLER}), self.assertRaises(ValueError):
            M.inspect(self.work, resume=True)

    def test_resume_without_pending_is_rejected(self):
        self.release_info = None
        with self.assertRaises(ValueError):
            M.inspect(self.work, resume=True)

    def test_current_dispatch_is_noop_and_old_dispatch_is_rejected(self):
        self.published("experience")
        M.inspect(self.work)
        self.assertEqual(M.read_json(self.work / "context.json")["action"], "current")
        self.compare_status = "behind"
        with patch.dict(os.environ, {"GITHUB_SHA": BASE}), self.assertRaises(ValueError):
            M.inspect(self.work)

    def test_deploy_guard_detects_receipt_state_or_docs_change(self):
        before = M.snapshot(F.ORIGINS)["guard"]
        M.guard(before)
        for key in ("receipt", "state", "docs"):
            changed = copy.deepcopy(before)
            changed[key] = "f" * 64
            with patch.object(M, "snapshot", return_value={"guard": changed}), self.subTest(key=key), self.assertRaises(ValueError):
                M.guard(before)

    def test_source_and_final_stage_do_not_roll_back_completed_plan(self):
        self.published("experience")
        M.write_json(self.work / "context.json", {"action": "reuse", "candidateCommit": CANDIDATE, "planRef": self.ref})
        M.write_json(self.work / "plan-ref.json", self.ref)
        with patch.object(M, "stage") as stage:
            M.stage_source(self.work, self.root / "pending-output")
            M.stage_final(self.work, self.root / "final-output")
            stage.assert_not_called()
        self.assertFalse((self.root / "pending-output").exists())
        self.assertFalse((self.root / "final-output").exists())
        self.assertEqual(M.read_json(self.work / "plan-ref.json"), self.ref)
        self.assertEqual(M.read_json(self.work / "expected-lock.json"), self.plan["candidate"])
        self.assertEqual(M.read_json(self.work / "expected-versions.json"), self.plan["versions"])

    def test_source_stage_rejects_other_pending_plan(self):
        current = {"state": {"phase": "pending"}, "planRef": {**self.ref, "id": 999}}
        with patch.object(M, "make_plan", return_value=(self.plan, self.ref)), \
                patch.object(M, "resolve_current", return_value=current), \
                patch.object(M, "stage") as stage, self.assertRaises(ValueError):
            M.stage_source(self.work, self.root / "output")
        stage.assert_not_called()

    def test_final_stage_requires_same_plan_and_ready_trust(self):
        self.published("pending")
        M.write_json(self.work / "plan-ref.json", self.ref)
        with patch.object(M, "stage") as stage, self.assertRaises(ValueError):
            M.stage_final(self.work, self.root / "output")
        stage.assert_not_called()
        with patch.object(M, "resolve_current", return_value={"planRef": {**self.ref, "id": 999}}), self.assertRaises(ValueError):
            M.stage_final(self.work, self.root / "output")

    def test_completed_plan_recovery_never_uploads_or_rebuilds(self):
        M.write_json(self.work / "context.json", {"action": "reuse", "candidateCommit": CANDIDATE, "planRef": self.ref})
        with patch.object(M, "upload") as upload, patch.object(M.subprocess, "run") as process:
            self.assertEqual(M.make_plan(self.work), (self.plan, self.ref))
        upload.assert_not_called()
        process.assert_not_called()

    def test_existing_release_upload_accepts_only_identical_bytes(self):
        source = self.work / M.PACKAGE_NAME
        shutil.copyfile(self.fixture.candidate_packet, source)
        with patch.object(M.subprocess, "run") as process:
            self.assertEqual(M.upload(CANDIDATE, source, M.PACKAGE_NAME), self.plan["candidate"]["asset"])
            source.write_bytes(raw(source) + b"changed")
            with self.assertRaises(ValueError):
                M.upload(CANDIDATE, source, M.PACKAGE_NAME)
        process.assert_not_called()

    def test_invalid_recovery_metadata_is_rejected_before_upload(self):
        path = self.work / M.PACKAGE_NAME
        shutil.copyfile(self.fixture.candidate_packet, path)
        M.write_json(self.work / "context.json", {"action": "build", "candidateCommit": CANDIDATE})
        meta = copy.deepcopy(self.fixture.meta)
        meta["versions"]["runtime"]["files"] += 1
        rewrite_zip(path, lambda name, data: data, M.encoded(meta))
        with patch.object(M, "upload") as upload, self.assertRaises(ValueError):
            M.make_plan(self.work)
        upload.assert_not_called()

    def test_first_plan_upload_occurs_after_packet_validation_and_plan_last(self):
        path = self.work / M.PACKAGE_NAME
        shutil.copyfile(self.fixture.candidate_packet, path)
        M.write_json(self.work / "context.json", {"action": "build", "candidateCommit": CANDIDATE})
        self.release_info = {"tag_name": M.release_tag(CANDIDATE), "draft": False, "assets": []}
        names = []
        def upload(commit, value, name):
            self.assertEqual(commit, CANDIDATE)
            if not names:
                self.assertTrue((self.work / "verified-composition/composition.json").is_file())
            names.append(name)
            return M.description(value, {M.PACKAGE_NAME: 22, M.TRUST_NAME: 33, M.PLAN_NAME: 44}[name])
        with patch.object(M, "upload", side_effect=upload):
            plan, ref = M.make_plan(self.work)
        self.assertEqual(names, [M.PACKAGE_NAME, M.TRUST_NAME, M.PLAN_NAME])
        self.assertEqual(plan["candidate"]["asset"], self.plan["candidate"]["asset"])
        self.assertEqual(ref["sha256"], M.sha(raw(self.work / M.PLAN_NAME)))
        self.assertEqual(plan["retained"], self.plan["retained"])

    def test_fixed_renderer_rejects_cache_tampering(self):
        _, packet = M.package(self.plan["candidate"], self.work, "candidate")
        fixed = M.fixed_publisher(packet, self.plan["candidate"], self.work)
        self.assertTrue(Path(fixed.__file__).is_relative_to(self.work))
        cached = self.work / ("renderer-" + CANDIDATE) / "docs-site/.vitepress/theme/style.css"
        cached.write_bytes(raw(cached) + b"changed")
        with self.assertRaises(ValueError):
            M.fixed_publisher(packet, self.plan["candidate"], self.work)

    def test_fixed_renderer_requires_source_commit_comment(self):
        _, packet = M.package(self.plan["candidate"], self.work, "candidate")
        source = packet / "sources" / (CANDIDATE + ".zip")
        rewrite_zip(source, lambda name, data: data, BASE.encode())
        lock = copy.deepcopy(self.plan["candidate"])
        lock["sources"][-1] = {"commit": CANDIDATE, "sha256": M.sha(raw(source)), "bytes": source.stat().st_size}
        with self.assertRaises(ValueError):
            M.fixed_publisher(packet, lock, self.work)

    def test_fixed_renderer_requires_all_dependencies_without_head_fallback(self):
        _, packet = M.package(self.plan["candidate"], self.work, "candidate")
        source = packet / "sources" / (CANDIDATE + ".zip")
        rewrite_zip(source, lambda name, data: None if name.endswith("/toggle.ts") else data)
        lock = copy.deepcopy(self.plan["candidate"])
        lock["sources"][-1] = {"commit": CANDIDATE, "sha256": M.sha(raw(source)), "bytes": source.stat().st_size}
        with self.assertRaises(ValueError):
            M.fixed_publisher(packet, lock, self.work)

    def new_docs(self):
        docs = self.root / "updated-docs"
        shutil.copytree(self.fixture.docs, docs)
        p = docs / "central-docs-transfer/v1/manifest.json"
        value = M.read_json(p)
        value["snapshot"]["sequence"] += 1
        M.write_json(p, value)
        return docs

    def stage_pending(self):
        output = self.root / "pending-site"
        M.stage(self.plan, self.ref, "pending", self.fixture.docs, self.work, output)
        self.live_main = output
        return output

    def test_docs_pending_preserves_old_root_sources_state_and_archive(self):
        prior = self.stage_pending()
        docs = self.new_docs()
        bad_head = self.root / "moving-head"
        (bad_head / "build").mkdir(parents=True)
        (bad_head / "build/pages-ui.mjs").write_text("throw Error('不得执行移动 HEAD');")
        output = self.root / "docs-pending"
        with patch.object(M, "ROOT", bad_head):
            M.docs_publish(self.work, docs, output)
        self.assertEqual(raw(output / "preview-release.json"), raw(prior / "preview-release.json"))
        self.assertEqual(raw(output / "experience-release.json"), raw(prior / "experience-release.json"))
        for name in ("index.html", "launcher-worker.js"):
            self.assertEqual(raw(output / name), raw(self.fixture.base_main / name))
        archive = output / "preview-candidate" / (self.plan["trustArchive"]["sha256"] + ".zip")
        self.assertEqual(raw(archive), raw(self.fixture.trust_zip))
        self.assertEqual(raw(output / "central-docs-transfer/v1/manifest.json"),
                         raw(docs / "central-docs-transfer/v1/manifest.json"))
        source_index = raw(output / "corresponding-source/index.html")
        self.assertIn(MARKER, source_index)
        self.assertIn((BASE[:12] + "</h2><span class=\"entry-status\">当前发布版本").encode(), source_index)
        for item in self.plan["candidate"]["sources"]:
            source = output / "corresponding-source" / (item["commit"] + ".zip")
            self.assertEqual(M.sha(raw(source)), item["sha256"])

    def test_docs_final_preserves_candidate_and_no_public_archive(self):
        self.stage_pending()
        self.live_trust = self.fixture.candidate_trust
        final = self.root / "final-site"
        M.stage(self.plan, self.ref, "experience", self.fixture.docs, self.work, final)
        self.live_main = final
        output = self.root / "docs-final"
        M.docs_publish(self.work, self.new_docs(), output)
        self.assertEqual(raw(output / "preview-release.json"), raw(final / "preview-release.json"))
        self.assertEqual(raw(output / "experience-release.json"), raw(final / "experience-release.json"))
        self.assertFalse((output / "preview-candidate").exists())
        self.assertEqual(M.read_json(output / "preview-release.json")["candidate"]["archive"],
                         M.candidate_identity(self.plan)["archive"])
        for name in ("index.html", "launcher-worker.js"):
            self.assertEqual(raw(output / name), raw(final / name))
        self.assertIn(MARKER, raw(output / "corresponding-source/index.html"))

    def test_initial_docs_uses_fixed_baseline_renderer(self):
        output = self.root / "baseline-docs"
        M.docs_publish(self.work, self.new_docs(), output)
        self.assertEqual(raw(output / "experience-release.json"), raw(self.fixture.base_main / "experience-release.json"))
        self.assertFalse((output / "preview-release.json").exists())
        self.assertEqual(raw(output / "index.html"), raw(self.fixture.base_main / "index.html"))

    def test_live_config_uses_fixed_expectations_and_rejects_pending(self):
        self.published("pending")
        with self.assertRaises(ValueError):
            M.live_config(self.work)
        self.assertFalse((self.work / "expected-lock.json").exists())
        self.published("experience")
        M.live_config(self.work)
        self.assertEqual(M.read_json(self.work / "expected-lock.json"), self.plan["candidate"])
        self.assertEqual(M.read_json(self.work / "expected-versions.json"), self.plan["versions"])

    def test_source_gate_verifies_all_sources_and_original_licenses(self):
        self.stage_pending()
        M.write_json(self.work / "plan-ref.json", self.ref)
        M.source_gate(self.work)
        report = M.read_json(self.work / "public-source-report.json")
        self.assertEqual(report["status"], "PASS")
        self.assertEqual([{k: r[k] for k in ("commit", "sha256", "bytes")} for r in report["sources"]],
                         self.plan["candidate"]["sources"])
        gate = M.read_json(self.work / "source-gate.json")
        self.assertEqual(gate["plan"], self.ref)
        license_file = self.live_main / "corresponding-source" / CANDIDATE / "LICENSE"
        license_file.write_text("不同的许可字节")
        with self.assertRaises(ValueError):
            M.source_gate(self.work)

    def test_trust_rejects_unbound_gate_without_dispatch(self):
        self.published("pending")
        M.write_json(self.work / "plan-ref.json", self.ref)
        M.write_json(self.work / "source-gate.json", {"schema": 1, "plan": {**self.ref, "id": 999}})
        M.write_json(self.work / "public-source-report.json", {"status": "PASS", "sources": [
            {**item, "status": "PASS"} for item in self.plan["candidate"]["sources"]]})
        with self.assertRaises((ValueError, KeyError)):
            M.promote_trust(self.work)
        self.assertFalse(any(endpoint.endswith("/dispatches") for endpoint, _ in self.api_calls))

    def test_partial_release_recovers_original_package_without_build(self):
        self.release_info["assets"] = [asset_metadata(self.plan["candidate"]["asset"], M.PACKAGE_NAME)]
        M.inspect(self.work)
        context = M.read_json(self.work / "context.json")
        self.assertEqual(context["action"], "package")
        self.assertEqual(context["packageRef"], self.plan["candidate"]["asset"])
        with self.assertRaises(ValueError):
            M.bundle(self.work)
        names = []
        def upload(commit, path, name):
            names.append(name)
            if name == M.PACKAGE_NAME:
                self.assertEqual(raw(path), raw(self.fixture.candidate_packet))
            return M.description(path, {M.PACKAGE_NAME: 22, M.TRUST_NAME: 33, M.PLAN_NAME: 44}[name])
        with patch.object(M, "upload", side_effect=upload):
            plan, _ = M.make_plan(self.work)
        self.assertEqual(plan["candidate"]["asset"], self.plan["candidate"]["asset"])
        self.assertEqual(names, [M.PACKAGE_NAME, M.TRUST_NAME, M.PLAN_NAME])

    def test_bad_renderer_source_rejected_before_first_upload(self):
        path = self.work / M.PACKAGE_NAME
        shutil.copyfile(self.fixture.candidate_packet, path)
        with zipfile.ZipFile(path) as archive:
            source = archive.read("sources/" + CANDIDATE + ".zip")
        stream = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(source)) as original, zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as changed:
            for item in original.infolist():
                changed.writestr(item, original.read(item))
            changed.comment = BASE.encode("ascii")
        data = stream.getvalue()
        meta = copy.deepcopy(self.fixture.meta)
        meta["sources"][-1] = {"commit": CANDIDATE, "sha256": M.sha(data), "bytes": len(data)}
        rewrite_zip(path, lambda name, old: data if name == "sources/" + CANDIDATE + ".zip" else old, M.encoded(meta))
        M.write_json(self.work / "context.json", {"action": "build", "candidateCommit": CANDIDATE})
        with patch.object(M, "upload") as upload, self.assertRaises(ValueError):
            M.make_plan(self.work)
        upload.assert_not_called()

    def test_source_gate_preserves_failed_report_when_index_is_missing(self):
        self.stage_pending()
        index = self.live_main / "corresponding-source/index.html"
        index.write_bytes(raw(index).replace((CANDIDATE + ".zip").encode(), b"missing.zip"))
        with self.assertRaises(ValueError):
            M.verify_sources(self.plan["candidate"], self.work)
        self.assertEqual(M.read_json(self.work / "public-source-report.json")["status"], "FAIL")

    def test_final_license_cannot_pass_after_total_source_deadline(self):
        self.stage_pending()
        clock = [0.0]
        original_public = self.public
        def delayed(url, **kwargs):
            value = original_public(url, **kwargs)
            if url.endswith("/" + CANDIDATE + "/LICENSE-ADDITIONAL_TERMS-zh-CN.md"):
                clock[0] = 13 * 60 + 1
            return value
        with patch.object(M, "public", side_effect=delayed), \
                patch.object(M.time, "monotonic", side_effect=lambda: clock[0]), self.assertRaises(ValueError):
            M.verify_sources(self.plan["candidate"], self.work)
        self.assertEqual(M.read_json(self.work / "public-source-report.json")["status"], "FAIL")

    def test_streamed_public_file_rejects_encoding_redirect_size_and_digest(self):
        url = F.ORIGINS["shell"] + "/sample.zip"
        data = b"original fixture bytes"
        expected = {"bytes": len(data), "sha256": M.sha(data)}
        cases = [
            {"headers": {"Content-Encoding": "gzip", "Content-Length": str(len(data))}},
            {"url": "https://other.example.test/sample.zip"},
            {"headers": {"Content-Length": str(len(data) + 1)}},
            {"data": data + b"extra", "headers": {}},
            {"data": data[:-1], "headers": {}},
            {"data": b"x" * len(data), "headers": {}},
        ]
        for index, change in enumerate(cases):
            def open_response(request, timeout, change=change):
                response = io.BytesIO(change.get("data", data))
                response.status = 200
                response.url = change.get("url", request.full_url)
                response.headers = change.get("headers", {"Content-Length": str(len(data))})
                return response
            opener = SimpleNamespace(open=open_response)
            with patch("urllib.request.build_opener", return_value=opener), \
                    self.subTest(change=change), self.assertRaises(ValueError):
                M.public_file(url, expected, self.work / ("stream-" + str(index) + ".zip"))

    def test_one_way_trust_origin_migration(self):
        old_trust = "https://trust-weftale.cbnv.me"
        new_trust = "https://trust.weftale.cbnv.me"
        migrating = copy.deepcopy(self.plan)
        migrating["base"]["trust"] = old_trust
        migrating["candidate"]["trust"] = new_trust
        migrating["baseVersions"]["origins"]["trust"] = old_trust
        migrating["versions"]["origins"]["trust"] = new_trust
        self.assertEqual(M.validate_plan(migrating), migrating)
        pending_lock = M.phase_lock(migrating, "pending")
        self.assertEqual(pending_lock["pending"]["trust"], new_trust)
        self.assertEqual(M.PUB.pending_lock(pending_lock)["trust"], new_trust)
        self.assertNotIn("trust", M.phase_lock(self.plan, "pending")["pending"])
        reverse = copy.deepcopy(migrating)
        reverse["base"]["trust"] = new_trust
        reverse["candidate"]["trust"] = old_trust
        with self.assertRaisesRegex(ValueError, "计划来源或双源不符"):
            M.validate_plan(reverse)

if __name__ == "__main__":
    unittest.main(verbosity=2)
