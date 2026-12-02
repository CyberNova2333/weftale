#!/usr/bin/env python3
"""独立回环实验：不可变版本作用域，不含任何实际信任权限。"""
import argparse
import http.client
import json
import re
import socket
import threading
import time
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright, Error

VERSIONS = ('v1', 'v2')

def policy(shell):
    return "default-src 'none'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " + shell

def scope_path(v):
    assert v in VERSIONS
    return '/lab-releases/' + v + '/'

def worker_source(v, shell):
    path = scope_path(v)
    ui = ("document.documentElement.dataset.executed='yes';"
          "const shell="+json.dumps(shell)+";const version="+json.dumps(v)+";"
          "if(parent!==window){addEventListener('message',e=>{"
          "if(e.origin===shell&&e.source===parent&&e.data?.type==='init'&&e.data.version===version){"
          "document.documentElement.dataset.ready=version;parent.postMessage({type:'ready',version},shell)}});"
          "parent.postMessage({type:'hello',version},shell)}")
    document = ('<!doctype html><html data-lab-version="'+v+'"><head><meta charset="utf-8">'
                '<title>Inert fixture</title></head><body><p>Inert version '+v+'</p>'
                '<script src="ui.js"></script><script>document.documentElement.dataset.inline="ran"</script></body></html>')
    return f"""
const version={json.dumps(v)}, prefix={json.dumps(path)}, policy={json.dumps(policy(shell))};
const documentBody={json.dumps(document)}, ui={json.dumps(ui)};
if(new URL(self.registration.scope).pathname!==prefix)throw Error('Unexpected fixture scope');
self.addEventListener('install',()=>{{}});
self.addEventListener('activate',()=>{{}});
self.addEventListener('message',e=>{{
 if(e.data==='lab-version'&&e.ports[0])e.ports[0].postMessage(version);
}});
self.addEventListener('fetch',e=>{{
 const r=e.request,u=new URL(r.url);
 if(u.origin!==self.location.origin||!u.pathname.startsWith(prefix))return;
 const name=u.pathname.slice(prefix.length);
 if(!['view.html','ui.js','control-allow','control-deny'].includes(name))return;
 const headers={{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Lab-Version':version}};
 const reject=()=>new Response('Unavailable',{{status:404,headers:{{...headers,'Content-Type':'text/plain'}}}});
 if(r.method!=='GET'||u.search){{e.respondWith(reject());return;}}
 if(name==='ui.js'&&r.destination==='script'){{
  e.respondWith(new Response(ui,{{headers:{{...headers,'Content-Type':'text/javascript; charset=utf-8'}}}}));return;
 }}
 if(r.mode!=='navigate'||r.destination!=='iframe'){{e.respondWith(reject());return;}}
 if(name==='view.html'){{
  e.respondWith(new Response(documentBody,{{headers:{{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy}}}}));return;
 }}
 if(name==='control-allow'||name==='control-deny'){{
  const p=name==='control-allow'?policy:policy.replace(/frame-ancestors .+$/,"frame-ancestors 'none'");
  e.respondWith(new Response('<!doctype html><html data-lab-control="yes"><title>Inert control</title><p>Test only</p>',{{
   headers:{{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':p}}
  }}));return;
 }}
 e.respondWith(reject());
}});
"""

BOOT = r"""(async()=>{
 const root=document.documentElement;
 const v=root.dataset.version;
 const fail=reason=>{root.dataset.failed='yes';root.dataset.state=reason;document.body.textContent='Unavailable'};
 const scope=new URL('./',location.href).href, script=new URL('worker.js',scope).href;
 if(!['v1','v2'].includes(v)||!isSecureContext||!('serviceWorker' in navigator)){fail('unsupported');return}
 const sw=navigator.serviceWorker;
 let timer;
 try{
   const wait=async()=>{
     let reg=await sw.getRegistration(scope);
     if(!reg||reg.scope!==scope)reg=await sw.register(script,{scope,updateViaCache:'none'});
     if(reg.scope!==scope)throw Error('scope mismatch');
     const deadline=performance.now()+14000;
     while(performance.now()<deadline){
       const worker=reg.active;
       root.dataset.state=worker?.state||reg.installing?.state||reg.waiting?.state||'pending';
       if(worker?.state==='activated'&&worker.scriptURL===script){
         const actual=await new Promise(resolve=>{
           const c=new MessageChannel();
           const finish=value=>{clearTimeout(t);c.port1.close();resolve(value)};
           const t=setTimeout(()=>finish(null),750);
           c.port1.onmessage=e=>finish(e.data);
           try{worker.postMessage('lab-version',[c.port2])}catch{finish(null)}
         });
         if(actual===v)return true;
       }
       await new Promise(resolve=>setTimeout(resolve,100));
     }
     return false;
   };
   const ok=await Promise.race([wait(),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),16000)})]);
   if(!ok){fail('version-not-ready');return}
   root.dataset.state='navigating';
   location.replace(new URL('view.html',scope).href);
 }catch(e){fail('registration-failed');root.dataset.error=String(e).slice(0,200)}
 finally{clearTimeout(timer)}
})();"""

class Lab:
    def __init__(self):
        self.published={'v1'}
        self.offline=threading.Event()
        self.lock=threading.Lock()
        self.origins={}
        self.servers=[]
        self.stack=ExitStack()
        self.worker_requests=[]
    def __enter__(self):
        for role in ('shell','trust','sibling','outside'):
            server=ThreadingHTTPServer(('127.0.0.1',0),self.handler(role))
            self.origins[role]='http://'+('127.0.0.1' if role=='outside' else 'localhost')+':'+str(server.server_port)
            self.servers.append(server)
        for server in self.servers:
            threading.Thread(target=server.serve_forever,daemon=True).start()
            self.stack.callback(server.server_close)
            self.stack.callback(server.shutdown)
        return self
    def __exit__(self,*args):
        self.stack.close()
    def publish_v2(self):
        with self.lock:self.published.add('v2')
    def handler(self, role):
        lab=self
        class H(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def send(self,status,body,mime='text/html; charset=utf-8'):
                data=body.encode()
                self.send_response(status)
                self.send_header('Content-Type',mime)
                self.send_header('Cache-Control','no-store')
                self.send_header('Content-Length',str(len(data)))
                self.end_headers()
                if self.command!='HEAD':
                    try:self.wfile.write(data)
                    except (BrokenPipeError,ConnectionResetError):pass
            def do_GET(self):
                if lab.offline.is_set():
                    self.close_connection=True
                    try:self.connection.shutdown(socket.SHUT_RDWR)
                    except OSError:pass
                    return
                p=urlsplit(self.path)
                if role=='trust':
                    if p.path=='/bootstrap.js':
                        return self.send(200,BOOT,'text/javascript; charset=utf-8')
                    m=re.fullmatch(r'/lab-releases/(v[12])/(bootstrap\.html|worker\.js)',p.path)
                    if m and not p.query:
                        v,name=m.groups()
                        with lab.lock:available=v in lab.published
                        if available and name=='bootstrap.html':
                            return self.send(200,'<!doctype html><html data-version="'+v+'"><body><p>Inert bootstrap</p><script src="/bootstrap.js"></script></body></html>')
                        if available and name=='worker.js':
                            with lab.lock:lab.worker_requests.append(v)
                            return self.send(200,worker_source(v,lab.origins['shell']),'text/javascript; charset=utf-8')
                    return self.send(404,'<!doctype html><h1>Not found</h1>')
                q=parse_qs(p.query)
                v=q.get('version',['v1'])[0]
                if v not in VERSIONS:return self.send(404,'Unavailable')
                trust=lab.origins['trust']
                shell=lab.origins['shell']
                if p.path=='/nested.html':
                    src=shell+'/shell.html?version='+v
                    return self.send(200,'<!doctype html><iframe src="'+src+'"></iframe>')
                if p.path=='/parent.js':
                    body=f"""const root=document.documentElement, frame=document.querySelector('#trust-frame');
const trust={json.dumps(trust)}, v=root.dataset.version;
addEventListener('message',e=>{{
 if(e.origin!==trust||e.source!==frame.contentWindow||e.data?.version!==v)return;
 if(e.data.type==='hello')frame.contentWindow.postMessage({{type:'init',version:v}},trust);
 if(e.data.type==='ready')root.dataset.ready=v;
}});
frame.src=root.dataset.entry;"""
                    return self.send(200,body,'text/javascript; charset=utf-8')
                if p.path in ('/shell.html','/direct.html'):
                    entry=trust+scope_path(v)+('bootstrap.html' if p.path=='/shell.html' else 'view.html')
                    return self.send(200,'<!doctype html><html data-version="'+v+'" data-entry="'+entry+'"><body><iframe id="trust-frame" title="Inert trust"></iframe><script src="/parent.js"></script></body></html>')
                return self.send(404,'Not found')
            def do_HEAD(self):self.do_GET()
            def do_POST(self):self.send(404,'Unavailable')
        return H

def reachable(origin):
    u=urlsplit(origin)
    c=http.client.HTTPConnection('127.0.0.1',u.port,timeout=2)
    try:
        c.request('GET','/',headers={'Host':u.netloc})
        c.getresponse().read()
        return True
    except (OSError,http.client.HTTPException):return False
    finally:c.close()

class Suite:
    REQUIRED={'raw-uncontrolled','approved-v1','approved-v2','version-scopes-coexist',
              'prepared-origins-unreachable','local-unregister-preserves-other-version',
              'csp-control-allow','csp-control-deny','fresh-unapproved-parent',
              'fresh-unapproved-outer-ancestor','fresh-cross-site-parent','worker-disabled'}
    def __init__(self,browser,lab):
        self.browser=browser;self.lab=lab;self.records=[]
        self.shell=lab.origins['shell'];self.trust=lab.origins['trust']
    def add(self,case,status,**details):
        r=dict(case=case,status=status,**details)
        self.records.append(r);print(json.dumps(r,ensure_ascii=False),flush=True)
    def url(self,role,route,v):return self.lab.origins[role]+'/'+route+'?version='+v
    def protected(self,v):return self.trust+scope_path(v)+'view.html'
    def observe(self,page):
        responses=[];denials=[]
        def response(r):
            if not r.url.startswith(self.trust+'/lab-releases/'):return
            try:responses.append(dict(url=r.url,status=r.status,policy=r.headers.get('content-security-policy'),
                                      nosniff=r.headers.get('x-content-type-options'),
                                      version=r.headers.get('x-lab-version'),worker=r.from_service_worker))
            except Error:pass
        def console(m):
            s=m.text.lower()
            if 'frame-ancestors' in s and any(w in s for w in ('refused','blocked','violat','denied','disallow','prevent')):
                denials.append(m.text[:500])
        def failed(r):
            if r.url.startswith(self.trust+'/lab-releases/'):
                reason=str(r.failure or '').lower()
                if any(w in reason for w in ('frame_ancestor','frame-ancestors','csp_frame')):
                    denials.append(reason[:300])
        page.on('response',response);page.on('console',console);page.on('requestfailed',failed)
        return responses,denials
    def ready(self,page,v):
        page.wait_for_function('(v)=>document.documentElement.dataset.ready===v',arg=v,timeout=25000)
        f=next((x for x in page.frames if x.url==self.protected(v)),None)
        assert f is not None,'protected frame missing'
        state=f.evaluate("""async()=>({version:document.documentElement.dataset.labVersion,
          ready:document.documentElement.dataset.ready,inline:document.documentElement.dataset.inline??null,
          executed:document.documentElement.dataset.executed,
          controller:navigator.serviceWorker.controller?.scriptURL??null,
          scope:(await navigator.serviceWorker.getRegistration())?.scope??null})""")
        assert state==dict(version=v,ready=v,inline=None,executed='yes',
                           controller=self.trust+scope_path(v)+'worker.js',scope=self.trust+scope_path(v)),state
        return f,state
    def open_approved(self,c,v):
        page=c.new_page();responses,_=self.observe(page)
        page.goto(self.url('shell','shell.html',v),timeout=20000,wait_until='domcontentloaded')
        f,state=self.ready(page,v)
        assert any(r['url']==self.protected(v) and r['status']==200 and r['worker'] and r['version']==v and r['policy']==policy(self.shell) and r['nosniff']=='nosniff' for r in responses),'missing SW CSP+nosniff response'
        return page,f,state
    def navigate(self,page,v):
        page.evaluate('document.querySelector("#trust-frame").src="about:blank"')
        page.wait_for_function('()=>{try{return document.querySelector("#trust-frame").contentWindow.location.href==="about:blank"}catch{return false}}',timeout=10000)
        page.evaluate('url=>{delete document.documentElement.dataset.ready;document.querySelector("#trust-frame").src=url}',self.protected(v))
        return self.ready(page,v)
    def contains_protected(self,page):
        for f in page.frames:
            try:
                if f.evaluate('!!document.documentElement.dataset.labVersion || !!document.documentElement.dataset.executed'):return True
            except Error:pass
        return False
    def raw(self):
        with self.browser.new_context() as c:
            p=c.new_page()
            for v in VERSIONS:
                for name in ('view.html','ui.js'):
                    r=p.goto(self.trust+scope_path(v)+name,timeout=10000)
                    assert r and r.status==404 and not r.from_service_worker
        self.add('raw-uncontrolled','PASS')
    def lifecycle(self):
        with self.browser.new_context() as c:
            old,old_f,state=self.open_approved(c,'v1')
            self.add('approved-v1','PASS',state=state)
            self.lab.publish_v2()
            new,new_f,state=self.open_approved(c,'v2')
            self.add('approved-v2','PASS',state=state)
            old_f,old_state=self.navigate(old,'v1')
            new_f,new_state=self.navigate(new,'v2')
            registrations=new_f.evaluate('async()=> (await navigator.serviceWorker.getRegistrations()).map(r=>({scope:r.scope,active:r.active?.scriptURL,state:r.active?.state})).sort((a,b)=>a.scope.localeCompare(b.scope))')
            expected=[dict(scope=self.trust+scope_path(v),active=self.trust+scope_path(v)+'worker.js',state='activated') for v in VERSIONS]
            assert registrations==expected,registrations
            self.add('version-scopes-coexist','PASS',registrations=registrations)
            self.lab.offline.set()
            try:
                assert not reachable(self.shell) and not reachable(self.trust),'origins still reachable'
                old_f,_=self.navigate(old,'v1')
                new_f,_=self.navigate(new,'v2')
                self.add('prepared-origins-unreachable','PASS',versions=list(VERSIONS),full_application_cold_boot=False)
            except Exception as e:self.add('prepared-origins-unreachable','FAIL',error=str(e)[-1000:])
            finally:self.lab.offline.clear()
            old_f,_=self.navigate(old,'v1')
            assert old_f.evaluate('async()=> (await navigator.serviceWorker.getRegistration()).unregister()')
            old.close()
            probe=c.new_page();responses,_=self.observe(probe)
            probe.goto(self.url('shell','direct.html','v1'),wait_until='load',timeout=15000)
            assert not self.contains_protected(probe),'unregistered version executed'
            assert any(r['url']==self.protected('v1') and r['status']==404 and not r['worker'] for r in responses),'no raw 404 after local unregister'
            probe.close()
            new_f,state=self.navigate(new,'v2')
            self.add('local-unregister-preserves-other-version','PASS',remaining=state['scope'],global_revocation_tested=False)
    def controls(self):
        with self.browser.new_context() as c:
            page,_,_=self.open_approved(c,'v2')
            responses,denials=self.observe(page)
            for variant in ('allow','deny'):
                responses.clear();denials.clear()
                url=self.trust+scope_path('v2')+'control-'+variant
                page.evaluate("""url=>{const f=document.createElement('iframe');f.id='control';f.name='control';f.src=url;document.body.append(f)}""",url)
                deadline=time.monotonic()+10;marker=False
                while time.monotonic()<deadline:
                    f=page.frame(name='control')
                    try:marker=bool(f and f.evaluate('document.documentElement.dataset.labControl==="yes"'))
                    except Error:marker=False
                    if marker or (variant=='deny' and denials):break
                    page.wait_for_timeout(100)
                expected=policy(self.shell) if variant=='allow' else policy(self.shell).rsplit('frame-ancestors ',1)[0]+"frame-ancestors 'none'"
                matched=any(r['url']==url and r['worker'] and r['status']==200 and r['policy']==expected for r in responses)
                status=('PASS' if marker and matched else 'FAIL' if matched else 'INCONCLUSIVE') if variant=='allow' else ('FAIL' if marker else 'PASS' if denials else 'INCONCLUSIVE')
                self.add('csp-control-'+variant,status,document_present=marker,policy_response=matched,denials=list(denials))
                page.evaluate('document.querySelector("#control").remove()')
    def deny(self,role,route,name):
        with self.browser.new_context() as c:
            p=c.new_page();responses,denials=self.observe(p)
            p.goto(self.url(role,route,'v2'),wait_until='domcontentloaded',timeout=20000)
            deadline=time.monotonic()+20
            boot=[]
            while time.monotonic()<deadline:
                if self.contains_protected(p):
                    self.add(name,'FAIL',unexpected_document=True);return
                if denials:
                    p.wait_for_timeout(300)
                    if self.contains_protected(p):
                        self.add(name,'FAIL',unexpected_document=True);return
                    self.add(name,'PASS',csp_denial=True,denials=denials,responses=responses);return
                boot=[]
                for f in p.frames:
                    if f.url==self.trust+scope_path('v2')+'bootstrap.html':
                        try:boot.append(f.evaluate('({failed:document.documentElement.dataset.failed,state:document.documentElement.dataset.state})'))
                        except Error:pass
                if any(s.get('failed')=='yes' for s in boot):break
                p.wait_for_timeout(150)
            self.add(name,'INCONCLUSIVE',bootstrap=boot,responses=responses,csp_denial=False)
    def disabled(self):
        with self.browser.new_context(service_workers='block') as c:
            p=c.new_page();p.goto(self.url('shell','shell.html','v2'),wait_until='domcontentloaded')
            deadline=time.monotonic()+19
            rejected=False
            while time.monotonic()<deadline:
                assert not self.contains_protected(p)
                for f in p.frames:
                    if f.url==self.trust+scope_path('v2')+'bootstrap.html':
                        try:rejected=bool(f.evaluate('document.documentElement.dataset.failed==="yes"'))
                        except Error:pass
                if rejected:break
                p.wait_for_timeout(150)
            self.add('worker-disabled','PASS' if rejected else 'INCONCLUSIVE',explicit_failure=rejected)
    def run(self):
        for name,fn in [('raw',self.raw),('lifecycle',self.lifecycle)]:
            try:fn()
            except Exception as e:self.add(name+'-exception','FAIL',error=str(e)[-1800:])
        self.lab.publish_v2()
        for name,fn in [('controls',self.controls),
                        ('fresh-unapproved-parent',lambda:self.deny('sibling','shell.html','fresh-unapproved-parent')),
                        ('fresh-unapproved-outer-ancestor',lambda:self.deny('sibling','nested.html','fresh-unapproved-outer-ancestor')),
                        ('fresh-cross-site-parent',lambda:self.deny('outside','shell.html','fresh-cross-site-parent')),
                        ('worker-disabled',self.disabled)]:
            try:fn()
            except Exception as e:self.add(name+'-exception','FAIL',error=str(e)[-1800:])
        present={r['case'] for r in self.records}
        for name in sorted(self.REQUIRED-present):self.add(name,'NOT RUN')

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--engine',choices=('chromium','firefox','webkit'),required=True)
    ap.add_argument('--report',type=Path,required=True)
    a=ap.parse_args()
    result=dict(engine=a.engine,version=None,records=[],status='NOT RUN',production_https_tested=False,actual_framework_tested=False)
    try:
        with sync_playwright() as pw:
            browser=getattr(pw,a.engine).launch(headless=True)
            try:
                result['version']=browser.version
                with Lab() as lab:
                    suite=Suite(browser,lab)
                    try:suite.run()
                    finally:result['records']=suite.records
                    result['worker_requests']=lab.worker_requests
            finally:browser.close()
        states={r['status'] for r in result['records']}
        result['status']='PASS' if states=={'PASS'} and Suite.REQUIRED<={r['case'] for r in result['records']} else 'FAIL' if 'FAIL' in states else 'INCONCLUSIVE'
    except Exception as e:
        result['status']='FAIL';result['error']=str(e)[-1500:]
    a.report.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:result.get(k) for k in ('engine','version','status','error')},ensure_ascii=False),flush=True)
    return 0 if result['status']=='PASS' else 1

if __name__=='__main__':raise SystemExit(main())
