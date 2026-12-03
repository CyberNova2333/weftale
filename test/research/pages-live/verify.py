#!/usr/bin/env python3
"""只读公网在线验收：版本、运行时原创示例、编辑器和已有响应头检查。"""
import argparse
import json
import os
import re
import time
import urllib.request
import urllib.parse
from collections import Counter
from pathlib import Path

PREPARE_SECONDS=1900
LOCK={}
EXPECTED_SCOPES={}
SHELL=TRUST=""

def load_expectations(lock_path,versions_path):
    """只接受已验证发布计划/固定工件导出的期望，不从公网回执推导期望。"""
    def read(path):
        assert path.is_file() and not path.is_symlink() and path.stat().st_size<=256*1024,"期望文件须为有界普通文件"
        value=json.loads(path.read_text(encoding="utf8"))
        assert isinstance(value,dict),"期望文件须为对象"
        return value
    def positive(value,limit):
        return type(value) is int and 0<value<=limit
    def hex_value(value,length):
        return isinstance(value,str) and re.fullmatch("[a-f0-9]{"+str(length)+"}",value) is not None
    lock=read(lock_path);versions=read(versions_path)
    assert set(lock)=={"schema","mode","shell","trust","commit","asset","sources"},"须传入无 pending 的完整当前批准清单"
    assert type(lock["schema"]) is int and lock["schema"]==1 and lock["mode"]=="experience","须使用已经完成切换的当前批准清单"
    assert hex_value(lock["commit"],40),"当前批准提交格式不符"
    for key in ("shell","trust"):
        assert isinstance(lock[key],str),"双源配置不符"
        origin=urllib.parse.urlsplit(lock[key])
        assert origin.scheme=="https" and origin.hostname and origin.netloc==origin.hostname and not any((origin.username,origin.password,origin.path,origin.query,origin.fragment)),"双源须为无凭据的独立 HTTPS 纯源"
    assert lock["shell"]!=lock["trust"],"双源不得相同"
    asset=lock["asset"]
    assert isinstance(asset,dict) and set(asset)=={"id","sha256","bytes"},"期望工件字段不符"
    assert type(asset["id"]) is int and asset["id"]>0 and positive(asset["bytes"],1800*1024*1024) and hex_value(asset["sha256"],64),"期望工件身份不符"
    sources=lock["sources"]
    assert isinstance(sources,list) and 1<=len(sources)<=30,"完整对应源码清单不合格"
    commits=set()
    for source in sources:
        assert isinstance(source,dict) and set(source)=={"commit","sha256","bytes"},"对应源码条目字段不符"
        assert hex_value(source["commit"],40) and source["commit"] not in commits and hex_value(source["sha256"],64) and positive(source["bytes"],100*1024*1024),"对应源码条目不合格或重复"
        commits.add(source["commit"])
    assert lock["commit"] in commits,"完整源码清单缺少当前批准提交"
    assert set(versions)=={"buildId","origins","runtime","editor","trust"},"版本文件字段不符"
    assert versions["origins"]=={"shell":lock["shell"],"trust":lock["trust"]},"版本文件与批准双源不符"
    build=versions["buildId"]
    match=re.fullmatch(r"[0-9]{4}\.[0-9]{2}\.[0-9]{2}-([a-f0-9]{7,40})",build) if isinstance(build,str) else None
    assert match and lock["commit"].startswith(match[1]),"buildId 没有绑定当前批准提交或不是干净 release 构建"
    for role,entry,folder in (("runtime","index.html","offline-app"),("editor","editor.html","offline-app"),("trust","trust.html","offline-trust")):
        version=versions[role]
        assert isinstance(version,dict) and set(version)=={"version","scope","entry","files"},"角色版本字段不符："+role
        assert hex_value(version["version"],64) and positive(version["files"],20000),"角色版本身份不符："+role
        assert version["scope"]=="/"+folder+"/"+version["version"]+"/" and version["entry"]==entry,"角色 scope 或 entry 与版本不符："+role
    return lock,versions

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        raise ValueError("公开回执不允许重定向")

def get_receipt():
    url=SHELL+"/experience-release.json?verify="+str(time.time_ns())
    request=urllib.request.Request(url,headers={"Cache-Control":"no-cache"})
    with urllib.request.build_opener(NoRedirect()).open(request,timeout=20) as response:
        assert response.status==200 and response.url==url,"公开回执响应不符"
        body=response.read(512*1024+1)
        assert len(body)<=512*1024,"公开回执超出预算"
        receipt=json.loads(body)
    assert receipt.get("mode")=="experience" and "pending" not in receipt,"正式体验尚未完成切换"
    assert receipt.get("commit")==LOCK["commit"] and receipt.get("packageSha256")==LOCK["asset"]["sha256"],"公网软件与当前批准版本不符"
    assert receipt.get("sources")==LOCK["sources"],"公网对应源码清单不符"
    assert all(EXPECTED_SCOPES[role] in receipt["retained"]["main"] for role in ("runtime","editor")),"当前应用版本未登记"
    assert EXPECTED_SCOPES["trust"] in receipt["retained"]["trust"],"当前信任版本未登记"
    return receipt

def run(engine,records,save):
    # 容器内按挂载目录的实际属主运行 Firefox；不重设用户目录或关闭浏览器安全策略。
    if engine=="firefox" and os.environ.get("GITHUB_ACTIONS")=="true":
        owner=Path.home().stat()
        info={"case":"browser-process-identity","status":"RUNNING","uid_before":os.geteuid(),"home_owner_uid":owner.st_uid,"home_owner_gid":owner.st_gid}
        records.append(info);save()
        if os.geteuid()==0 and owner.st_uid!=0:
            os.setgroups([]);os.setgid(owner.st_gid);os.setuid(owner.st_uid)
        assert os.geteuid()==owner.st_uid,"浏览器进程必须与既有用户目录属主一致"
        info.update(status="PASS",uid_after=os.geteuid());save()
        print(json.dumps(info,ensure_ascii=False),flush=True)
    get_receipt()
    print(json.dumps({"phase":"版本核验","engine":engine,"commit":LOCK["commit"]},ensure_ascii=False),flush=True)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        browser=getattr(p,engine).launch(headless=True)
        context=browser.new_context()
        context.set_default_timeout(10000)
        try:
            for role,label,entry in [("runtime","进入运行时","index.html"),("editor","打开编辑器","editor.html")]:
                page=context.new_page();responses=[];failures=Counter();errors=[];start=time.monotonic()
                def observe(response):
                    if response.url.startswith((SHELL+"/",TRUST+"/")):
                        responses.append((response.url,response.status,response.headers.get("content-security-policy",""),response.headers.get("x-content-type-options","")))
                page.on("response",observe)
                page.on("requestfailed",lambda request:failures.update([str(request.failure or "unknown")[:100]]))
                page.on("pageerror",lambda error:errors.append(str(error)[:120]))
                row={"case":role,"status":"RUNNING","checks":[]};records.append(row);save()
                try:
                    response=page.goto(SHELL+"/",wait_until="domcontentloaded",timeout=30000)
                    assert response and response.status==200,"主站入口不可读"
                    # 首页主视觉与入口卡片使用相同文案；从主视觉的唯一可见入口实际点击。
                    link=page.locator(".entry-hero").get_by_role("link",name=label,exact=True)
                    assert link.count()==1 and link.is_visible(),"首页主入口缺失或不唯一"
                    path=link.get_attribute("href")
                    expected_path="/offline-app/"+EXPECTED_SCOPES[role]+"/bootstrap.html"
                    assert path==expected_path,"入口没有指向本次批准的新版本"
                    row["checks"].append("exact-current-entry")
                    target=SHELL+path.removesuffix("bootstrap.html")+entry
                    link.click(timeout=15000)
                    end=time.monotonic()+PREPARE_SECONDS;last_log=0
                    while time.monotonic()<end:
                        if page.url==target:break
                        try:
                            state=page.locator("html").get_attribute("data-pages-state",timeout=3000)
                        except Exception:
                            if page.url==target:break
                            raise
                        if state=="unavailable":raise RuntimeError("引导页报告不可用")
                        if time.monotonic()-last_log>=25:
                            bars=page.locator("progress").evaluate_all("nodes => nodes.map(n => ({value:n.value,total:n.max}))")
                            row["seconds"]=round(time.monotonic()-start,2);row["progress"]=bars;save()
                            print(json.dumps({"phase":"准备中","case":role,"seconds":row["seconds"],"state":state,"progress":bars,"payload_responses":sum("/payload/" in item[0] for item in responses)},ensure_ascii=False),flush=True)
                            last_log=time.monotonic()
                        page.wait_for_timeout(350)
                    assert page.url==target,"已超过完整准备期及诊断余量"
                    print(json.dumps({"phase":"准备完成","case":role},ensure_ascii=False),flush=True)
                    page.locator('html[data-adv-boot="ready"], html[data-adv-boot^="refused"]').wait_for(state="attached",timeout=30000)
                    assert page.locator("html").get_attribute("data-adv-boot")=="ready","应用未进入就绪状态"
                    row["checks"].append("application-boot-ready")
                    frame_urls=[frame.url for frame in page.frames if frame.url.startswith(TRUST+"/offline-trust/") and frame.url.endswith("/trust.html")]
                    expected_trust=TRUST+"/offline-trust/"+EXPECTED_SCOPES["trust"]+"/trust.html"
                    assert frame_urls==[expected_trust],"信任页没有使用本次批准的新版本"
                    row["checks"].append("exact-trust-frame")
                    assert any(url==target and status==200 and csp and nosniff=="nosniff" for url,status,csp,nosniff in responses),"应用响应缺少既有策略头"
                    assert any(url==expected_trust and status==200 and "frame-ancestors" in csp and nosniff=="nosniff" for url,status,csp,nosniff in responses),"信任页响应缺少既有策略头"
                    row["checks"].append("protected-response-headers")
                    if role=="runtime":
                        page.locator(".home-chapter").filter(has_text="一封晚到的信 · 路口").get_by_role("button").click(timeout=15000)
                        page.wait_for_selector(".adv-dialog-text",timeout=10000)
                        row["checks"].append("original-example-dialog")
                    assert not errors,"存在页面未处理异常"
                    row["checks"].append("no-page-errors")
                    row["status"]="PASS"
                except Exception as error:
                    row.update(status="FAIL",reason=type(error).__name__,detail=str(error)[:200])
                finally:
                    row.update(seconds=round(time.monotonic()-start,2),responses=len(responses),payload_responses=sum("/payload/" in item[0] for item in responses),http_errors=dict(Counter(status for _,status,_,_ in responses if status>=400)),request_failures=dict(failures),page_errors=len(errors))
                    save();print(json.dumps(row,ensure_ascii=False),flush=True);page.close()
        finally:
            context.close();browser.close()
    get_receipt()

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine",choices=["chromium","firefox","webkit"],required=True)
    parser.add_argument("--lock",type=Path,required=True,help="已验证发布计划/固定工件导出的当前期望锁")
    parser.add_argument("--versions",type=Path,required=True,help="同一批准工件的精确 versions.json")
    parser.add_argument("--report",type=Path,required=True);args=parser.parse_args()
    records=[];report={"engine":args.engine,"prepare_seconds":PREPARE_SECONDS,"scope":"仅在线；编辑器复用本次浏览器上下文，不代表离线或完整进程重启验收", "records":records}
    def save():
        args.report.parent.mkdir(parents=True,exist_ok=True)
        temp=args.report.with_suffix(".tmp");temp.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n");temp.replace(args.report)
    try:
        LOCK,versions=load_expectations(args.lock,args.versions)
        SHELL=LOCK["shell"];TRUST=LOCK["trust"]
        EXPECTED_SCOPES={role:versions[role]["version"] for role in ("runtime","editor","trust")}
        report.update(expected_commit=LOCK["commit"],expected_scopes=EXPECTED_SCOPES,expected_lock=LOCK,expected_versions=versions)
        save();run(args.engine,records,save)
    except Exception as error:
        records.append({"case":"verification-environment","status":"FAIL","reason":type(error).__name__,"detail":str(error)[:8192]})
    finally:
        report["success"]=bool(records) and all(row["status"]=="PASS" for row in records);save()
    raise SystemExit(0 if report["success"] else 1)
