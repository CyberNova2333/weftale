#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""发布编排回归：使用原创最小夹具，不含真实私有源码或网络部署。"""
import base64
import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urljoin

ROOT=Path(__file__).resolve().parents[2]
SPEC=importlib.util.spec_from_file_location("publication",ROOT/"build/pages-publish.py")
m=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(m)
COMMIT="a"*40
ORIGINS={"shell":"https://app.example.test","trust":"https://trust.example.test"}
# 已批准 9056a255 原始入口的固定公开字节；不依赖测试机上的历史发布目录。
LEGACY_HOME='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale · 织叙</title><h1>Weftale · 织叙</h1><ul><li><a href="/offline-app/729c6f663ae2b4e90f1d27e06a81aef49cff69f5d4292a0bf067b8d2e136b513/bootstrap.html">运行时</a></li><li><a href="/offline-app/4d5e18affa51a29778503a1d6954e2906ca15b29f56744859fb5648ed3049161/bootstrap.html">编辑器</a></li><li><a href="https://docs.cbnv.me/weftale/">正式文档</a></li></ul></html>'

class HtmlDocument(HTMLParser):
    def __init__(self,text):
        super().__init__(convert_charrefs=True)
        self.tags=[];self.styles=[];self.style=None;self.scripts=[];self.script=None
        self.feed(text);self.close()
    def handle_starttag(self,tag,attrs):
        self.tags.append((tag,dict(attrs)))
        if tag=="style":self.style=[]
        if tag=="script":self.script=[]
    def handle_endtag(self,tag):
        if tag=="style" and self.style is not None:
            self.styles.append("".join(self.style));self.style=None
        if tag=="script" and self.script is not None:
            self.scripts.append("".join(self.script));self.script=None
    def handle_data(self,data):
        if self.style is not None:self.style.append(data)
        if self.script is not None:self.script.append(data)
    def elements(self,name):return [attrs for tag,attrs in self.tags if tag==name]

def rendered_sources(sources,active_commit,docs_url=None):
    return subprocess.run(["node",str(ROOT/"build/pages-ui.mjs"),"--sources"],
        input=m.json_bytes({"sources":sources,"activeCommit":active_commit,"docsUrl":docs_url}),
        stdout=subprocess.PIPE,check=True,timeout=30).stdout

def put(root,name,text):
    p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text,encoding="utf8")
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def fixture(base,*,commit=COMMIT,label="初始夹具",previous=None,docs_url=None,legacy=False,origins=ORIGINS):
    raw=base/"runtime";editor=base/"editor";id="b"*64
    for folder,role in [(raw,"runtime"),(editor,"editor")]:
        put(folder,"pages-build.json",json.dumps({"target":role,"origins":origins}))
        put(folder,"rpm.json",json.dumps({"buildChannel":"release","buildId":"2026.12.02-"+commit[:8],"manifestHash":"fixture"}))
        put(folder,"web-shell.csp","default-src 'self'; script-src 'self'; frame-src "+origins["trust"])
        put(folder,"web-trust.csp","default-src 'self'; frame-ancestors "+origins["shell"])
        put(folder,"codec-sandbox.csp","default-src 'none'")
    for folder in [raw,editor,raw/"offline-app"/id,raw/"offline-trust"/id]:
        put(folder,"licenses/runtime-dependencies.txt","third-party license fixture")
    put(raw,"index.html",f"<html><head></head><body>{label}</body></html>")
    put(raw,"offline-app/"+id+"/rpm.json","{}")
    put(raw,"offline-trust/"+id+"/trust.html",f"<html><head></head><body>{label}</body></html>")
    put(editor,"editor.html",f"<html><head></head><body>{label}</body></html>")
    put(editor,"assets/editor.js","export const value = "+json.dumps(label)+";")
    put(editor,".vite/manifest.json",json.dumps({"editor.html":{"file":"assets/editor.js"}}))
    current=base/"current"
    options={"runtime":str(raw),"editor":str(editor),"output":str(current)}
    if docs_url is not None:options["docsUrl"]=docs_url
    subprocess.run(["node","--input-type=module","-e","import {stagePages} from './build/pages-stage.mjs'; stagePages(JSON.parse(process.argv[1]))",json.dumps(options)],cwd=ROOT,check=True)
    if legacy:
        versions=json.loads((current/"versions.json").read_bytes())
        put(current,"main/index.html",'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale · 织叙</title><h1>Weftale · 织叙</h1><ul><li><a href="'+versions["runtime"]["scope"]+'bootstrap.html">运行时</a></li><li><a href="'+versions["editor"]["scope"]+'bootstrap.html">编辑器</a></li></ul></html>')
    docs=base/"docs"
    put(docs,"index.html","<html><body>文档夹具</body></html>");put(docs,".nojekyll","")
    payload=b"approved documentation fixture"
    digest=hashlib.sha256(payload).hexdigest();name=f"weftale-{commit}-{digest}.zip"
    p=docs/"central-docs-transfer/v1"/name;p.parent.mkdir(parents=True);p.write_bytes(payload)
    put(docs,"central-docs-transfer/v1/manifest.json",json.dumps({"schema":1,"snapshot":{"slug":"weftale","storage":"pages","commit":commit,"sequence":81,"sha256":digest,"bytes":len(payload),"asset":name}}))
    source=base/"fixture-source.zip"
    with zipfile.ZipFile(source,"w") as z:
        for n in sorted(m.NOTICES):z.writestr(n,"原创许可夹具")
        z.writestr("src/fixture.txt",label)
    files={path.relative_to(current).as_posix():path.read_bytes() for path in current.rglob("*") if path.is_file()}
    sources=[]
    if previous is not None:
        old_packet,old_lock=previous
        with zipfile.ZipFile(old_packet) as z:
            for name in z.namelist():
                if name.startswith(("main/offline-app/","trust/offline-trust/","sources/")):
                    if name in files:assert files[name]==z.read(name)
                    else:files[name]=z.read(name)
        sources=list(old_lock["sources"])
    files["sources/"+commit+".zip"]=source.read_bytes()
    packet=base/"packet.zip"
    with zipfile.ZipFile(packet,"w",compression=zipfile.ZIP_DEFLATED) as z:
        for name,data in sorted(files.items()):z.writestr(name,data)
    sources.append({"commit":commit,"sha256":sha(source),"bytes":source.stat().st_size})
    lock={"schema":1,"mode":"source-ready",**origins,"commit":commit,
          "asset":{"id":1,"sha256":sha(packet),"bytes":packet.stat().st_size},"sources":sources}
    return docs,packet,lock

def file_bytes(root):
    return {p.relative_to(root).as_posix():p.read_bytes() for p in root.rglob("*") if p.is_file()}

def upgrade_fixture(root,*,legacy=False):
    docs,packet,source_lock=fixture(root/"old",legacy=legacy)
    source_ready=root/"old-sources";trust=root/"old-trust"
    m.prepare(source_lock,docs,source_ready,packet=packet,fetch=lambda *a,**k:None,trust_output=trust)
    live={"main":source_ready,"trust":trust}
    def fetch(url,**kwargs):
        if url==ORIGINS["shell"]+"/experience-release.json":return (live["main"]/"experience-release.json").read_bytes()
        if url.startswith(ORIGINS["trust"]+"/"):return (live["trust"]/url[len(ORIGINS["trust"])+1:]).read_bytes()
        raise AssertionError(url)
    active={**source_lock,"mode":"experience"};main=root/"old-main"
    m.prepare(active,docs,main,packet=packet,fetch=fetch);live["main"]=main
    _,next_packet,next_source=fixture(root/"next",commit="c"*40,label="升级夹具",previous=(packet,active))
    next_lock={**next_source,"mode":"experience"}
    pending={**active,"pending":{key:next_lock[key] for key in ("commit","asset","sources")}}
    lock_file=root/"pending-lock.json";lock_file.write_text(json.dumps(pending));pending=m.read_lock(lock_file)
    return SimpleNamespace(docs=docs,packet=packet,active=active,main=main,trust=trust,live=live,fetch=fetch,
                           next_packet=next_packet,next_lock=next_lock,pending=pending)

def alter_packet(source,target,change):
    with zipfile.ZipFile(source) as src,zipfile.ZipFile(target,"w",compression=zipfile.ZIP_DEFLATED) as dst:
        for entry in src.infolist():
            data=change(entry.filename,src.read(entry))
            if data is not None:dst.writestr(entry.filename,data)
    return {"id":1,"sha256":sha(target),"bytes":target.stat().st_size}

class Publication(unittest.TestCase):
    def assert_source_page(self,path,sources,active_commit,docs_url=None):
        text=path.read_text(encoding="utf8");document=HtmlDocument(text)
        self.assertEqual(path.read_bytes(),rendered_sources(sources,active_commit,docs_url))
        self.assertEqual([a.get("content") for a in document.elements("meta") if a.get("name")=="weftale-pages-ui"],["2"])
        self.assertEqual(len(document.styles),1)
        policies=[a["content"] for a in document.elements("meta") if a.get("http-equiv","").lower()=="content-security-policy"]
        self.assertEqual(len(policies),1)
        rules={parts[0]:parts[1:] for directive in policies[0].split(";") if (parts:=directive.split())}
        digest=base64.b64encode(hashlib.sha256(document.styles[0].encode()).digest()).decode()
        self.assertEqual(rules.get("style-src"),["'sha256-"+digest+"'"])
        self.assertEqual(rules.get("default-src"),["'none'"])
        self.assertNotIn("'unsafe-inline'",policies[0]);self.assertNotIn("@font-face",document.styles[0]);self.assertNotIn("@import",document.styles[0])
        self.assertEqual(len(document.scripts),1)
        script_hash=base64.b64encode(hashlib.sha256(document.scripts[0].encode()).digest()).decode()
        self.assertEqual(rules.get("script-src"),["'sha256-"+script_hash+"'"])
        self.assertFalse(any("src" in attrs for attrs in document.elements("script")))
        self.assertFalse(any("style" in attrs or any(name.startswith("on") for name in attrs) for _,attrs in document.tags))
        links=document.elements("a");hrefs=[urljoin(ORIGINS["shell"]+"/corresponding-source/",a.get("href","")) for a in links]
        self.assertEqual({a.get("href") for a in links if "data-pages-docs" in a},set() if docs_url is None else {docs_url})
        for source in sources:
            commit=source["commit"]
            self.assertEqual(hrefs.count(ORIGINS["shell"]+"/corresponding-source/"+commit+".zip"),1)
            for notice in m.NOTICES:self.assertEqual(hrefs.count(ORIGINS["shell"]+"/corresponding-source/"+commit+"/"+notice),1)
            self.assertIn(source["sha256"],text)

    def test_shared_source_index_preserves_modern_home_and_license_bytes(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);docs_url="https://docs.example.test/weftale/?topic=license&from=entry"
            docs,packet,lock=fixture(root,docs_url=docs_url)
            ready=root/"source-ready";trust=root/"trust-ready"
            m.prepare(lock,docs,ready,packet=packet,fetch=lambda *a,**k:None,trust_output=trust)
            self.assert_source_page(ready/"corresponding-source/index.html",lock["sources"],COMMIT)
            def fetch(url,**kwargs):
                if url==ORIGINS["shell"]+"/experience-release.json":return (ready/"experience-release.json").read_bytes()
                if url.startswith(ORIGINS["trust"]+"/"):return (trust/url[len(ORIGINS["trust"])+1:]).read_bytes()
                raise AssertionError(url)
            active=root/"active";m.prepare({**lock,"mode":"experience"},docs,active,packet=packet,fetch=fetch)
            with zipfile.ZipFile(packet) as z:self.assertEqual((active/"index.html").read_bytes(),z.read("main/index.html"))
            home=HtmlDocument((active/"index.html").read_text())
            self.assertEqual([a.get("href") for a in home.elements("a") if "data-pages-source" in a],["/corresponding-source/"])
            self.assert_source_page(active/"corresponding-source/index.html",lock["sources"],COMMIT,docs_url)
            source_html=(active/"corresponding-source/index.html").read_text()
            self.assertIn("topic=license&amp;from=entry",source_html);self.assertNotIn("&amp;amp;",source_html)
            source=active/"corresponding-source"/(COMMIT+".zip")
            self.assertEqual(sha(source),lock["sources"][0]["sha256"])
            self.assertEqual(source.stat().st_size,lock["sources"][0]["bytes"])
            with zipfile.ZipFile(source) as z:
                for notice in m.NOTICES:self.assertEqual((active/"corresponding-source"/COMMIT/notice).read_bytes(),z.read(notice))

    def test_legacy_published_home_matches_approved_bytes(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);site=root/"site";put(site,"index.html",LEGACY_HOME)
            source=root/"sources"/(COMMIT+".zip");source.parent.mkdir()
            with zipfile.ZipFile(source,"w") as z:
                for notice in m.NOTICES:z.writestr(notice,b"legacy license\r\n")
            lock={"commit":COMMIT,"sources":[{"commit":COMMIT,"bytes":source.stat().st_size,"sha256":sha(source)}]}
            self.assertEqual(sha(site/"index.html"),"b88983c171a7e2ea67656701913dd1cbee93297408992e8d16fef6ea9868f011")
            m.add_sources(site,root,lock)
            self.assertEqual((site/"index.html").stat().st_size,513)
            self.assertEqual(sha(site/"index.html"),"8c97f7bc657d16c08acb5d6ff20da3074711709031b4433f34d26df45428b2b0")
            self.assert_source_page(site/"corresponding-source/index.html",lock["sources"],COMMIT)
            for notice in m.NOTICES:self.assertEqual((site/"corresponding-source"/COMMIT/notice).read_bytes(),b"legacy license\r\n")

    def test_legacy_pending_keeps_old_entry_until_activation(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);s=upgrade_fixture(root,legacy=True)
            old=(s.main/"index.html").read_bytes();self.assertNotIn(b"weftale-pages-ui",old)
            prepared=root/"prepared";trust=root/"next-trust"
            m.prepare(s.pending,s.docs,prepared,packet=s.packet,pending_packet=s.next_packet,fetch=s.fetch,trust_output=trust)
            self.assertEqual((prepared/"index.html").read_bytes(),old)
            self.assert_source_page(prepared/"corresponding-source/index.html",s.next_lock["sources"],s.active["commit"])
            s.live.update(main=prepared,trust=trust)
            active=root/"active";m.prepare(s.next_lock,s.docs,active,packet=s.next_packet,fetch=s.fetch)
            with zipfile.ZipFile(s.next_packet) as z:self.assertEqual((active/"index.html").read_bytes(),z.read("main/index.html"))
            self.assertIn(b'weftale-pages-ui',(active/"index.html").read_bytes())
            self.assert_source_page(active/"corresponding-source/index.html",s.next_lock["sources"],s.next_lock["commit"])
            for name,data in file_bytes(s.main/"offline-app").items():self.assertEqual((active/"offline-app"/name).read_bytes(),data)

    def test_marked_navigation_rejects_ambiguous_or_unsafe_metadata(self):
        marker='<meta name="weftale-pages-ui" content="2">'
        source='<a data-pages-source href="/corresponding-source/">源码</a>'
        cases=(
            (marker+marker+source,"样式标记"),
            (marker.replace('content="2"','content="3"')+source,"样式标记"),
            (marker+source+source,"源码导航"),
            (marker+source.replace('/corresponding-source/','https://other.example.test/'),"源码导航"),
            (marker+source+'<a data-pages-docs href="http://docs.example.test/">文档</a>',"无凭据 HTTPS"),
            (marker+source+'<a data-pages-docs href="https://user:secret@docs.example.test/">文档</a>',"无凭据 HTTPS"),
            (marker+source+'<a data-pages-docs href="https://docs.example.test/">文档</a><a data-pages-docs href="https://other.example.test/">文档</a>',"文档导航不一致"))
        for text,reason in cases:
            with self.subTest(reason=reason),self.assertRaisesRegex(ValueError,reason):m.source_navigation(text)
        repeated=marker+source+'<a data-pages-docs href="https://docs.example.test/?a=1&amp;b=2">文档</a>'*2
        self.assertEqual(m.source_navigation(repeated),(True,"https://docs.example.test/?a=1&b=2"))

    def test_source_first_then_trust_then_experience(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);docs,packet,lock=fixture(root)
            f=root/"lock.json";f.write_text(json.dumps(lock));lock=m.read_lock(f)
            trust=root/"trust-ready";ready=root/"source-ready"
            m.prepare(lock,docs,ready,packet=packet,fetch=lambda *a,**k:None,trust_output=trust)
            self.assertFalse((ready/"offline-app").exists())
            self.assertTrue((ready/"corresponding-source"/(COMMIT+".zip")).is_file())
            self.assertTrue((ready/"central-docs-transfer/v1/manifest.json").is_file())
            self.assertFalse((trust/"corresponding-source").exists())
            self.assertTrue((trust/"release-receipt.json").is_file())
            prior=(ready/"experience-release.json").read_bytes()
            def fetch(url,**kwargs):
                if url==ORIGINS["shell"]+"/experience-release.json":return prior
                if url.startswith(ORIGINS["trust"]+"/"):return (trust/url[len(ORIGINS["trust"])+1:]).read_bytes()
                raise AssertionError(url)
            active={**lock,"mode":"experience"}
            with self.assertRaisesRegex(ValueError,"首次启用须先"):
                m.prepare(active,docs,root/"unapproved-first",packet=packet,fetch=lambda *a,**k:None)
            self.assertFalse((root/"unapproved-first").exists())
            out=root/"active"
            m.prepare(active,docs,out,packet=packet,fetch=fetch)
            self.assertTrue((out/"offline-app").is_dir())
            self.assertEqual(json.loads((out/"experience-release.json").read_bytes())["mode"],"experience")
            self.assertEqual((out/"central-docs-transfer/v1/manifest.json").read_bytes(),(docs/"central-docs-transfer/v1/manifest.json").read_bytes())
            self.assertIn("对应源代码",(out/"index.html").read_text())
            # 模拟正常文档更新：同一批准软件，使用最新文档归档。
            manifest=docs/"central-docs-transfer/v1/manifest.json";x=json.loads(manifest.read_text());x["snapshot"]["sequence"]=82;manifest.write_text(json.dumps(x))
            prior=(out/"experience-release.json").read_bytes()
            refreshed=root/"refreshed";m.prepare(active,docs,refreshed,packet=packet,fetch=fetch)
            self.assertEqual((refreshed/"experience-release.json").read_bytes(),prior)
            self.assertEqual(json.loads((refreshed/"central-docs-transfer/v1/manifest.json").read_text())["snapshot"]["sequence"],82)
            self.assertEqual((refreshed/"index.html").read_bytes(),(out/"index.html").read_bytes())
            # 未通过信任源回执时拒绝生成可发布主站。
            def bad(url,**kwargs):return prior if url.startswith(ORIGINS["shell"]) else b"wrong"
            with self.assertRaisesRegex(ValueError,"独立信任源未发布"):
                m.prepare(active,docs,root/"bad",packet=packet,fetch=bad)
            self.assertFalse((root/"bad").exists())
            with self.assertRaisesRegex(ValueError,"禁止"):
                m.prepare({"schema":1,"mode":"docs-only",**ORIGINS},docs,root/"downgrade",fetch=fetch)
            self.assertFalse((root/"downgrade").exists())

    def test_upgrade_prepares_sources_without_switching_active_app(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);s=upgrade_fixture(root)
            prepared=root/"prepared";next_trust=root/"next-trust"
            m.prepare(s.pending,s.docs,prepared,packet=s.packet,pending_packet=s.next_packet,fetch=s.fetch,trust_output=next_trust)
            original=json.loads((s.main/"experience-release.json").read_bytes())
            receipt=json.loads((prepared/"experience-release.json").read_bytes())
            for key in ("mode","commit","packageSha256","retained","trustReceiptSha256"):
                self.assertEqual(receipt[key],original[key])
            for name in ("index.html","launcher-worker.js"):
                self.assertEqual((prepared/name).read_bytes(),(s.main/name).read_bytes())
            self.assertEqual(file_bytes(prepared/"offline-app"),file_bytes(s.main/"offline-app"))
            self.assertEqual(receipt["sources"],s.next_lock["sources"])
            self.assert_source_page(prepared/"corresponding-source/index.html",s.next_lock["sources"],s.active["commit"])
            for entry in s.next_lock["sources"]:
                c=entry["commit"];source=prepared/"corresponding-source"/(c+".zip")
                self.assertEqual(sha(source),entry["sha256"])
                self.assertEqual(source.stat().st_size,entry["bytes"])
                with zipfile.ZipFile(source) as z:
                    for name in m.NOTICES:self.assertEqual((prepared/"corresponding-source"/c/name).read_bytes(),z.read(name))
            for name,data in file_bytes(s.trust/"offline-trust").items():
                self.assertEqual((next_trust/"offline-trust"/name).read_bytes(),data)
            self.assertEqual(receipt["pending"],{"commit":s.next_lock["commit"],"packageSha256":s.next_lock["asset"]["sha256"],"trustReceiptSha256":sha(next_trust/"release-receipt.json")})
            # 新源码已公开后，信任域可先更新；正常文档刷新继续保留旧应用入口。
            s.live.update(main=prepared,trust=next_trust)
            manifest=s.docs/"central-docs-transfer/v1/manifest.json";value=json.loads(manifest.read_text());value["snapshot"]["sequence"]=82;manifest.write_text(json.dumps(value))
            refreshed=root/"refreshed"
            m.prepare(s.pending,s.docs,refreshed,packet=s.packet,pending_packet=s.next_packet,fetch=s.fetch)
            self.assertEqual((refreshed/"index.html").read_bytes(),(s.main/"index.html").read_bytes())
            self.assertEqual(file_bytes(refreshed/"offline-app"),file_bytes(s.main/"offline-app"))
            self.assertEqual(file_bytes(refreshed/"corresponding-source"),file_bytes(prepared/"corresponding-source"))
            refreshed_receipt=json.loads((refreshed/"experience-release.json").read_bytes())
            self.assertEqual(refreshed_receipt["commit"],s.active["commit"])
            self.assertEqual(refreshed_receipt["trustReceiptSha256"],sha(next_trust/"release-receipt.json"))
            self.assertEqual(json.loads((refreshed/"central-docs-transfer/v1/manifest.json").read_bytes())["snapshot"]["sequence"],82)
            # 最后切换主站，新旧作用域并存；移除准备状态后可正常重复发布。
            s.live["main"]=refreshed;activated=root/"activated"
            m.prepare(s.next_lock,s.docs,activated,packet=s.next_packet,fetch=s.fetch)
            final=json.loads((activated/"experience-release.json").read_bytes())
            self.assertEqual(final["commit"],s.next_lock["commit"]);self.assertNotIn("pending",final)
            self.assertEqual(len(final["retained"]["main"]),4);self.assertEqual(len(final["retained"]["trust"]),2)
            self.assertNotEqual((activated/"index.html").read_bytes(),(s.main/"index.html").read_bytes())
            for name,data in file_bytes(s.main/"offline-app").items():self.assertEqual((activated/"offline-app"/name).read_bytes(),data)
            prepared_sources=file_bytes(prepared/"corresponding-source");active_sources=file_bytes(activated/"corresponding-source")
            self.assertNotEqual(prepared_sources.pop("index.html"),active_sources.pop("index.html"))
            self.assertEqual(active_sources,prepared_sources)
            self.assert_source_page(activated/"corresponding-source/index.html",s.next_lock["sources"],s.next_lock["commit"])
            s.live["main"]=activated;repeated=root/"repeated"
            m.prepare(s.next_lock,s.docs,repeated,packet=s.next_packet,fetch=s.fetch)
            self.assertEqual(file_bytes(repeated),file_bytes(activated))

    def test_upgrade_rejects_skipped_source_stage_and_stale_receipts(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);s=upgrade_fixture(root)
            prepared=root/"prepared";next_trust=root/"next-trust"
            m.prepare(s.pending,s.docs,prepared,packet=s.packet,pending_packet=s.next_packet,fetch=s.fetch,trust_output=next_trust)
            # 只把新信任源视为上线，主站仍没有新源码时不能启用或补做准备。
            s.live["trust"]=next_trust
            for name,lock,packet,pending_packet,reason in (
                ("skip-source",s.next_lock,s.next_packet,None,"升级须先公开"),
                ("late-source",s.pending,s.packet,s.next_packet,"信任源上线前须先公开")):
                with self.subTest(name=name),self.assertRaisesRegex(ValueError,reason):
                    m.prepare(lock,s.docs,root/name,packet=packet,pending_packet=pending_packet,fetch=s.fetch)
                self.assertFalse((root/name).exists())
            # 源码准备已上线，但信任域仍旧时也不能切换。
            s.live.update(main=prepared,trust=s.trust)
            with self.assertRaisesRegex(ValueError,"独立信任源未发布"):
                m.prepare(s.next_lock,s.docs,root/"skip-trust",packet=s.next_packet,fetch=s.fetch)
            self.assertFalse((root/"skip-trust").exists())
            s.live["trust"]=next_trust
            path=prepared/"experience-release.json";good=path.read_bytes()
            for key,value in (("commit","d"*40),("packageSha256","e"*64),("trustReceiptSha256","f"*64)):
                stale=json.loads(good);stale["pending"][key]=value;path.write_bytes(m.json_bytes(stale))
                with self.subTest(stale=key),self.assertRaisesRegex(ValueError,"公开待发布回执不符"):
                    m.prepare(s.next_lock,s.docs,root/("stale-"+key),packet=s.next_packet,fetch=s.fetch)
                self.assertFalse((root/("stale-"+key)).exists())
            path.write_bytes(good)
            with self.assertRaisesRegex(ValueError,"删除或更改已发布对应源码"):
                m.prepare(s.active,s.docs,root/"drop-pending",packet=s.packet,fetch=s.fetch)
            self.assertFalse((root/"drop-pending").exists())
            trust_path=next_trust/"release-receipt.json";trust_path.write_bytes(b"unrelated receipt")
            with self.assertRaisesRegex(ValueError,"独立信任源未发布"):
                m.prepare(s.pending,s.docs,root/"unrelated-trust",packet=s.packet,pending_packet=s.next_packet,fetch=s.fetch)
            self.assertFalse((root/"unrelated-trust").exists())

    def test_pending_packet_must_preserve_old_scopes_and_source_bytes(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);s=upgrade_fixture(root)
            old=json.loads((s.main/"experience-release.json").read_bytes())
            old_main="main/offline-app/"+old["retained"]["main"][0]+"/"
            old_trust="trust/offline-trust/"+old["retained"]["trust"][0]+"/"
            old_source="sources/"+s.active["commit"]+".zip"
            variants=(
                ("missing-main",lambda name,data:None if name.startswith(old_main) else data,ValueError,"未完整保留当前版本"),
                ("missing-trust",lambda name,data:None if name.startswith(old_trust) else data,subprocess.CalledProcessError,None),
                ("changed-trust",lambda name,data:data+b"changed" if name==old_trust+"worker.js" else data,subprocess.CalledProcessError,None),
                ("changed-source",lambda name,data:data+b"changed" if name==old_source else data,ValueError,"对应源码摘要"))
            real_run=subprocess.run
            def quiet_run(*args,**kwargs):
                kwargs.setdefault("stderr",subprocess.PIPE)
                return real_run(*args,**kwargs)
            for name,change,error,reason in variants:
                packet=root/(name+".zip");lock=json.loads(json.dumps(s.pending))
                lock["pending"]["asset"]=alter_packet(s.next_packet,packet,change)
                with self.subTest(name=name),patch.object(m.subprocess,"run",side_effect=quiet_run):
                    expectation=self.assertRaisesRegex(error,reason) if reason else self.assertRaises(error)
                    with expectation:m.prepare(lock,s.docs,root/name,packet=s.packet,pending_packet=packet,fetch=s.fetch)
                    self.assertFalse((root/name).exists())
            # 修改审批清单也不能把旧源码替换合法化。
            lock=json.loads(json.dumps(s.pending));lock["pending"]["sources"][0]["sha256"]="d"*64
            path=root/"changed-source-lock.json";path.write_text(json.dumps(lock))
            with self.assertRaisesRegex(ValueError,"删除或更改已发布对应源码"):m.read_lock(path)

    def test_docs_only_and_corrupt_packet(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);docs,packet,lock=fixture(root)
            target=root/"docs-only";m.prepare({"schema":1,"mode":"docs-only",**ORIGINS},docs,target,fetch=lambda *a,**k:None)
            self.assertEqual((target/"index.html").read_bytes(),(docs/"index.html").read_bytes())
            with packet.open("ab") as f:f.write(b"corrupt")
            with self.assertRaisesRegex(ValueError,"工件摘要"):
                m.prepare(lock,docs,root/"bad",packet=packet,fetch=lambda *a,**k:None)
            self.assertFalse((root/"bad").exists())

    def test_one_way_trust_origin_migration(self):
        old_origins={"shell":"https://weftale.cbnv.me","trust":"https://trust-weftale.cbnv.me"}
        new_origins={"shell":"https://weftale.cbnv.me","trust":"https://trust.weftale.cbnv.me"}
        with tempfile.TemporaryDirectory() as td:
            root=Path(td)
            docs,old_packet,old_source=fixture(root/"old",origins=old_origins)
            old_trust=root/"old-trust";old_ready=root/"old-ready"
            m.prepare(old_source,docs,old_ready,packet=old_packet,fetch=lambda *a,**k:None,trust_output=old_trust)
            active={**old_source,"mode":"experience"}
            _,next_packet,next_source=fixture(root/"next",commit="c"*40,label="迁移夹具",previous=(old_packet,active),origins=new_origins)
            pending={**active,"pending":{"commit":next_source["commit"],"asset":next_source["asset"],"sources":next_source["sources"],"trust":new_origins["trust"]}}
            self.assertEqual(m.validate_lock(pending)["pending"]["trust"],new_origins["trust"])
            self.assertEqual(m.pending_lock(pending)["trust"],new_origins["trust"])
            for bad in [old_origins["trust"],"https://evil.example.test",123]:
                broken=json.loads(json.dumps(pending));broken["pending"]["trust"]=bad
                with self.assertRaises((ValueError,KeyError,TypeError)):m.validate_lock(broken)
            reverse={**next_source,"mode":"experience","pending":{"commit":old_source["commit"],"asset":old_source["asset"],"sources":old_source["sources"],"trust":old_origins["trust"]}}
            with self.assertRaisesRegex(ValueError,"迁移未获允许"):m.validate_lock(reverse)
            live={"main":root/"old-main","trust":old_trust}
            def fetch_new(url,**kwargs):
                if url==old_origins["shell"]+"/experience-release.json":return (live["main"]/"experience-release.json").read_bytes()
                if url.startswith(new_origins["trust"]+"/"):return (live["trust"]/url[len(new_origins["trust"])+1:]).read_bytes()
                raise AssertionError(url)
            def fetch_old(url,**kwargs):
                if url==old_origins["shell"]+"/experience-release.json":return (old_ready/"experience-release.json").read_bytes()
                if url.startswith(old_origins["trust"]+"/"):return (old_trust/url[len(old_origins["trust"])+1:]).read_bytes()
                raise AssertionError(url)
            m.prepare(active,docs,live["main"],packet=old_packet,fetch=fetch_old)
            m.prepare(pending,docs,root/"pending-main",packet=old_packet,pending_packet=next_packet,fetch=fetch_new,trust_output=root/"next-trust")
            receipt=json.loads((root/"pending-main/experience-release.json").read_bytes())
            self.assertEqual(receipt["pending"]["commit"],next_source["commit"])
            live["main"]=root/"pending-main"
            live["trust"]=root/"next-trust"
            final_lock={**next_source,"mode":"experience"}
            m.prepare(final_lock,docs,root/"final-main",packet=next_packet,fetch=fetch_new)

if __name__=="__main__":unittest.main()
