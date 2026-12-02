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
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
SPEC=importlib.util.spec_from_file_location("publication",ROOT/"build/pages-publish.py")
m=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(m)
COMMIT="a"*40
ORIGINS={"shell":"https://app.example.test","trust":"https://trust.example.test"}
def put(root,name,text):
    p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(text,encoding="utf8")
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def fixture(base):
    raw=base/"runtime";editor=base/"editor";id="b"*64
    for folder,role in [(raw,"runtime"),(editor,"editor")]:
        put(folder,"pages-build.json",json.dumps({"target":role,"origins":ORIGINS}))
        put(folder,"rpm.json",json.dumps({"buildChannel":"release","buildId":"2026.12.02-"+COMMIT[:8],"manifestHash":"fixture"}))
        put(folder,"web-shell.csp","default-src 'self'; script-src 'self'; frame-src "+ORIGINS["trust"])
        put(folder,"web-trust.csp","default-src 'self'; frame-ancestors "+ORIGINS["shell"])
        put(folder,"codec-sandbox.csp","default-src 'none'")
    put(raw,"index.html","<html><head></head><body>Fixture</body></html>")
    put(raw,"offline-app/"+id+"/rpm.json","{}")
    put(raw,"offline-trust/"+id+"/trust.html","<html><head></head></html>")
    put(editor,"editor.html","<html><head></head><body>Editor fixture</body></html>")
    put(editor,"assets/editor.js","export const value = 1;")
    put(editor,".vite/manifest.json",json.dumps({"editor.html":{"file":"assets/editor.js"}}))
    current=base/"current"
    subprocess.run(["node","--input-type=module","-e","import {stagePages} from './build/pages-stage.mjs'; stagePages(JSON.parse(process.argv[1]))",json.dumps({"runtime":str(raw),"editor":str(editor),"output":str(current)})],cwd=ROOT,check=True)
    docs=base/"docs"
    put(docs,"index.html","<html><body>Documentation fixture</body></html>");put(docs,".nojekyll","")
    payload=b"approved documentation fixture"
    digest=hashlib.sha256(payload).hexdigest();name=f"weftale-{COMMIT}-{digest}.zip"
    p=docs/"central-docs-transfer/v1"/name;p.parent.mkdir(parents=True);p.write_bytes(payload)
    put(docs,"central-docs-transfer/v1/manifest.json",json.dumps({"schema":1,"snapshot":{"slug":"weftale","storage":"pages","commit":COMMIT,"sequence":81,"sha256":digest,"bytes":len(payload),"asset":name}}))
    source=base/"fixture-source.zip"
    with zipfile.ZipFile(source,"w") as z:
        for n in m.NOTICES:z.writestr(n,"fixture notice")
        z.writestr("src/fixture.txt","Original inert fixture only")
    packet=base/"packet.zip"
    with zipfile.ZipFile(packet,"w",compression=zipfile.ZIP_DEFLATED) as z:
        for path in sorted(current.rglob("*")):
            if path.is_file():z.write(path,path.relative_to(current).as_posix())
        z.write(source,"sources/"+COMMIT+".zip")
    lock={"schema":1,"mode":"source-ready",**ORIGINS,"commit":COMMIT,
          "asset":{"id":1,"sha256":sha(packet),"bytes":packet.stat().st_size},
          "sources":[{"commit":COMMIT,"sha256":sha(source),"bytes":source.stat().st_size}]}
    return docs,packet,lock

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
