#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""发布编排回归：使用原创最小夹具，不含真实私有源码或网络部署。"""
import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
SPEC=importlib.util.spec_from_file_location("publication",ROOT/"build/pages-publish.py")
m=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(m)
COMMIT="a"*40
ORIGINS={"shell":"https://app.example.test","trust":"https://trust.example.test"}
def put(root,name,text):
    p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text,encoding="utf8")
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def fixture(base,*,commit=COMMIT,label="初始夹具",previous=None):
    raw=base/"runtime";editor=base/"editor";id="b"*64
    for folder,role in [(raw,"runtime"),(editor,"editor")]:
        put(folder,"pages-build.json",json.dumps({"target":role,"origins":ORIGINS}))
        put(folder,"rpm.json",json.dumps({"buildChannel":"release","buildId":"2026.12.02-"+commit[:8],"manifestHash":"fixture"}))
        put(folder,"web-shell.csp","default-src 'self'; script-src 'self'; frame-src "+ORIGINS["trust"])
        put(folder,"web-trust.csp","default-src 'self'; frame-ancestors "+ORIGINS["shell"])
        put(folder,"codec-sandbox.csp","default-src 'none'")
    put(raw,"index.html",f"<html><head></head><body>{label}</body></html>")
    put(raw,"offline-app/"+id+"/rpm.json","{}")
    put(raw,"offline-trust/"+id+"/trust.html",f"<html><head></head><body>{label}</body></html>")
    put(editor,"editor.html",f"<html><head></head><body>{label}</body></html>")
    put(editor,"assets/editor.js","export const value = "+json.dumps(label)+";")
    put(editor,".vite/manifest.json",json.dumps({"editor.html":{"file":"assets/editor.js"}}))
    current=base/"current"
    subprocess.run(["node","--input-type=module","-e","import {stagePages} from './build/pages-stage.mjs'; stagePages(JSON.parse(process.argv[1]))",json.dumps({"runtime":str(raw),"editor":str(editor),"output":str(current)})],cwd=ROOT,check=True)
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
    lock={"schema":1,"mode":"source-ready",**ORIGINS,"commit":commit,
          "asset":{"id":1,"sha256":sha(packet),"bytes":packet.stat().st_size},"sources":sources}
    return docs,packet,lock

def file_bytes(root):
    return {p.relative_to(root).as_posix():p.read_bytes() for p in root.rglob("*") if p.is_file()}

def upgrade_fixture(root):
    docs,packet,source_lock=fixture(root/"old")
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
            self.assertEqual(file_bytes(activated/"corresponding-source"),file_bytes(prepared/"corresponding-source"))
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

if __name__=="__main__":unittest.main()
