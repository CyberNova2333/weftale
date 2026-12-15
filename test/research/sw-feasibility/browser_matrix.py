#!/usr/bin/env python3
"""独立、无业务数据的真实浏览器检查；只在允许回环测试的环境运行。"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import time
from playwright.sync_api import sync_playwright, Error
from lab import Lab, policy

ENGINES = ('chromium', 'firefox', 'webkit')


def evaluate_frames(page, expression):
    results = []
    for frame in page.frames:
        try:
            results.append({'url': frame.url, 'value': frame.evaluate(expression)})
        except Error:
            pass
    return results


class Suite:
    def __init__(self, browser, lab, engine):
        self.browser, self.lab, self.engine = browser, lab, engine
        self.records = []
        self.shell, self.trust = lab.origins['shell'], lab.origins['trust']
        self.contexts = []

    def add(self, case, status, **details):
        record = dict(engine=self.engine, case=case, status=status, **details)
        self.records.append(record)
        print(json.dumps(record, ensure_ascii=False), flush=True)

    def context(self, **options):
        context = self.browser.new_context(**options)
        self.contexts.append(context)
        return context

    def cleanup(self):
        for context in reversed(self.contexts):
            try: context.close()
            except Error: pass

    def url(self, role, route, v='v1'):
        return self.lab.origins[role] + '/' + route + '?version=' + v

    def protected(self, v):
        return self.trust + '/protected/' + v + '/trust'

    def observe(self, page):
        responses, denials = [], []
        def on_response(r):
            if not r.url.startswith(self.trust + '/protected/') or not r.url.endswith('/trust'):
                return
            try:
                headers = r.headers
                responses.append({'url':r.url,'status':r.status,
                                  'version':headers.get('x-lab-version'),
                                  'policy':headers.get('content-security-policy'),
                                  'from_service_worker':r.from_service_worker})
            except Error:
                pass
        def on_console(m):
            text = m.text.lower()
            if 'frame-ancestors' in text and self.trust.lower() in text:
                denials.append(m.text[:500])
        page.on('response', on_response)
        page.on('console', on_console)
        return responses, denials

    def ready(self, page, v):
        page.wait_for_function('(v)=>document.documentElement.dataset.ready===v', arg=v, timeout=25000)
        frame = next((f for f in page.frames if f.url == self.protected(v)), None)
        assert frame is not None, 'expected protected trust frame not committed'
        assert frame.evaluate('document.documentElement.dataset.ready') == v
        assert frame.evaluate('document.documentElement.dataset.executed') == 'true'
        assert frame.evaluate('document.documentElement.dataset.inline===undefined'), 'inline script not blocked'
        assert frame.evaluate('isSecureContext && !!navigator.serviceWorker.controller'), 'no active secure-context controller'
        return frame

    def positive(self, context, v='v1', direct=False):
        page = context.new_page()
        responses, _ = self.observe(page)
        page.goto(self.url('shell', 'direct.html' if direct else 'shell.html', v), timeout=20000)
        frame = self.ready(page, v)
        assert page.evaluate('(()=>{try{void document.querySelector("iframe").contentWindow.document;return false}catch{return true}})()'), 'origin separation lost'
        evidence = [r for r in responses if r['version']==v and r['policy']==policy(self.shell)]
        self.add('approved-'+v, 'PASS', secure_context=True,
                 exact_policy_observed=bool(evidence), response_metadata=responses)
        return page, frame

    def deny(self, context, role, route, name, *, must_prove_csp=False, version='v1'):
        page = context.new_page()
        responses, denials = self.observe(page)
        try:
            page.goto(self.url(role, route, version), wait_until='domcontentloaded', timeout=20000)
            deadline = time.monotonic() + 13
            executed = []
            while time.monotonic() < deadline:
                executed = evaluate_frames(page, 'document.documentElement.dataset.executed === "true" || !!document.documentElement.dataset.ready')
                if any(r['value'] for r in executed) or denials:
                    break
                page.wait_for_timeout(150)
            if any(r['value'] for r in executed):
                self.add(name, 'FAIL', unexpected_execution=True)
                return False
            observed = any(r['version']==version and r['policy']==policy(self.shell) for r in responses)
            if denials:
                self.add(name, 'PASS', csp_denial=True, exact_policy_observed=observed)
                return True
            # 未启动不等于浏览器已执行祖先限制；保留不确定结果。
            self.add(name, 'INCONCLUSIVE' if must_prove_csp else 'FAIL_CLOSED_ONLY',
                     csp_denial=False, exact_policy_observed=observed, response_metadata=responses)
            return not must_prove_csp
        finally:
            page.close()

    def version_update(self, frame, generation):
        self.lab.publish(generation)
        frame.evaluate('async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update()}')
        deadline = time.monotonic()+20
        while time.monotonic()<deadline:
            active = frame.evaluate('''async()=>{
              const worker=navigator.serviceWorker.controller;if(!worker)return null;
              return new Promise(resolve=>{const channel=new MessageChannel();const timer=setTimeout(()=>{channel.port1.close();resolve(null)},1000);
              channel.port1.onmessage=e=>{clearTimeout(timer);channel.port1.close();resolve(e.data)};
              worker.postMessage('lab-generation',[channel.port2]);});}''')
            if active==generation: return
            frame.page.wait_for_timeout(200)
        raise AssertionError('new worker did not become controller')

    def navigate_iframe(self, page, version):
        page.evaluate('url=>{delete document.documentElement.dataset.ready;document.querySelector("iframe").src=url}', self.protected(version))
        return self.ready(page, version)

    def run(self):
        c = self.context()
        p = c.new_page()
        for path in ('/protected/v1/trust','/protected/v1/ui.js','/trust.html'):
            r = p.goto(self.trust+path, timeout=15000)
            assert r and r.status==404 and not r.from_service_worker, path
        self.add('cold-uncontrolled-raw-routes','PASS')
        c.close()
        c = self.context()
        old, old_frame = self.positive(c)
        self.deny(c,'sibling','direct.html','same-site-unapproved-parent',must_prove_csp=True)
        self.deny(c,'sibling','nested.html','unapproved-outer-ancestor',must_prove_csp=True)
        fresh=self.context()
        self.deny(fresh,'sibling','shell.html','fresh-unapproved-parent')
        fresh.close()
        fresh=self.context()
        self.deny(fresh,'outside','shell.html','cross-site-unapproved-parent')
        fresh.close()
        self.version_update(old_frame,2)
        old_frame=self.navigate_iframe(old,'v1')
        new,new_frame=self.positive(c,'v2',direct=True)
        assert old_frame.evaluate('document.documentElement.dataset.ready')=='v1'
        assert new_frame.evaluate('document.documentElement.dataset.ready')=='v2'
        self.add('old-new-coexist-after-update','PASS',versions=['v1','v2'])
        self.deny(c,'sibling','direct.html','unapproved-after-update',must_prove_csp=True,version='v2')
        c.set_offline(True)
        try:
            old_frame=self.navigate_iframe(old,'v1')
            new_frame=self.navigate_iframe(new,'v2')
            self.add('prepared-trust-navigation-offline','PASS',full_application_cold_boot=False)
        finally: c.set_offline(False)
        self.version_update(new_frame,3)
        probe=c.new_page()
        responses,_=self.observe(probe)
        probe.goto(self.url('shell','direct.html','v1'),wait_until='domcontentloaded')
        deadline=time.monotonic()+8
        while time.monotonic()<deadline and not responses:
            probe.wait_for_timeout(100)
        assert not any(r['value'] for r in evaluate_frames(probe,'document.documentElement.dataset.executed === "true" || !!document.documentElement.dataset.ready'))
        if any(r['status']==404 for r in responses):
            self.add('retired-version-new-navigation','PASS')
        else:self.add('retired-version-new-navigation','INCONCLUSIVE')
        probe.close();old.close()
        new_frame=self.navigate_iframe(new,'v2')
        p=c.new_page();r=p.goto(self.protected('v2'));assert r.status==404;p.close()
        self.add('registered-top-level-denied','PASS')
        new_frame.evaluate('async()=>{const r=await navigator.serviceWorker.getRegistration();await r.unregister()}')
        new.close()
        p=c.new_page();r=p.goto(self.protected('v2'));assert r.status==404
        self.add('unregistered-new-navigation','PASS',existing_documents_not_revoked=True)
        c.close()
        blocked=self.context(service_workers='block')
        p=blocked.new_page();r=p.goto(self.protected('v2'));assert r.status==404
        p.goto(self.url('shell','shell.html','v2'),wait_until='domcontentloaded')
        p.wait_for_timeout(12000)
        assert not any(r['value'] for r in evaluate_frames(p,'document.documentElement.dataset.executed === "true" || !!document.documentElement.dataset.ready'))
        self.add('worker-disabled-no-activation','PASS')
        blocked.close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine',choices=(*ENGINES,'all'),default='all')
    parser.add_argument('--executable',help='explicit installed browser binary; single engine only')
    parser.add_argument('--report',type=Path,default=Path('browser-results.json'))
    args=parser.parse_args()
    if args.executable and args.engine=='all':parser.error('--executable requires a single engine')
    engines=ENGINES if args.engine=='all' else (args.engine,)
    report=[]
    with sync_playwright() as pw:
        for engine in engines:
            browser=None;suite=None
            row={'engine':engine,'version':None,'records':[],'status':'INCONCLUSIVE'}
            try:
                kwargs={'headless':True}
                if args.executable:kwargs['executable_path']=args.executable
                browser=getattr(pw,engine).launch(**kwargs)
                row['version']=browser.version
                with Lab() as lab:
                    suite=Suite(browser,lab,engine)
                    try:suite.run()
                    finally:
                        row['records']=suite.records
                        suite.cleanup()
                states={r['status'] for r in row['records']}
                row['status']='FAIL' if 'FAIL' in states else 'INCONCLUSIVE' if 'INCONCLUSIVE' in states else 'PASS'
            except Exception as e:
                msg=str(e)
                blocked=any(x in msg.lower() for x in ('blocked_by_administrator',"executable doesn't exist",'host system is missing dependencies','not supported'))
                row['status']='ENVIRONMENT_BLOCKED' if blocked else 'FAIL'
                row['error']=msg[-1500:]
            finally:
                if browser:browser.close()
            report.append(row)
            print(json.dumps({'engine':engine,'version':row['version'],'status':row['status'],'error':row.get('error')},ensure_ascii=False),flush=True)
    args.report.write_text(json.dumps({'fixture':'inert loopback origin matrix','results':report,'production_https_tested':False,'actual_weftale_tested':False},indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
    return 0 if all(r['status']=='PASS' for r in report) else 1

if __name__=='__main__':raise SystemExit(main())
