#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""统一发布的审批入口。只使用本仓经批准的固定 Release 工件；不自行导出或批准源码。"""
import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath

HEX = re.compile(r"[a-f0-9]{64}")
COMMIT = re.compile(r"[a-f0-9]{40}")
SCOPE = re.compile(r"(main/offline-app|trust/offline-trust)/[a-f0-9]{64}/(?:bootstrap\.html|bootstrap\.js|worker\.js|payload/[a-f0-9]{64}\.txt)")
SOURCE = re.compile(r"sources/([a-f0-9]{40})\.zip")
ROOT_FILES = {"versions.json", "composition.json", "main/index.html", "main/.nojekyll",
              "main/launcher-worker.js", "trust/index.html", "trust/.nojekyll"}
NOTICES = {"LICENSE", "LICENSE-ADDITIONAL_TERMS-zh-CN.md",
           "LICENSE-ADDITIONAL_TERMS-en.md", "ASSETS_LICENSES.md"}
LIMIT = 1800 * 1024 * 1024

def require(ok, message):
    if not ok:
        raise ValueError(message)

TRUST_ORIGIN_MIGRATIONS = {("https://trust-weftale.cbnv.me", "https://trust.weftale.cbnv.me")}

def trust_origin_compatible(old, new):
    return old == new or (old, new) in TRUST_ORIGIN_MIGRATIONS

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def regular(path):
    return path.is_file() and not path.is_symlink()

def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))+"\n").encode()

def load_json(path):
    require(regular(path) and path.stat().st_size <= 256*1024, "审批或版本清单不合格")
    return json.loads(path.read_text(encoding="utf8"))

def read_lock(path):
    return validate_lock(load_json(path))

def validate_lock(lock):
    require(lock.get("schema") == 1 and lock.get("mode") in ("docs-only", "source-ready", "experience"), "审批模式不合格")
    for k in ("shell", "trust"):
        u = urllib.parse.urlsplit(lock.get(k, ""))
        require(u.scheme == "https" and bool(u.hostname) and not u.username and not u.password and not u.path and not u.query and not u.fragment and u.netloc == u.hostname, "须使用独立 HTTPS 纯源")
    require(lock["shell"] != lock["trust"], "双源不得相同")
    if lock["mode"] == "docs-only":
        require(set(lock) == {"schema","mode","shell","trust"}, "仅文档模式不得携带发布审批")
        return lock
    fields={"schema","mode","shell","trust","commit","asset","sources"}
    require(set(lock)==fields or (lock["mode"]=="experience" and set(lock)==fields|{"pending"}), "正式审批字段不合格")
    require(bool(COMMIT.fullmatch(lock.get("commit",""))), "来源提交不合格")
    asset = lock["asset"]
    require(type(asset.get("id")) is int and asset["id"] > 0 and type(asset.get("bytes")) is int and 0 < asset["bytes"] <= LIMIT and bool(HEX.fullmatch(asset.get("sha256",""))), "固定工件审批不合格")
    sources = lock["sources"]
    require(isinstance(sources,list) and 1 <= len(sources) <= 30, "对应源码审批为空")
    seen=set()
    for entry in sources:
        c=entry.get("commit","")
        require(bool(COMMIT.fullmatch(c)) and c not in seen and bool(HEX.fullmatch(entry.get("sha256",""))) and type(entry.get("bytes")) is int and 0 < entry["bytes"] <= 100*1024*1024, "对应源码审批不合格")
        seen.add(c)
    require(lock["commit"] in seen, "缺少当前版本的获准对应源码")
    if "pending" in lock:
        pending=lock["pending"]
        require(isinstance(pending,dict) and set(pending) in ({"commit","asset","sources"},{"commit","asset","sources","trust"}), "待发布审批字段不合格")
        if "trust" in pending:
            require(isinstance(pending["trust"],str) and trust_origin_compatible(lock["trust"],pending["trust"]) and pending["trust"]!=lock["trust"], "待发布信任源迁移未获允许")
        candidate=validate_lock(pending_lock(lock))
        require(candidate["commit"]!=lock["commit"], "待发布版本须区别于当前版本")
        require_sources_retained(lock["sources"],candidate["sources"])
    return lock

def pending_lock(lock):
    return {"schema":1,"mode":"experience","shell":lock["shell"],"trust":lock["trust"],**lock["pending"]}

def require_sources_retained(previous,current):
    available={e["commit"]:e for e in current}
    require(all(available.get(e["commit"])==e for e in previous), "不得隐式删除或更改已发布对应源码")

def sources_published(sources,prior):
    available={e["commit"]:e for e in prior["sources"]}
    return all(available.get(e["commit"])==e for e in sources)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None

def fetch_public(url, *, missing=False):
    try:
        with urllib.request.build_opener(NoRedirect).open(urllib.request.Request(url,headers={"Cache-Control":"no-cache"}),timeout=15) as r:
            require(r.status==200 and r.url==url, "公开回执响应不合格")
            data=r.read(512*1024+1)
            require(len(data)<=512*1024, "公开回执超出预算")
            return data
    except urllib.error.HTTPError as exc:
        if missing and exc.code==404:
            return None
        raise

def download_asset(lock, target, repo):
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",repo or ""), "缺少本仓身份")
    asset=lock["asset"]
    with target.open("xb") as f:
        subprocess.run(["gh","api","-H","Accept: application/octet-stream",f"repos/{repo}/releases/assets/{asset['id']}"],stdout=f,check=True,timeout=180)
    require(target.stat().st_size==asset["bytes"] and digest(target)==asset["sha256"], "批准工件摘要不符")

def extract_packet(archive, dest, lock):
    """只接受预先批准的版本字节及显式源码 ZIP，不解出源码 ZIP 内部。"""
    require(regular(archive) and archive.stat().st_size==lock["asset"]["bytes"] and digest(archive)==lock["asset"]["sha256"], "批准工件摘要不符")
    approved={e["commit"]:e for e in lock["sources"]}
    seen=set();total=0
    with zipfile.ZipFile(archive) as z:
        require(len(z.infolist())<=20000, "工件条目过多")
        for item in z.infolist():
            name=item.filename; mode=item.external_attr >> 16
            require(not item.is_dir() and not item.flag_bits&1 and stat.S_IFMT(mode) in (0,stat.S_IFREG), "工件仅接受未加密普通文件")
            require(name not in seen and not any(p in ("",".","..") for p in name.split("/")) and not PurePosixPath(name).is_absolute(), "工件路径冲突")
            src=SOURCE.fullmatch(name)
            require(name in ROOT_FILES or SCOPE.fullmatch(name) or (src and src[1] in approved), "工件含未登记的文件")
            require(0<=item.file_size<=100*1024*1024, "单文件超出预算")
            total+=item.file_size;require(total<=LIMIT,"工件超出解包预算")
            seen.add(name);p=dest/name;p.parent.mkdir(parents=True,exist_ok=True)
            with z.open(item) as f,p.open("xb") as g:
                shutil.copyfileobj(f,g)
    require(ROOT_FILES-{"composition.json"} <= seen, "缺少发布根文件")
    versions=load_json(dest/"versions.json")
    require(versions.get("origins")=={"shell":lock["shell"],"trust":lock["trust"]}, "批准工件的双源不符")
    build=versions.get("buildId","").rsplit("-",1)[-1]
    require(re.fullmatch("[a-f0-9]{7,40}",build) and lock["commit"].startswith(build), "批准工件来源不符")
    for c,e in approved.items():
        p=dest/"sources"/(c+".zip")
        require(regular(p) and p.stat().st_size==e["bytes"] and digest(p)==e["sha256"], "获准对应源码摘要不符")
        with zipfile.ZipFile(p) as z:
            names=z.namelist()
            require(len(names)==len(set(names)) and NOTICES <= set(names), "对应源码缺少必要许可文件或有重复条目")
    return versions

def trust_receipt(site,lock):
    files={}
    for p in sorted(site.rglob("*")):
        require(not p.is_symlink(),"信任产物含链接")
        if p.is_file():
            name=p.relative_to(site).as_posix()
            require(name in {"index.html",".nojekyll"} or SCOPE.fullmatch("trust/"+name),"信任产物边界不符")
            files[name]=digest(p)
    return json_bytes({"schema":1,"commit":lock["commit"],"packageSha256":lock["asset"]["sha256"],"files":files})

class EntryNavigation(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.markers=[];self.sources=[];self.docs=[]

    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=="meta" and attrs.get("name")=="weftale-pages-ui":self.markers.append(attrs.get("content"))
        if tag=="a" and "data-pages-source" in attrs:self.sources.append(attrs.get("href"))
        if tag=="a" and "data-pages-docs" in attrs:self.docs.append(attrs.get("href"))

def source_navigation(text):
    navigation=EntryNavigation();navigation.feed(text);navigation.close()
    if not navigation.markers:return False,None
    require(navigation.markers==["2"],"入口样式标记不合格")
    require(navigation.sources==["/corresponding-source/"],"入口对应源码导航不合格")
    require(len(set(navigation.docs))<=1,"入口文档导航不一致")
    docs_url=navigation.docs[0] if navigation.docs else None
    if navigation.docs:
        require(isinstance(docs_url,str) and docs_url,"入口文档导航不合格")
        parsed=urllib.parse.urlsplit(docs_url)
        require(parsed.scheme=="https" and parsed.hostname and parsed.username is None and parsed.password is None,"入口文档地址必须为无凭据 HTTPS")
    return True,docs_url

def add_sources(site,packet,lock,*,active_commit=None):
    home=site/"index.html";text=home.read_text(encoding="utf8")
    modern,docs_url=source_navigation(text)
    require("</html>" in text,"入口格式不合格")
    target=site/"corresponding-source";target.mkdir()
    for e in lock["sources"]:
        c=e["commit"];src=packet/"sources"/(c+".zip")
        shutil.copyfile(src,target/(c+".zip"))
        with zipfile.ZipFile(src) as z:
            folder=target/c;folder.mkdir()
            for name in sorted(NOTICES):
                info=z.getinfo(name);require(info.file_size<=2*1024*1024,"许可文件超出预算")
                (folder/name).write_bytes(z.read(info))
    rendered=subprocess.run(["node",str(Path(__file__).with_name("pages-ui.mjs")),"--sources"],
        input=json_bytes({"sources":lock["sources"],"activeCommit":active_commit or lock["commit"],"docsUrl":docs_url}),
        stdout=subprocess.PIPE,check=True,timeout=30)
    (target/"index.html").write_bytes(rendered.stdout)
    if not modern:
        # 旧工件在源码准备阶段仍需生成与旧 publisher 完全相同的入口字节。
        link='<p><a href="/corresponding-source/">对应源代码与许可</a></p>'
        home.write_text(text.replace("</html>",link+"</html>",1),encoding="utf8")

def public_receipt(lock,composition,trust_hash):
    return {"schema":1,"mode":lock["mode"],"commit":lock["commit"],"packageSha256":lock["asset"]["sha256"],
            "retained":composition["retained"],"sources":lock["sources"],"trustReceiptSha256":trust_hash}

def prepare(lock,docs,output,*,packet=None,pending_packet=None,fetch=fetch_public,repo=None,trust_output=None):
    require(not output.exists() and not output.is_symlink(),"发布目录必须不存在")
    require(pending_packet is None or "pending" in lock,"没有待发布审批不得指定待发布工件")
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".weftale-publish-",dir=output.parent) as td:
        staged=Path(td)/"main"
        _prepare(lock,docs,staged,packet=packet,pending_packet=pending_packet,fetch=fetch,repo=repo,trust_output=trust_output)
        require(sum(p.stat().st_size for p in staged.rglob("*") if p.is_file())<=900*1024*1024,"公开站点超过发布预算")
        require(not output.exists() and not output.is_symlink(),"发布目录已存在")
        staged.rename(output)

def stage_packet(lock,docs,temp,packet,repo):
    temp.mkdir()
    zip_path=packet or temp/"approved.zip"
    if packet is None:
        download_asset(lock,zip_path,repo)
    unpack=temp/"packet";unpack.mkdir();extract_packet(zip_path,unpack,lock)
    composed=temp/"composed"
    subprocess.run(["node",str(Path(__file__).with_name("pages-compose.mjs")),"--current="+str(unpack),"--docs-stage="+str(docs),"--out="+str(composed)],check=True,stdout=subprocess.DEVNULL)
    return unpack,composed,load_json(composed/"composition.json"),trust_receipt(composed/"trust",lock)

def require_preserved_files(active,candidate):
    # 名称保留不足以证明不可变：旧作用域内的每个文件须保持完全相同。
    for side,folder in (("main","offline-app"),("trust","offline-trust")):
        for p in (active/side/folder).rglob("*"):
            if p.is_file():
                q=candidate/p.relative_to(active)
                require(regular(q) and digest(p)==digest(q),"待发布工件改变已发布作用域的字节")

def _prepare(lock,docs,output,*,packet=None,pending_packet=None,fetch=fetch_public,repo=None,trust_output=None):
    prior=fetch(lock["shell"]+"/experience-release.json",missing=True)
    prior=json.loads(prior) if prior is not None else None
    if prior is not None:
        require(prior.get("schema")==1 and prior.get("mode") in ("source-ready","experience"),"线上发布回执无法识别")
    if lock["mode"]=="docs-only":
        require(prior is None,"禁止在已有体验或源码发布时回退为仅文档站")
        shutil.copytree(docs,output)
        return
    with tempfile.TemporaryDirectory(prefix="weftale-approved-") as td:
        temp=Path(td)
        unpack,composed,comp,trust_bytes=stage_packet(lock,docs,temp/"active",packet,repo)
        receipt=public_receipt(lock,comp,hashlib.sha256(trust_bytes).hexdigest())
        source_lock,source_packet=lock,unpack
        trust_site,output_trust=composed/"trust",trust_bytes
        trust_origin=lock["trust"]
        candidate_bytes=None
        if "pending" in lock:
            require(prior is not None and prior["mode"]=="experience" and prior["commit"]==lock["commit"] and prior["packageSha256"]==lock["asset"]["sha256"],"升级源码准备须保留线上当前体验")
            candidate=pending_lock(lock)
            trust_origin=candidate["trust"]
            pending_unpack,pending_composed,pending_comp,candidate_bytes=stage_packet(candidate,docs,temp/"pending",pending_packet,repo)
            for side in ("main","trust"):
                require(set(comp["retained"][side])<=set(pending_comp["retained"][side]),"待发布工件未完整保留当前版本")
            require_preserved_files(composed,pending_composed)
            active_files=json.loads(trust_bytes)["files"];candidate_files=json.loads(candidate_bytes)["files"]
            require(all(candidate_files.get(name)==value for name,value in active_files.items()),"待发布信任源未完整保留当前文件")
            require_sources_retained(lock["sources"],candidate["sources"])
            source_lock,source_packet=candidate,pending_unpack
            receipt["sources"]=candidate["sources"]
            receipt["pending"]={"commit":candidate["commit"],"packageSha256":candidate["asset"]["sha256"],"trustReceiptSha256":hashlib.sha256(candidate_bytes).hexdigest()}
            trust_site,output_trust=pending_composed/"trust",candidate_bytes
        if prior is not None:
            for side in ("main","trust"):
                require(set(prior["retained"][side])<=set(receipt["retained"][side]),"不得隐式删除已发布版本")
            require_sources_retained(prior["sources"],receipt["sources"])
            require(prior["mode"]!="experience" or lock["mode"]=="experience","已有体验不得退回源码准备状态")
        # 首发及升级都必须先公开源码；升级准备继续使用当前体验的全部主站字节。
        if lock["mode"]=="experience":
            require(prior is not None,"首次启用须先发布获准对应源码")
            if prior["mode"]=="source-ready":
                require(prior["packageSha256"]==lock["asset"]["sha256"] and prior["commit"]==lock["commit"] and prior["sources"]==lock["sources"],"首发源码准备回执与当前批准工件不符")
            if "pending" not in lock:
                require(sources_published(lock["sources"],prior),"升级须先公开所有获准对应源码")
                if "pending" in prior:
                    require(prior["pending"]=={"commit":lock["commit"],"packageSha256":lock["asset"]["sha256"],"trustReceiptSha256":hashlib.sha256(trust_bytes).hexdigest()},"切换版本与公开待发布回执不符")
            actual=fetch(trust_origin+"/release-receipt.json")
            if candidate_bytes is not None and actual==candidate_bytes:
                require(sources_published(source_lock["sources"],prior),"待发布信任源上线前须先公开对应源码")
                receipt["trustReceiptSha256"]=hashlib.sha256(actual).hexdigest()
            else:
                require(actual==trust_bytes,"独立信任源未发布对应的批准工件")
            for name,expected in json.loads(trust_bytes)["files"].items():
                if name.endswith("/worker.js") or name.endswith("/bootstrap.html") or name.endswith("/bootstrap.js"):
                    data=fetch(trust_origin+"/"+name)
                    require(hashlib.sha256(data).hexdigest()==expected,"独立信任源版本回执不符")
            shutil.copytree(composed/"main",output)
        else:
            shutil.copytree(docs,output)
        add_sources(output,source_packet,source_lock,active_commit=receipt["commit"])
        (output/"experience-release.json").write_bytes(json_bytes(receipt))
        if trust_output is not None:
            require(not trust_output.exists(),"信任产物输出已存在")
            shutil.copytree(trust_site,trust_output)
            (trust_output/"release-receipt.json").write_bytes(output_trust)

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--lock",type=Path,required=True);p.add_argument("--docs-stage",type=Path,required=True);p.add_argument("--out",type=Path,required=True);p.add_argument("--packet",type=Path);p.add_argument("--pending-packet",type=Path);p.add_argument("--trust-out",type=Path);a=p.parse_args()
    prepare(read_lock(a.lock),a.docs_stage,a.out,packet=a.packet,pending_packet=a.pending_packet,repo=os.environ.get("GITHUB_REPOSITORY"),trust_output=a.trust_out)
if __name__=="__main__":
    main()
