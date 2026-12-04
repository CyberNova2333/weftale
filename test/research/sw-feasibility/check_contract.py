#!/usr/bin/env python3
"""运行静态 HTTP 探测和实际生成的 Worker 脚本逻辑测试。"""
import http.client
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import subprocess
from lab import Lab

ROOT=Path(__file__).resolve().parent

def request(origin,path,method='GET'):
    url=urlsplit(origin)
    conn=http.client.HTTPConnection('127.0.0.1',url.port,timeout=5)
    try:
        conn.request(method,path,headers={'Host':url.netloc})
        r=conn.getresponse()
        return r.status,dict(r.getheaders()),r.read()
    finally:conn.close()

with Lab() as lab,TemporaryDirectory() as temp:
    trust=lab.origins['trust'];checks=0
    for path in ('/protected/v1/trust','/protected/v1/ui.js','/protected/v2/trust','/protected/v2/ui.js','/protected/v99/trust','/trust.html'):
        status,_,body=request(trust,path)
        assert status==404 and b'dataset.executed' not in body,path
        checks+=1;print('PASS raw static 404',path,flush=True)
    for method in ('HEAD','POST'):
        assert request(trust,'/protected/v1/trust',method)[0]==404
        checks+=1;print('PASS raw',method,flush=True)
    status,headers,body=request(trust,'/bootstrap.html?version=v1')
    assert status==200 and b'Inert bootstrap' in body and b'dataset.executed' not in body
    assert not any(k.lower()=='content-security-policy' for k in headers)
    checks+=1;print('PASS bootstrap is inert; server adds no CSP',flush=True)
    paths=[]
    for generation in (1,2,3):
        if generation>1:lab.publish(generation)
        status,_,body=request(trust,'/sw.js');assert status==200
        path=Path(temp)/f'worker-{generation}.js';path.write_bytes(body);paths.append(str(path))
    subprocess.run(['node',str(ROOT/'contract-v2.test.mjs'),lab.origins['shell'],trust,*paths],check=True)
    try:lab.publish(2)
    except ValueError:checks+=1;print('PASS fixture publisher refuses generation rollback',flush=True)
    else:raise AssertionError('generation rollback accepted')
    print(f'STATIC / PUBLISHER CHECKS PASSED: {checks}',flush=True)
