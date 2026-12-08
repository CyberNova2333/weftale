#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""公开仓库双源预览发布：直接确定性构建并协调独立信任源，不创建任何预览 Release。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
HEX = re.compile(r"[a-f0-9]{64}")
COMMIT = re.compile(r"[a-f0-9]{40}")
BUILD_DATE = re.compile(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}")
REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
SCOPE_TRUST = re.compile(
    r"offline-trust/[a-f0-9]{64}/(?:bootstrap\.html|bootstrap\.js|worker\.js|payload/[a-f0-9]{64}\.txt)"
)
NOTICES = (
    "LICENSE",
    "LICENSE-ADDITIONAL_TERMS-zh-CN.md",
    "LICENSE-ADDITIONAL_TERMS-en.md",
    "ASSETS_LICENSES.md",
)
MAX_JSON = 512 * 1024
MAX_SITE_BYTES = 256 * 1024 * 1024
PUBLIC_RELEASE_KEYS = (
    "schema",
    "mode",
    "repository",
    "commit",
    "buildId",
    "origins",
    "versions",
    "trustReceiptSha256",
)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def canonical_json(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def _unique_pairs(items):
    result = {}
    for key, value in items:
        require(key not in result, "JSON 含重复字段")
        result[key] = value
    return result


def parse_json(data):
    require(len(data) <= MAX_JSON, "JSON 超出体积预算")
    value = json.loads(data, object_pairs_hook=_unique_pairs)
    require(isinstance(value, dict), "JSON 根节点必须为对象")
    return value


def read_json(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_JSON, "状态文件不合格")
    return parse_json(path.read_bytes())


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(canonical_json(value))


def clean_origin(value):
    require(isinstance(value, str), "缺少 HTTPS 源配置")
    parts = urllib.parse.urlsplit(value)
    require(
        parts.scheme == "https"
        and bool(parts.hostname)
        and parts.username is None
        and parts.password is None
        and not parts.query
        and not parts.fragment
        and parts.path in ("", "/")
        and "\\" not in value
        and not any(ord(c) <= 32 or ord(c) == 127 for c in value),
        "源地址须为无凭据纯 HTTPS origin",
    )
    require(parts.port in (None, 443), "源地址须使用 HTTPS 默认端口")
    host = parts.hostname.lower()
    return "https://" + ("[" + host + "]" if ":" in host else host)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_public(url, *, missing=False, limit=MAX_JSON):
    parsed = urllib.parse.urlsplit(url)
    require(
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and parsed.username is None
        and parsed.password is None
        and not parsed.fragment,
        "公开地址不合格",
    )
    query = urllib.parse.urlencode({"preview_verify": str(time.time_ns())})
    request_url = url + ("&" if parsed.query else "?") + query
    request = urllib.request.Request(
        request_url,
        headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"},
    )
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=30) as response:
            require(response.status == 200 and response.geturl() == request_url, "公开响应或重定向不合格")
            require(
                response.headers.get("Content-Encoding", "identity").lower() == "identity",
                "公开响应不允许压缩编码",
            )
            data = response.read(limit + 1)
            require(len(data) <= limit, "公开响应超出预算")
            return data
    except urllib.error.HTTPError as error:
        if missing and error.code == 404:
            return None
        raise


def api(endpoint, *, method="GET", payload=None, token=None):
    command = ["gh", "api", endpoint, "--method", method]
    if payload is not None:
        command += ["--input", "-"]
    env = dict(os.environ)
    if token:
        env["GH_TOKEN"] = token
    result = subprocess.run(
        command,
        input=canonical_json(payload) if payload is not None else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        timeout=90,
    )
    if result.returncode:
        raise ValueError("GitHub API 操作失败：" + endpoint)
    return parse_json(result.stdout) if result.stdout.strip() else None


def verified_commit(repo, commit):
    require(bool(REPO.fullmatch(repo)) and bool(COMMIT.fullmatch(commit)), "仓库或提交标识不合格")
    item = api(f"repos/{repo}/commits/{commit}")
    require(
        item.get("sha") == commit and bool(item.get("commit", {}).get("verification", {}).get("verified")),
        "候选来源提交必须具备有效签名",
    )


def output_values(**values):
    lines = []
    for name, value in values.items():
        require(
            bool(re.fullmatch(r"[a-z_][a-z0-9_]*", name))
            and "\n" not in str(value)
            and "\r" not in str(value),
            "输出字段不合格",
        )
        lines.append(f"{name}={value}\n")
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf8") as stream:
            stream.writelines(lines)
    print(json.dumps(values, ensure_ascii=False), flush=True)


def compute_trust_receipt(trust_dir, commit, trust_version):
    require(trust_dir.is_dir() and not trust_dir.is_symlink(), "信任产物目录缺失")
    require(bool(COMMIT.fullmatch(commit)) and bool(HEX.fullmatch(trust_version)), "信任回执标识不合格")
    files = {}
    for item in sorted(trust_dir.rglob("*")):
        require(not item.is_symlink(), "信任产物不得包含符号链接")
        if item.is_dir():
            continue
        require(item.is_file(), "信任产物仅允许普通文件")
        rel = item.relative_to(trust_dir).as_posix()
        require(rel in ("index.html", ".nojekyll") or bool(SCOPE_TRUST.fullmatch(rel)),
                "信任产物包含未授权路径：" + rel)
        files[rel] = sha256_file(item)
    require({"index.html", ".nojekyll"} <= files.keys(), "信任产物缺少根入口")
    receipt_bytes = canonical_json({
        "schema": 1,
        "commit": commit,
        "trustVersion": trust_version,
        "files": files,
    })
    return receipt_bytes, files


def validate_versions(versions, *, shell_origin, trust_origin, commit, build_date=None):
    require(
        isinstance(versions, dict)
        and set(versions) == {"buildId", "origins", "runtime", "editor", "trust"},
        "版本清单字段不合格",
    )
    require(versions["origins"] == {"shell": shell_origin, "trust": trust_origin}, "版本双源不符")
    build_id = versions["buildId"]
    require(isinstance(build_id, str), "buildId 格式不合格")
    if build_date is not None:
        require(build_id == f"{build_date}-{commit[:8]}", "buildId 与固定构建日期及提交不符")
    else:
        match = re.fullmatch(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}-([a-f0-9]{7,40})", build_id)
        require(bool(match) and commit.startswith(match[1]), "buildId 未绑定当前提交")
    for role, entry, folder in (
        ("runtime", "index.html", "offline-app"),
        ("editor", "editor.html", "offline-app"),
        ("trust", "trust.html", "offline-trust"),
    ):
        item = versions[role]
        require(
            isinstance(item, dict)
            and set(item) == {"version", "scope", "entry", "files"}
            and bool(HEX.fullmatch(item["version"]))
            and type(item["files"]) is int
            and 0 < item["files"] <= 20000
            and item["scope"] == f"/{folder}/{item['version']}/"
            and item["entry"] == entry,
            "角色版本 metadata 不合格：" + role,
        )
    require(versions["runtime"]["version"] != versions["editor"]["version"], "运行时与编辑器作用域必须独立")


def validate_release_meta(data, *, allow_extra=False):
    require(isinstance(data, dict), "发布清单必须为对象")
    allowed = set(PUBLIC_RELEASE_KEYS) | ({"buildDate", "trustFiles"} if allow_extra else set())
    require(set(PUBLIC_RELEASE_KEYS) <= set(data) <= allowed, "发布清单字段不合格")
    require(type(data["schema"]) is int and data["schema"] == 1 and data["mode"] == "experience",
            "发布清单模式不合格")
    require(bool(REPO.fullmatch(data["repository"])) and bool(COMMIT.fullmatch(data["commit"])),
            "发布清单仓库或提交不合格")
    require(bool(HEX.fullmatch(data["trustReceiptSha256"])), "信任回执摘要格式不合格")
    origins = data["origins"]
    require(isinstance(origins, dict) and set(origins) == {"shell", "trust"}, "发布清单双源字段不合格")
    shell_origin = clean_origin(origins["shell"])
    trust_origin = clean_origin(origins["trust"])
    require(shell_origin != trust_origin, "双源不得相同")
    require(origins == {"shell": shell_origin, "trust": trust_origin}, "双源需为规范纯 origin")
    build_date = data.get("buildDate")
    if build_date is not None:
        require(isinstance(build_date, str) and bool(BUILD_DATE.fullmatch(build_date)), "构建日期格式不合格")
    validate_versions(
        data["versions"],
        shell_origin=shell_origin,
        trust_origin=trust_origin,
        commit=data["commit"],
        build_date=build_date,
    )
    return {key: data[key] for key in PUBLIC_RELEASE_KEYS}


def stage(
    *,
    commit,
    build_date,
    shell_origin,
    trust_origin,
    docs_url,
    shop_url="",
    repo,
    work,
    out,
    runtime_dir=ROOT / "dist",
    editor_dir=ROOT / "dist-editor",
    skip_git_check=False,
    skip_signature_check=False,
):
    require(bool(COMMIT.fullmatch(commit)), "提交哈希不合格")
    require(bool(BUILD_DATE.fullmatch(build_date)), "构建日期须为 YYYY.MM.DD")
    require(bool(REPO.fullmatch(repo)), "仓库标识不合格")
    shell_origin = clean_origin(shell_origin)
    trust_origin = clean_origin(trust_origin)
    require(shell_origin != trust_origin, "双源不得相同")
    require(not out.exists() and not out.is_symlink(), "输出目录不得预先存在")

    if not skip_git_check:
        head = subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip()
        require(head == commit, "本地检出 HEAD 与目标提交不一致")
        dirty = subprocess.check_output(["git", "-C", str(ROOT), "status", "--porcelain"], text=True).strip()
        require(not dirty, "构建工作区必须干净")
    if not skip_signature_check:
        verified_commit(repo, commit)

    work.mkdir(parents=True, exist_ok=True)
    staged_dir = work / "staged"
    require(not staged_dir.exists(), "stage 临时目录已存在")
    cmd = [
        "node",
        str(ROOT / "build/pages-stage.mjs"),
        f"--runtime={runtime_dir}",
        f"--editor={editor_dir}",
        f"--out={staged_dir}",
    ]
    if docs_url:
        cmd.append(f"--docs-url={docs_url}")
    if shop_url:
        cmd.append(f"--shop-url={shop_url}")
    subprocess.run(cmd, check=True, cwd=ROOT)

    versions = read_json(staged_dir / "versions.json")
    validate_versions(
        versions,
        shell_origin=shell_origin,
        trust_origin=trust_origin,
        commit=commit,
        build_date=build_date,
    )
    receipt_bytes, trust_files = compute_trust_receipt(
        staged_dir / "trust", commit, versions["trust"]["version"]
    )
    receipt_sha = sha256_bytes(receipt_bytes)

    release_meta = {
        "schema": 1,
        "mode": "experience",
        "repository": repo,
        "commit": commit,
        "buildId": versions["buildId"],
        "origins": versions["origins"],
        "versions": versions,
        "trustReceiptSha256": receipt_sha,
    }
    validate_release_meta(release_meta)

    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".weftale-public-pages-", dir=out.parent) as td:
        site = Path(td) / "main"
        shutil.copytree(staged_dir / "main", site)
        src_dir = site / "corresponding-source"
        commit_dir = src_dir / commit
        commit_dir.mkdir(parents=True)
        for notice in NOTICES:
            src_notice = ROOT / notice
            require(src_notice.is_file() and not src_notice.is_symlink(), "缺少仓库许可文件：" + notice)
            shutil.copyfile(src_notice, commit_dir / notice)
        rendered = subprocess.run(
            ["node", str(ROOT / "build/pages-ui.mjs"), "--public-source"],
            input=canonical_json({
                "repository": repo,
                "commit": commit,
                "docsUrl": docs_url or "",
                "shopUrl": shop_url or "",
            }),
            stdout=subprocess.PIPE,
            check=True,
            cwd=ROOT,
            timeout=30,
        )
        (src_dir / "index.html").write_bytes(rendered.stdout)
        (site / "experience-release.json").write_bytes(canonical_json(release_meta))
        total_bytes = sum(p.stat().st_size for p in site.rglob("*") if p.is_file())
        require(total_bytes <= MAX_SITE_BYTES, "公开静态站点超出体积预算")
        site.rename(out)

    expectations = {**release_meta, "buildDate": build_date, "trustFiles": trust_files}
    write_json(work / "expected-release.json", expectations)
    output_values(
        commit=commit,
        build_date=build_date,
        trust_version=versions["trust"]["version"],
        trust_receipt_sha256=receipt_sha,
    )


def verify_live_trust_files(trust_origin, trust_version, trust_files):
    prefix = f"offline-trust/{trust_version}/"
    critical = [
        name
        for name in trust_files
        if name in ("index.html", ".nojekyll")
        or name in (prefix + "worker.js", prefix + "bootstrap.html", prefix + "bootstrap.js")
    ]
    for name in sorted(critical):
        data = fetch_public(f"{trust_origin}/{name}", limit=4 * 1024 * 1024)
        require(sha256_bytes(data) == trust_files[name], f"独立信任站文件摘要不符：{name}")


def promote_trust(work, *, timeout=900, interval=10):
    expected = read_json(work / "expected-release.json")
    public_meta = validate_release_meta(expected, allow_extra=True)
    trust_files = expected.get("trustFiles")
    require(isinstance(trust_files, dict) and expected.get("buildDate"), "缺少信任站文件期望清单")
    trust_origin = public_meta["origins"]["trust"]
    expected_sha = public_meta["trustReceiptSha256"]
    trust_version = public_meta["versions"]["trust"]["version"]

    actual = fetch_public(trust_origin + "/release-receipt.json", missing=True)
    if actual is None or sha256_bytes(actual) != expected_sha:
        repo_name = os.environ.get("PREVIEW_TRUST_REPOSITORY", "")
        require(bool(re.fullmatch(r"[A-Za-z0-9_.-]+", repo_name)), "缺少独立信任仓名称配置")
        event_token = os.environ.get("PREVIEW_EVENT_TOKEN", "")
        require(bool(event_token), "缺少限定到信任仓 Actions 的短期令牌")
        owner = public_meta["repository"].split("/", 1)[0]
        api(
            f"repos/{owner}/{repo_name}/actions/workflows/preview-pages.yml/dispatches",
            method="POST",
            token=event_token,
            payload={
                "ref": "main",
                "inputs": {
                    "source_commit": public_meta["commit"],
                    "build_date": expected["buildDate"],
                    "trust_version": trust_version,
                    "receipt_sha256": expected_sha,
                },
            },
        )
        deadline = time.monotonic() + timeout
        last_error = "waiting for trust-weftale deployment"
        while time.monotonic() < deadline:
            try:
                actual = fetch_public(trust_origin + "/release-receipt.json", missing=True)
                if actual is not None and sha256_bytes(actual) == expected_sha:
                    break
                last_error = "public trust receipt does not match expected sha256 yet"
            except (OSError, ValueError, urllib.error.URLError) as error:
                last_error = str(error)
            time.sleep(min(interval, max(0, deadline - time.monotonic())))
        else:
            raise ValueError("独立信任源未在期限内完成发布：" + last_error)

    require(actual is not None and sha256_bytes(actual) == expected_sha, "独立信任源回执不符")
    receipt = parse_json(actual)
    require(
        receipt.get("schema") == 1
        and receipt.get("commit") == public_meta["commit"]
        and receipt.get("trustVersion") == trust_version
        and receipt.get("files") == trust_files,
        "独立信任源回执内容不符",
    )
    verify_live_trust_files(trust_origin, trust_version, trust_files)
    write_json(
        work / "trust-verification.json",
        {"status": "PASS", "commit": public_meta["commit"], "trustReceiptSha256": expected_sha},
    )


def verify_trust(work):
    expected = read_json(work / "expected-release.json")
    public_meta = validate_release_meta(expected, allow_extra=True)
    trust_origin = public_meta["origins"]["trust"]
    actual = fetch_public(trust_origin + "/release-receipt.json")
    require(sha256_bytes(actual) == public_meta["trustReceiptSha256"], "临部署核对独立信任源回执失败")


def verify_final(work, *, timeout=180, interval=3):
    expected = read_json(work / "expected-release.json")
    public_meta = validate_release_meta(expected, allow_extra=True)
    shell_origin = public_meta["origins"]["shell"]
    deadline = time.monotonic() + timeout
    last_error = "missing public experience-release.json"
    while time.monotonic() < deadline:
        try:
            raw = fetch_public(shell_origin + "/experience-release.json", missing=True)
            if raw is not None and parse_json(raw) == public_meta:
                write_json(
                    work / "final-verification.json",
                    {"status": "PASS", "commit": public_meta["commit"], "receipt": public_meta},
                )
                return
            last_error = "experience-release.json does not match expected candidate yet"
        except (OSError, ValueError, urllib.error.URLError) as error:
            last_error = str(error)
        time.sleep(min(interval, max(0, deadline - time.monotonic())))
    raise ValueError("等待主站正式回执收敛超时：" + last_error)


def live_config(shell_origin, work):
    shell_origin = clean_origin(shell_origin)
    raw = fetch_public(shell_origin + "/experience-release.json")
    public_meta = validate_release_meta(parse_json(raw))
    require(public_meta["origins"]["shell"] == shell_origin, "公网回执 shell origin 与查询地址不符")
    trust_raw = fetch_public(public_meta["origins"]["trust"] + "/release-receipt.json")
    require(sha256_bytes(trust_raw) == public_meta["trustReceiptSha256"], "独立信任源当前回执摘要不符")
    trust_receipt = parse_json(trust_raw)
    require(
        trust_receipt.get("schema") == 1
        and trust_receipt.get("commit") == public_meta["commit"]
        and trust_receipt.get("trustVersion") == public_meta["versions"]["trust"]["version"],
        "独立信任源回执内容与主站回执不一致",
    )
    work.mkdir(parents=True, exist_ok=True)
    write_json(work / "expected-release.json", public_meta)
    output_values(
        commit=public_meta["commit"],
        trust_receipt_sha256=public_meta["trustReceiptSha256"],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_stage = sub.add_parser("stage")
    p_stage.add_argument("--commit", required=True)
    p_stage.add_argument("--build-date", required=True)
    p_stage.add_argument("--shell-origin", required=True)
    p_stage.add_argument("--trust-origin", required=True)
    p_stage.add_argument("--docs-url", default="")
    p_stage.add_argument("--shop-url", default="")
    p_stage.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    p_stage.add_argument("--runtime", type=Path, default=ROOT / "dist")
    p_stage.add_argument("--editor", type=Path, default=ROOT / "dist-editor")
    p_stage.add_argument("--work", type=Path, required=True)
    p_stage.add_argument("--out", type=Path, required=True)
    p_stage.add_argument("--skip-git-check", action="store_true")
    p_stage.add_argument("--skip-signature-check", action="store_true")

    for name in ("promote-trust", "verify-trust", "verify-final"):
        p = sub.add_parser(name)
        p.add_argument("--work", type=Path, required=True)

    p_live = sub.add_parser("live-config")
    p_live.add_argument("--shell-origin", required=True)
    p_live.add_argument("--work", type=Path, required=True)

    args = parser.parse_args()
    if args.command == "stage":
        stage(
            commit=args.commit,
            build_date=args.build_date,
            shell_origin=args.shell_origin,
            trust_origin=args.trust_origin,
            docs_url=args.docs_url,
            shop_url=args.shop_url,
            repo=args.repo,
            work=args.work.resolve(),
            out=args.out.resolve(),
            runtime_dir=args.runtime.resolve(),
            editor_dir=args.editor.resolve(),
            skip_git_check=args.skip_git_check,
            skip_signature_check=args.skip_signature_check,
        )
    elif args.command == "promote-trust":
        promote_trust(args.work.resolve())
    elif args.command == "verify-trust":
        verify_trust(args.work.resolve())
    elif args.command == "verify-final":
        verify_final(args.work.resolve())
    else:
        live_config(args.shell_origin, args.work.resolve())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
