#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""固定来源的双源预览发布；公开状态只指向本仓不可变、已完整核验的 Release 计划。"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("preview_publisher", ROOT / "build/pages-publish.py")
PUB = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PUB)
HEX = re.compile(r"[a-f0-9]{64}")
COMMIT = re.compile(r"[a-f0-9]{40}")
STATE_PATH = "/preview-release.json"
PLAN_NAME = "preview-plan.json"
PACKAGE_NAME = "preview-package.zip"
TRUST_NAME = "preview-trust.zip"
SMALL = 512 * 1024
RENDER_FILES = {
    "build/pages-publish.py", "build/pages-compose.mjs", "build/pages-ui.mjs",
    "docs-site/.vitepress/theme/style.css", "docs-site/.vitepress/theme/toggle.ts",
    "docs-site/public/brand/icon-32.png", "docs-site/public/brand/icon-256.png",
}
require = PUB.require
sha_file = PUB.digest

def sha(data):
    return hashlib.sha256(data).hexdigest()

def encoded(value):
    return PUB.json_bytes(value)

def pairs(items):
    result = {}
    for key, value in items:
        require(key not in result, "JSON 含重复字段")
        result[key] = value
    return result

def decoded(data):
    return json.loads(data, object_pairs_hook=pairs)

def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encoded(value))

def read_json(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= SMALL, "状态文件不合格")
    return decoded(path.read_bytes())

def asset(value, maximum=PUB.LIMIT):
    require(isinstance(value, dict) and set(value) == {"id", "sha256", "bytes"}, "工件字段不合格")
    require(type(value["id"]) is int and value["id"] > 0 and type(value["bytes"]) is int
            and 0 < value["bytes"] <= maximum and bool(HEX.fullmatch(value["sha256"])), "工件标识不合格")
    return value

def repository():
    value = os.environ.get("GITHUB_REPOSITORY", "")
    require(bool(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", value)), "缺少本体仓库身份")
    return value

def api(endpoint, *, method="GET", payload=None, missing=False, token=None):
    command = ["gh", "api", endpoint, "--method", method]
    if payload is not None:
        command += ["--input", "-"]
    env = dict(os.environ)
    if token:
        env["GH_TOKEN"] = token
    result = subprocess.run(command, input=encoded(payload) if payload is not None else None,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=90)
    if result.returncode:
        if missing and b"HTTP 404" in result.stderr:
            return None
        raise ValueError("GitHub API 操作失败；未推进发布状态")
    return decoded(result.stdout) if result.stdout.strip() else None

def public(url, *, missing=False, limit=SMALL):
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password
            and not parsed.fragment, "公开地址不合格")
    query = urllib.parse.urlencode({"preview_verify": str(time.time_ns())})
    request_url = url + ("&" if parsed.query else "?") + query
    try:
        request = urllib.request.Request(request_url, headers={"Cache-Control": "no-cache"})
        with urllib.request.build_opener(PUB.NoRedirect).open(request, timeout=30) as response:
            require(response.status == 200 and response.url == request_url, "公开响应或重定向不合格")
            data = response.read(limit + 1)
            require(len(data) <= limit, "公开响应超出预算")
            return data
    except urllib.error.HTTPError as error:
        if missing and error.code == 404:
            return None
        raise

def public_file(url, expected, output, timeout=300):
    require(not output.exists() and not output.is_symlink(), "下载输出已经存在")
    parsed = urllib.parse.urlsplit(url)
    require(parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password
            and not parsed.fragment, "公开文件地址不合格")
    address = url + ("&" if parsed.query else "?") + urllib.parse.urlencode({"preview_verify": str(time.time_ns())})
    output.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(address, headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"})
    started = time.monotonic()
    checksum = hashlib.sha256()
    count = 0
    next_log = started + 15
    def expired(*_):
        raise TimeoutError("公开文件超过有界下载时间")
    previous_handler = signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, max(0.001, timeout))
    try:
        with urllib.request.build_opener(PUB.NoRedirect).open(request, timeout=30) as response, output.open("xb") as stream:
            require(response.status == 200 and response.url == address
                    and response.headers.get("Content-Encoding", "identity").lower() == "identity",
                    "公开文件响应或传输编码不合格")
            length = response.headers.get("Content-Length")
            require(length is None or (re.fullmatch(r"[0-9]+", length) and int(length) == expected["bytes"]),
                    "公开文件响应长度不符")
            while chunk := response.read(65536):
                count += len(chunk)
                require(count <= expected["bytes"], "公开文件超过批准长度")
                checksum.update(chunk)
                stream.write(chunk)
                if time.monotonic() >= next_log:
                    print(json.dumps({"download": parsed.path, "bytes": count,
                                      "seconds": round(time.monotonic() - started, 1)}, ensure_ascii=False), flush=True)
                    next_log = time.monotonic() + 15
        require(count == expected["bytes"] and checksum.hexdigest() == expected["sha256"], "公开文件长度或摘要不符")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)
    return output

def release_file(spec, output, *, name=None):
    asset(spec)
    if output.exists():
        require(output.is_file() and not output.is_symlink() and output.stat().st_size == spec["bytes"]
                and sha_file(output) == spec["sha256"], "缓存工件与固定身份不符")
        return output
    meta = api(f"repos/{repository()}/releases/assets/{spec['id']}")
    require(meta["size"] == spec["bytes"] and meta.get("state") == "uploaded", "固定工件元数据不符")
    if name:
        require(meta["name"] == name, "固定工件名称不符")
    require(meta.get("digest") in (None, "sha256:" + spec["sha256"]), "固定工件服务端摘要不符")
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as stream:
        subprocess.run(["gh", "api", "-H", "Accept: application/octet-stream",
                        f"repos/{repository()}/releases/assets/{spec['id']}"],
                       stdout=stream, check=True, timeout=240)
    require(output.stat().st_size == spec["bytes"] and sha_file(output) == spec["sha256"], "固定工件字节不符")
    return output

def description(path, identity):
    return {"id": identity, "sha256": sha_file(path), "bytes": path.stat().st_size}

def release_tag(commit):
    require(bool(COMMIT.fullmatch(commit)), "候选来源提交不合格")
    return "pages-preview-" + commit

def release(commit, *, create=False):
    repo = repository()
    tag = release_tag(commit)
    value = api(f"repos/{repo}/releases/tags/{tag}", missing=True)
    if value is None and create:
        value = api(f"repos/{repo}/releases", method="POST", payload={
            "tag_name": tag, "target_commitish": commit,
            "name": "网页预览 " + commit[:12],
            "body": "固定来源的预览工件。完整计划最后上传；站点切换以实际双源回执为准。",
            "draft": False, "prerelease": True, "make_latest": "false",
        })
    if value is not None:
        require(value["tag_name"] == tag and not value["draft"], "不可变预览 Release 身份不符")
    return value

def find_asset(info, name):
    values = [item for item in info["assets"] if item["name"] == name]
    require(len(values) <= 1, "Release 工件名称重复")
    return values[0] if values else None

def metadata_asset(item):
    digest = item.get("digest", "")
    require(item.get("state") == "uploaded" and isinstance(digest, str) and digest.startswith("sha256:"),
            "Release 工件尚未完整上传或缺少服务端摘要")
    return asset({"id": item["id"], "bytes": item["size"], "sha256": digest[7:]})

def upload(commit, path, name):
    require(path.name == name, "上传文件名不符")
    info = release(commit, create=True)
    existing = find_asset(info, name)
    if existing:
        spec = metadata_asset(existing)
        require(spec["bytes"] == path.stat().st_size and spec["sha256"] == sha_file(path),
                "同一来源的不可变工件已经存在且字节不同，禁止覆盖")
    else:
        subprocess.run(["gh", "release", "upload", release_tag(commit), str(path), "--repo", repository()],
                       check=True, timeout=240)
        existing = find_asset(release(commit), name)
        require(existing is not None, "上传后未找到固定工件")
        spec = metadata_asset(existing)
        require(spec["bytes"] == path.stat().st_size and spec["sha256"] == sha_file(path), "上传后工件不符")
    with tempfile.TemporaryDirectory(prefix="preview-readback-") as folder:
        release_file(spec, Path(folder) / name, name=name)
    return spec

def validate_versions(value, lock):
    require(isinstance(value, dict) and value.get("origins") == {"shell": lock["shell"], "trust": lock["trust"]},
            "版本清单双源不符")
    suffix = str(value.get("buildId", "")).rsplit("-", 1)[-1]
    require(bool(re.fullmatch(r"[a-f0-9]{7,40}", suffix)) and lock["commit"].startswith(suffix), "构建来源不符")
    for role, entry in (("runtime", "index.html"), ("editor", "editor.html"), ("trust", "trust.html")):
        item = value.get(role, {})
        prefix = "/offline-trust/" if role == "trust" else "/offline-app/"
        require(bool(HEX.fullmatch(item.get("version", ""))) and item.get("scope") == prefix + item["version"] + "/"
                and item.get("entry") == entry, "当前版本作用域不符")
    require(value["runtime"]["version"] != value["editor"]["version"], "运行时和编辑器作用域必须独立")

def retained(value, versions):
    require(isinstance(value, dict) and set(value) == {"main", "trust"}, "保留版本清单不合格")
    for side in ("main", "trust"):
        items = value[side]
        require(isinstance(items, list) and len(items) == len(set(items)) and items == sorted(items)
                and all(isinstance(x, str) and HEX.fullmatch(x) for x in items), "保留版本标识不合格")
    require(all(versions[r]["version"] in value["main"] for r in ("runtime", "editor"))
            and versions["trust"]["version"] in value["trust"], "当前版本未登记")

def validate_plan(plan):
    fields = {"schema", "repository", "commit", "base", "baseReceipt", "baseVersions",
              "candidate", "versions", "retained", "trustReceiptSha256", "trustArchive"}
    require(isinstance(plan, dict) and set(plan) == fields and plan["schema"] == 1
            and plan["repository"] == repository(), "预览计划字段或仓库不符")
    base, candidate = plan["base"], plan["candidate"]
    PUB.validate_lock(base); PUB.validate_lock(candidate)
    require(base["mode"] == candidate["mode"] == "experience" and "pending" not in base and "pending" not in candidate,
            "计划必须绑定两个正式版本")
    require(plan["commit"] == candidate["commit"] and base["commit"] != candidate["commit"]
            and base["shell"] == candidate["shell"]
            and PUB.trust_origin_compatible(base["trust"], candidate["trust"]), "计划来源或双源不符")
    PUB.require_sources_retained(base["sources"], candidate["sources"])
    validate_versions(plan["baseVersions"], base); validate_versions(plan["versions"], candidate)
    retained(plan["retained"], plan["versions"])
    original = plan["baseReceipt"]
    require(original.get("schema") == 1 and original.get("mode") == "experience" and "pending" not in original
            and original.get("commit") == base["commit"] and original.get("packageSha256") == base["asset"]["sha256"]
            and original.get("sources") == base["sources"] and bool(HEX.fullmatch(original.get("trustReceiptSha256", ""))),
            "计划的初始正式回执不符")
    retained(original["retained"], plan["baseVersions"])
    require(all(set(original["retained"][side]) <= set(plan["retained"][side]) for side in ("main", "trust")),
            "计划丢失旧作用域")
    require(bool(HEX.fullmatch(plan["trustReceiptSha256"])), "计划信任回执不合格")
    asset(plan["trustArchive"])
    return plan

def candidate_identity(plan):
    return {"commit": plan["commit"], "packageSha256": plan["candidate"]["asset"]["sha256"],
            "trustReceiptSha256": plan["trustReceiptSha256"],
            "archive": {k: plan["trustArchive"][k] for k in ("sha256", "bytes")}}

def state_for(plan, plan_ref, phase):
    require(phase in ("pending", "experience"), "预览阶段不合格")
    asset(plan_ref, SMALL)
    return {"schema": 1, "phase": phase, "plan": plan_ref, "candidate": candidate_identity(plan)}

def phase_lock(plan, phase):
    if phase == "experience":
        return plan["candidate"]
    base = dict(plan["base"])
    pending = {k: plan["candidate"][k] for k in ("commit", "asset", "sources")}
    if plan["candidate"]["trust"] != base["trust"]:
        pending["trust"] = plan["candidate"]["trust"]
    base["pending"] = pending
    return PUB.validate_lock(base)

def validate_pair(state, receipt, plan, plan_ref):
    require(isinstance(state, dict) and isinstance(receipt, dict), "公开阶段回执尚未完整")
    require(state == state_for(plan, plan_ref, state.get("phase")), "公开状态与固定计划不符")
    phase = state["phase"]
    lock = plan["candidate"] if phase == "experience" else plan["base"]
    trust_hashes = {plan["trustReceiptSha256"]} if phase == "experience" else {
        plan["baseReceipt"]["trustReceiptSha256"], plan["trustReceiptSha256"]}
    expected = {"schema": 1, "mode": "experience", "commit": lock["commit"],
                "packageSha256": lock["asset"]["sha256"],
                "retained": plan["retained"] if phase == "experience" else plan["baseReceipt"]["retained"],
                "sources": plan["candidate"]["sources"], "trustReceiptSha256": receipt.get("trustReceiptSha256")}
    if phase == "pending":
        expected["pending"] = {k: candidate_identity(plan)[k] for k in ("commit", "packageSha256", "trustReceiptSha256")}
    require(receipt == expected and receipt["trustReceiptSha256"] in trust_hashes, "公开状态与体验回执不一致")

def verified_commit(commit):
    require(isinstance(commit, str) and COMMIT.fullmatch(commit), "签名来源提交不合格")
    item = api(f"repos/{repository()}/commits/{commit}")
    require(item["sha"] == commit and item["commit"]["verification"]["verified"], "实际来源提交必须具有有效签名")

def load_plan(ref, work, expected_commit=None):
    asset(ref, SMALL)
    path = release_file(ref, work / ("plan-" + ref["sha256"] + ".json"), name=PLAN_NAME)
    plan = validate_plan(decoded(path.read_bytes()))
    require(expected_commit is None or plan["commit"] == expected_commit, "计划来源与公开状态不符")
    verified_commit(plan["commit"])
    info = release(plan["commit"])
    require(info is not None, "计划没有对应不可变 Release")
    for name, spec in ((PLAN_NAME, ref), (PACKAGE_NAME, plan["candidate"]["asset"]), (TRUST_NAME, plan["trustArchive"])):
        item = find_asset(info, name)
        require(item is not None and metadata_asset(item) == spec, "计划工件未绑定同一 Release")
    return plan

def snapshot(origins):
    raw = public(origins["shell"] + "/experience-release.json")
    state = public(origins["shell"] + STATE_PATH, missing=True)
    docs = public(origins["shell"] + "/central-docs-transfer/v1/manifest.json")
    return {"receipt": decoded(raw), "state": decoded(state) if state is not None else None,
            "guard": {"shell": origins["shell"], "receipt": sha(raw), "state": sha(state) if state is not None else None,
                      "docs": sha(docs)}, "docs": decoded(docs)}

def resolve_current(work):
    baseline = PUB.read_lock(ROOT / "build/pages-release-lock.json")
    require(baseline["mode"] == "experience" and "pending" not in baseline, "自动流程须从明确正式基线启动")
    current = snapshot(baseline)
    if current["state"] is None:
        receipt = current["receipt"]
        require(receipt.get("commit") == baseline["commit"] and receipt.get("packageSha256") == baseline["asset"]["sha256"]
                and receipt.get("sources") == baseline["sources"] and receipt.get("mode") == "experience"
                and "pending" not in receipt, "没有机器状态时公网必须精确匹配仓内启动基线")
        current.update(lock=baseline, plan=None, planRef=None)
    else:
        state = current["state"]
        require(isinstance(state, dict) and set(state) == {"schema", "phase", "plan", "candidate"}
                and state.get("schema") == 1 and state.get("phase") in ("pending", "experience"), "公开预览状态无法识别")
        plan = load_plan(state["plan"], work, state["candidate"].get("commit"))
        require(plan["base"]["shell"] == baseline["shell"]
                and PUB.trust_origin_compatible(plan["base"]["trust"], baseline["trust"]), "机器状态改变了固定双源")
        validate_pair(state, current["receipt"], plan, state["plan"])
        current.update(lock=phase_lock(plan, state["phase"]), plan=plan, planRef=state["plan"])
    return current

def package(lock, work, name):
    cache = work / (name + ".zip")
    uploaded = work / PACKAGE_NAME
    if not cache.exists() and uploaded.is_file() and not uploaded.is_symlink():
        if uploaded.stat().st_size == lock["asset"]["bytes"] and sha_file(uploaded) == lock["asset"]["sha256"]:
            os.link(uploaded, cache)
    path = release_file(lock["asset"], cache)
    dest = work / name
    if not dest.exists():
        dest.mkdir()
        PUB.extract_packet(path, dest, lock)
    return path, dest

def docs_stage(origins, work):
    raw = public(origins["shell"] + "/central-docs-transfer/v1/manifest.json")
    data = decoded(raw)
    require(isinstance(data, dict) and set(data) == {"schema", "snapshot"} and data["schema"] == 1, "文档移交清单不符")
    entry = data["snapshot"]
    require(entry.get("slug") == "weftale" and entry.get("storage") == "pages" and COMMIT.fullmatch(entry.get("commit", ""))
            and HEX.fullmatch(entry.get("sha256", "")) and type(entry.get("bytes")) is int
            and 0 < entry["bytes"] <= 100 * 1024 * 1024 and type(entry.get("sequence")) is int and entry["sequence"] > 0,
            "文档移交身份不符")
    require(entry["asset"] == "weftale-" + entry["commit"] + "-" + entry["sha256"] + ".zip", "文档移交文件名不符")
    dest = work / "docs" / "central-docs-transfer" / "v1"
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "manifest.json").write_bytes(raw)
    archive = dest / entry["asset"]
    if not archive.exists():
        public_file(origins["shell"] + "/central-docs-transfer/v1/" + entry["asset"], entry, archive)
    require(sha_file(archive) == entry["sha256"], "文档移交文件已改变")
    return work / "docs"

def fixed_publisher(packet_dir, lock, work):
    source = packet_dir / "sources" / (lock["commit"] + ".zip")
    spec = next(e for e in lock["sources"] if e["commit"] == lock["commit"])
    require(source.stat().st_size == spec["bytes"] and sha_file(source) == spec["sha256"], "呈现源码归档不符")
    folder = work / ("renderer-" + lock["commit"])
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        require(archive.comment == lock["commit"].encode("ascii"), "固定呈现源码提交不符")
        require(len(entries) <= 20000 and len({e.filename for e in entries}) == len(entries), "源码条目重复或过多")
        names = {e.filename for e in entries}
        require(RENDER_FILES <= names, "固定呈现源码缺少完整依赖，不能借用工作树")
        for name in sorted(RENDER_FILES):
            info = archive.getinfo(name)
            mode = info.external_attr >> 16
            require(not info.is_dir() and not info.flag_bits & 1 and stat.S_IFMT(mode) in (0, stat.S_IFREG)
                    and info.file_size <= 4 * 1024 * 1024, "固定呈现输入不是有界普通文件")
            data = archive.read(info)
            target = folder / name
            target.parent.mkdir(parents=True, exist_ok=True)
            require(not target.is_symlink(), "固定呈现缓存不能是链接")
            if target.exists():
                require(target.is_file() and target.read_bytes() == data, "固定呈现缓存与源码不同")
            else:
                target.write_bytes(data)
    spec = importlib.util.spec_from_file_location("fixed_preview_" + lock["commit"], folder / "build/pages-publish.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def guard(expected):
    actual = snapshot({"shell": expected["shell"]})
    require(actual["guard"] == expected, "公开版本或文档移交已经变化，拒绝迟到部署")
    return actual

def save_guard(path, origins):
    write_json(path, snapshot(origins)["guard"])

def zip_files(files, output, comment=b""):
    require(not output.exists() and len(comment) <= 60000, "归档输出存在或元数据超限")
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in sorted(files.items()):
            require(path.is_file() and not path.is_symlink(), "归档只允许普通文件")
            item = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            item.compress_type = zipfile.ZIP_DEFLATED
            item.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(item, path.read_bytes(), compresslevel=9)
        archive.comment = comment

def output_values(**values):
    lines = []
    for name, value in values.items():
        require(re.fullmatch(r"[a-z_][a-z0-9_]*", name)
                and "\n" not in str(value) and "\r" not in str(value), "输出字段不合格")
        lines.append(name + "=" + str(value) + "\n")
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf8") as stream:
            stream.writelines(lines)
    print(json.dumps(values, ensure_ascii=False), flush=True)

def inspect(work, resume=False):
    work.mkdir(parents=True, exist_ok=True)
    current = resolve_current(work)
    commit = os.environ.get("GITHUB_SHA") or subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    require(COMMIT.fullmatch(commit), "来源提交不合格")
    verified_commit(commit)
    ctx = {"targetCommit": commit, "before": current["guard"], "action": "build"}
    if current["state"] and current["state"]["phase"] == "pending":
        require(resume or current["plan"]["commit"] == commit, "存在待更新版本；使用 resume_pending 恢复其原计划")
        ctx.update(action="reuse", planRef=current["planRef"], candidateCommit=current["plan"]["commit"])
    elif current["lock"]["commit"] == commit:
        ctx.update(action="current", candidateCommit=commit)
    else:
        require(not resume, "当前没有可恢复的 pending")
        comparison = api(f"repos/{repository()}/compare/{current['lock']['commit']}...{commit}")
        require(comparison["status"] == "ahead", "预览来源不是当前公开软件的后继")
        info = release(commit)
        existing = find_asset(info, PLAN_NAME) if info else None
        if existing:
            ref = metadata_asset(existing)
            plan = load_plan(ref, work, commit)
            require(plan["baseReceipt"] == current["receipt"], "旧计划已落后于当前预览")
            ctx.update(action="reuse", planRef=ref, candidateCommit=commit)
        elif info and find_asset(info, PACKAGE_NAME):
            ctx.update(action="package", packageRef=metadata_asset(find_asset(info, PACKAGE_NAME)), candidateCommit=commit)
        else:
            ctx.update(base=current["lock"], baseReceipt=current["receipt"], candidateCommit=commit)
    write_json(work / "context.json", ctx)
    output_values(action=ctx["action"], candidate_commit=ctx["candidateCommit"])

def bundle(work):
    ctx = read_json(work / "context.json")
    require(ctx["action"] == "build", "只有全新来源可以重新构建")
    require(subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip() == ctx["targetCommit"], "构建检出来源不符")
    require(not subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT, text=True).strip(), "构建源码必须干净")
    guard(ctx["before"])
    base_path, base_dir = package(ctx["base"], work, "base")
    base_versions = read_json(base_dir / "versions.json")
    docs = docs_stage(ctx["base"], work)
    experience = work / "experience"
    subprocess.run(["node", str(ROOT / "build/pages-stage.mjs"), "--out=" + str(experience),
                    "--docs-url=https://docs.cbnv.me/weftale/"], check=True, cwd=ROOT)
    composed = work / "composed"
    subprocess.run(["node", str(ROOT / "build/pages-compose.mjs"), "--current=" + str(experience),
                    "--retain-from=" + str(base_dir), "--docs-stage=" + str(docs), "--out=" + str(composed)], check=True, cwd=ROOT)
    sources_dir = composed / "sources"
    shutil.copytree(base_dir / "sources", sources_dir)
    source_file = sources_dir / (ctx["targetCommit"] + ".zip")
    result = subprocess.run(["python3", str(ROOT / "build/pages-source.py"), "--commit", ctx["targetCommit"],
                             "--out", str(source_file)], check=True, capture_output=True, text=True, cwd=ROOT)
    source = decoded(result.stdout)
    source = {k: source[k] for k in ("commit", "sha256", "bytes")}
    sources = ctx["base"]["sources"] + [source]
    composition = read_json(composed / "composition.json")
    meta = {"schema": 1, "commit": ctx["targetCommit"], "base": ctx["base"], "baseReceipt": ctx["baseReceipt"],
            "baseVersions": base_versions, "sources": sources, "versions": composition["versions"], "retained": composition["retained"]}
    files = {}
    for p in composed.rglob("*"):
        if p.is_file():
            name = p.relative_to(composed).as_posix()
            if name in PUB.ROOT_FILES or PUB.SCOPE.fullmatch(name) or PUB.SOURCE.fullmatch(name):
                files[name] = p
    zip_files(files, work / PACKAGE_NAME, encoded(meta))
    require((work / PACKAGE_NAME).stat().st_size <= PUB.LIMIT, "预览包超过预算")
    output_values(package_sha256=sha_file(work / PACKAGE_NAME), package_bytes=(work / PACKAGE_NAME).stat().st_size)

def make_plan(work):
    ctx = read_json(work / "context.json")
    if ctx["action"] == "reuse":
        plan = load_plan(ctx["planRef"], work, ctx["candidateCommit"])
        return plan, ctx["planRef"]
    if ctx["action"] == "package":
        release_file(ctx["packageRef"], work / PACKAGE_NAME, name=PACKAGE_NAME)
    path = work / PACKAGE_NAME
    require(path.is_file() and path.stat().st_size <= PUB.LIMIT, "缺少固定预览包")
    with zipfile.ZipFile(path) as z:
        meta = decoded(z.comment)
    require(meta["schema"] == 1 and meta["commit"] == ctx["candidateCommit"], "预览包恢复元数据不符")
    base = PUB.validate_lock(meta["base"])
    current = resolve_current(work)
    require(current["state"] is None or current["state"]["phase"] == "experience", "不能覆盖另一待发布状态")
    require(current["receipt"] == meta["baseReceipt"], "预览包的基线已过期")
    require(set(meta) == {"schema", "commit", "base", "baseReceipt", "baseVersions", "sources", "versions", "retained"},
            "归档恢复字段不合格")
    require(isinstance(meta["sources"], list) and 1 <= len(meta["sources"]) <= 30, "归档源码集合不合格")
    seen = set()
    for source in meta["sources"]:
        require(isinstance(source, dict) and set(source) == {"commit", "sha256", "bytes"}
                and isinstance(source["commit"], str) and COMMIT.fullmatch(source["commit"])
                and source["commit"] not in seen and isinstance(source["sha256"], str) and HEX.fullmatch(source["sha256"])
                and type(source["bytes"]) is int and 0 < source["bytes"] <= 100 * 1024 * 1024,
                "归档源码身份不合格")
        seen.add(source["commit"])
    require(meta["commit"] in seen and meta["commit"] != base["commit"], "归档缺少新来源")
    PUB.require_sources_retained(base["sources"], meta["sources"])
    baseline = PUB.read_lock(ROOT / "build/pages-release-lock.json")
    versions = meta.get("versions")
    origins = versions.get("origins") if isinstance(versions, dict) else None
    target_trust = origins.get("trust") if isinstance(origins, dict) else None
    require(isinstance(target_trust, str)
            and PUB.trust_origin_compatible(base["trust"], target_trust)
            and target_trust == baseline["trust"], "归档双源与当前基线不符")
    # 本地预检只记录已经算出的字节事实；Release 返回真实 id 后才构造可发布的锁。
    local = {"schema": 1, "mode": "experience", "shell": base["shell"], "trust": target_trust,
             "commit": meta["commit"], "asset": {"bytes": path.stat().st_size, "sha256": sha_file(path)},
             "sources": meta["sources"]}
    packet_dir = work / "candidate"
    require(not packet_dir.exists(), "首次计划预检输出已存在")
    packet_dir.mkdir()
    PUB.extract_packet(path, packet_dir, local)
    validate_versions(meta["versions"], local)
    retained(meta["retained"], meta["versions"])
    _, old = package(base, work, "base")
    PUB.require_preserved_files(old, packet_dir)
    docs = docs_stage(base, work)
    verified = work / "verified-composition"
    subprocess.run(["node", str(ROOT / "build/pages-compose.mjs"), "--current=" + str(packet_dir),
                    "--docs-stage=" + str(docs), "--out=" + str(verified)], check=True, cwd=ROOT)
    composition = read_json(verified / "composition.json")
    require(composition["versions"] == meta["versions"] and composition["retained"] == meta["retained"]
            and read_json(old / "versions.json") == meta["baseVersions"], "归档恢复元数据与实际完整作用域不符")
    fixed_publisher(packet_dir, local, work)
    guard(current["guard"])
    spec = upload(meta["commit"], path, PACKAGE_NAME)
    lock = PUB.validate_lock({**local, "asset": spec})
    trust = packet_dir / "trust"
    receipt = PUB.trust_receipt(trust, lock)
    archive_dir = work / "trust-archive"
    archive_dir.mkdir(exist_ok=True)
    write_json(archive_dir / "publication-lock.json", {"schema": 1, "mode": "release", "commit": lock["commit"], "receiptSha256": sha(receipt)})
    (archive_dir / "release-receipt.json").write_bytes(receipt)
    trust_files = {"site/" + p.relative_to(trust).as_posix(): p for p in trust.rglob("*") if p.is_file()}
    trust_files["publication-lock.json"] = archive_dir / "publication-lock.json"
    trust_files["site/release-receipt.json"] = archive_dir / "release-receipt.json"
    trust_zip = work / TRUST_NAME
    existing_trust = find_asset(release(lock["commit"]), TRUST_NAME)
    if existing_trust and not trust_zip.exists():
        release_file(metadata_asset(existing_trust), trust_zip, name=TRUST_NAME)
    if trust_zip.exists():
        with zipfile.ZipFile(trust_zip) as archive:
            entries = archive.infolist()
            require(len(entries) == len(trust_files) and {e.filename for e in entries} == set(trust_files),
                    "已保存的信任候选路径不同")
            for entry in entries:
                expected_file = trust_files[entry.filename]
                require(not entry.is_dir() and not entry.flag_bits & 1
                        and stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                        and entry.file_size == expected_file.stat().st_size
                        and archive.read(entry) == expected_file.read_bytes(), "已保存的信任候选字节不同")
    else:
        zip_files(trust_files, trust_zip)
    trust_asset = upload(lock["commit"], trust_zip, TRUST_NAME)
    plan = {"schema": 1, "repository": repository(), "commit": lock["commit"], "base": base,
            "baseReceipt": meta["baseReceipt"], "baseVersions": meta["baseVersions"], "candidate": lock,
            "versions": meta["versions"], "retained": meta["retained"], "trustReceiptSha256": sha(receipt), "trustArchive": trust_asset}
    validate_plan(plan)
    plan_file = work / PLAN_NAME
    write_json(plan_file, plan)
    ref = upload(lock["commit"], plan_file, PLAN_NAME)
    write_json(work / "plan-ref.json", ref)
    return plan, ref

def stage(plan, ref, phase, docs, work, output):
    candidate_path, candidate_dir = package(plan["candidate"], work, "candidate")
    renderer = fixed_publisher(candidate_dir, plan["candidate"], work)
    lock = phase_lock(plan, phase)
    if phase == "pending":
        base_path, _ = package(plan["base"], work, "base")
        renderer.prepare(lock, docs, output, packet=base_path, pending_packet=candidate_path,
                         fetch=public, repo=repository())
        trust_zip = release_file(plan["trustArchive"], work / TRUST_NAME, name=TRUST_NAME)
        target = output / "preview-candidate" / (plan["trustArchive"]["sha256"] + ".zip")
        target.parent.mkdir()
        shutil.copyfile(trust_zip, target)
    else:
        renderer.prepare(lock, docs, output, packet=candidate_path, fetch=public, repo=repository())
    state = state_for(plan, ref, phase)
    validate_pair(state, read_json(output / "experience-release.json"), plan, ref)
    write_json(output / "preview-release.json", state)
    require(sum(p.stat().st_size for p in output.rglob("*") if p.is_file()) <= 900 * 1024 * 1024, "公开预览超过站点预算")

def stage_source(work, output):
    plan, ref = make_plan(work)
    current = resolve_current(work)
    write_json(work / "plan-ref.json", ref)
    write_json(work / "expected-lock.json", plan["candidate"])
    write_json(work / "expected-versions.json", plan["versions"])
    if current["state"] == state_for(plan, ref, "experience"):
        output_values(deploy="false", candidate_commit=plan["commit"])
        return
    if current["state"] is not None and current["state"]["phase"] == "pending":
        require(current["planRef"] == ref, "不能覆盖其他待发布计划")
    else:
        require(current["receipt"] == plan["baseReceipt"], "发布基线已改变")
    docs = docs_stage(plan["candidate"], work)
    stage(plan, ref, "pending", docs, work, output)
    write_json(work / "plan-ref.json", ref)
    write_json(work / "source-guard.json", current["guard"])
    write_json(work / "expected-lock.json", plan["candidate"])
    write_json(work / "expected-versions.json", plan["versions"])
    output_values(deploy="true", candidate_commit=plan["commit"])

def wait_pair(plan, ref, phase, seconds=180):
    end = time.monotonic() + seconds
    last = None
    while time.monotonic() < end:
        try:
            current = snapshot(plan["candidate"])
            validate_pair(current["state"], current["receipt"], plan, ref)
            require(current["state"]["phase"] == phase, "公开阶段尚未到达")
            return current
        except (ValueError, OSError, KeyError, TypeError) as error:
            last = error
            time.sleep(3)
    raise ValueError("等待公开阶段回执超时") from last

class SourceLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hrefs = set()

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.hrefs.update(value for name, value in attrs if name == "href" and value)

def verify_sources(lock, work):
    reports = []
    report = {"status": "RUNNING", "sources": reports}
    deadline = time.monotonic() + 13 * 60
    report_path = work / "public-source-report.json"
    write_json(report_path, report)
    try:
        base_url = lock["shell"] + "/corresponding-source/"
        parser = SourceLinks()
        parser.feed(public(base_url).decode("utf8"))
        parser.close()
        linked = {urllib.parse.urljoin(base_url, href) for href in parser.hrefs}
        for item in lock["sources"]:
            require(base_url + item["commit"] + ".zip" in linked
                    and base_url + item["commit"] + "/LICENSE" in linked, "公开源码索引缺少归档或许可链接")
            require(time.monotonic() < deadline, "公开源码校验超过十三分钟预算")
            path = work / "public-sources" / (item["commit"] + ".zip")
            if path.exists():
                require(path.is_file() and not path.is_symlink(), "源码下载缓存不是普通文件")
                path.unlink()
            public_file(base_url + path.name, item, path, timeout=min(300, deadline - time.monotonic()))
            with zipfile.ZipFile(path) as z:
                names = z.namelist()
                require(len(names) <= 20000 and len(names) == len(set(names)) and PUB.NOTICES <= set(names),
                        "公开对应源码缺少原始许可或条目过多")
                require(z.comment == item["commit"].encode("ascii"), "公开对应源码提交不符")
                for name in sorted(PUB.NOTICES):
                    info = z.getinfo(name)
                    require(0 < info.file_size <= 2 * 1024 * 1024 and not info.is_dir()
                            and not info.flag_bits & 1 and stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG),
                            "源码许可文件不合格")
                    require(time.monotonic() < deadline, "公开源码校验超过十三分钟预算")
                    actual = public(base_url + item["commit"] + "/" + name, limit=2 * 1024 * 1024)
                    require(time.monotonic() < deadline, "公开源码校验超过十三分钟预算")
                    require(actual == z.read(info), "公开许可与对应源码原件不同")
            reports.append({**item, "status": "PASS"})
            write_json(report_path, report)
            print(json.dumps(reports[-1], ensure_ascii=False), flush=True)
        require(time.monotonic() < deadline, "公开源码校验超过十三分钟预算")
        report["status"] = "PASS"
    except Exception as error:
        report.update(status="FAIL", error=type(error).__name__, detail=str(error)[:1000])
        raise
    finally:
        write_json(report_path, report)

def source_gate(work):
    ref = read_json(work / "plan-ref.json")
    plan = load_plan(ref, work)
    current = wait_pair(plan, ref, "pending")
    verify_sources(plan["candidate"], work)
    guard(current["guard"])
    write_json(work / "source-gate.json", {"schema": 1, "plan": ref, "guard": current["guard"],
                                         "reportSha256": sha_file(work / "public-source-report.json")})

def promote_trust(work):
    ref = read_json(work / "plan-ref.json")
    plan = load_plan(ref, work)
    gate = read_json(work / "source-gate.json")
    report = read_json(work / "public-source-report.json")
    require(gate.get("schema") == 1 and gate.get("plan") == ref
            and gate.get("reportSha256") == sha_file(work / "public-source-report.json")
            and report == {"status": "PASS", "sources": [{**item, "status": "PASS"} for item in plan["candidate"]["sources"]]},
            "缺少本次固定计划的完整源码验收")
    current = guard(gate["guard"])
    validate_pair(current["state"], current["receipt"], plan, ref)
    require(current["state"]["phase"] == "pending", "公开阶段已改变")
    expected = plan["trustReceiptSha256"]
    actual = public(plan["candidate"]["trust"] + "/release-receipt.json")
    if sha(actual) != expected:
        repo_name = os.environ.get("PREVIEW_TRUST_REPOSITORY", "")
        require(re.fullmatch(r"[A-Za-z0-9_.-]+", repo_name), "缺少独立信任仓名称配置")
        event_token = os.environ.get("PREVIEW_EVENT_TOKEN")
        require(event_token, "缺少限定到信任仓 Actions 的短期令牌")
        guard(current["guard"])
        api(f"repos/{repository().split('/')[0]}/{repo_name}/actions/workflows/preview-pages.yml/dispatches",
            method="POST", token=event_token, payload={"ref": "main", "inputs": {
                "source_commit": plan["commit"], "archive_sha256": plan["trustArchive"]["sha256"],
                "archive_bytes": str(plan["trustArchive"]["bytes"]), "receipt_sha256": expected}})
        end = time.monotonic() + 900
        while time.monotonic() < end:
            actual = public(plan["candidate"]["trust"] + "/release-receipt.json")
            if sha(actual) == expected:
                break
            time.sleep(5)
        else:
            raise ValueError("独立信任源未在有界期限内发布指定回执；保留当前 pending")
    require(sha(actual) == expected, "独立信任源回执不符")
    write_json(work / "trust-verification.json", {"status": "PASS", "commit": plan["commit"], "sha256": expected})

def stage_final(work, output):
    ref = read_json(work / "plan-ref.json")
    plan = load_plan(ref, work)
    current = resolve_current(work)
    require(current["planRef"] == ref, "公开计划已经变化")
    if current["state"]["phase"] == "experience":
        output_values(deploy="false")
        return
    require(sha(public(plan["candidate"]["trust"] + "/release-receipt.json")) == plan["trustReceiptSha256"],
            "信任源尚未就绪")
    docs = docs_stage(plan["candidate"], work)
    stage(plan, ref, "experience", docs, work, output)
    write_json(work / "final-guard.json", current["guard"])
    write_json(work / "expected-lock.json", plan["candidate"])
    write_json(work / "expected-versions.json", plan["versions"])
    output_values(deploy="true")

def docs_publish(work, docs, output):
    work.mkdir(parents=True, exist_ok=True)
    current = resolve_current(work)
    if current["plan"]:
        stage(current["plan"], current["planRef"], current["state"]["phase"], docs, work, output)
    else:
        path, packet_dir = package(current["lock"], work, "baseline")
        renderer = fixed_publisher(packet_dir, current["lock"], work)
        renderer.prepare(current["lock"], docs, output, packet=path, fetch=public, repo=repository())
    write_json(work / "docs-guard.json", current["guard"])

def live_config(work):
    work.mkdir(parents=True, exist_ok=True)
    current = resolve_current(work)
    require("pending" not in current["lock"], "体验尚有待发布版本")
    if current["plan"]:
        versions = current["plan"]["versions"]
    else:
        _, packet_dir = package(current["lock"], work, "baseline")
        versions = read_json(packet_dir / "versions.json")
    validate_versions(versions, current["lock"])
    write_json(work / "expected-lock.json", current["lock"])
    write_json(work / "expected-versions.json", versions)
    output_values(commit=current["lock"]["commit"])

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["inspect", "bundle", "stage-source", "trust", "stage-final", "verify-final",
                                              "docs-stage", "guard", "live-config", "verify-source", "source-gate"])
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--docs-stage", type=Path)
    parser.add_argument("--expected", type=Path)
    parser.add_argument("--resume-pending", action="store_true")
    args = parser.parse_args()
    work = args.work.resolve()
    work.mkdir(parents=True, exist_ok=True)
    if args.command == "inspect": inspect(work, args.resume_pending)
    elif args.command == "bundle": bundle(work)
    elif args.command == "stage-source":
        require(args.out is not None, "缺少公开输出"); stage_source(work, args.out.resolve())
    elif args.command == "source-gate": source_gate(work)
    elif args.command == "trust": promote_trust(work)
    elif args.command == "stage-final":
        require(args.out is not None, "缺少公开输出"); stage_final(work, args.out.resolve())
    elif args.command == "verify-final":
        ref = read_json(work / "plan-ref.json"); plan = load_plan(ref, work)
        current = wait_pair(plan, ref, "experience")
        write_json(work / "final-verification.json", {"status": "PASS", "commit": plan["commit"], "receipt": current["receipt"]})
    elif args.command == "docs-stage":
        require(args.docs_stage is not None and args.out is not None, "缺少文档或公开输出")
        docs_publish(work, args.docs_stage.resolve(), args.out.resolve())
    elif args.command == "guard":
        require(args.expected is not None, "缺少部署前绑定"); guard(read_json(args.expected))
    elif args.command == "live-config": live_config(work)
    elif args.command == "verify-source":
        current = resolve_current(work)
        lock = current["plan"]["candidate"] if current["plan"] else current["lock"]
        verify_sources(lock, work)
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
