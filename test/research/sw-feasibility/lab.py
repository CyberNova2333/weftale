#!/usr/bin/env python3
"""独立回环模拟导航夹具，不含正式框架代码或实际信任数据。"""
from __future__ import annotations
import json
import re
import threading
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

RELEASES = {1: ('v1',), 2: ('v1', 'v2'), 3: ('v2',)}
VERSION = re.compile(r'v[12]\Z')


def json_js(value):
    return json.dumps(value, ensure_ascii=True)


def policy(shell):
    return ("default-src 'none'; script-src 'self'; connect-src 'none'; "
            "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors " + shell)


def worker_source(shell, generation):
    """模拟页面没有任何真实审批权限，版本采用明确的路由集合。"""
    if generation not in RELEASES:
        raise ValueError('unknown test generation')
    releases = {}
    for v in RELEASES[generation]:
        root = '/protected/' + v
        html = ('<!doctype html><meta charset="utf-8"><title>Inert trust fixture</title>'
                '<p>Inert test only</p><script src="' + root + '/ui.js"></script>'
                '<script>document.documentElement.dataset.inline="executed"</script>')
        script = ("document.documentElement.dataset.executed='true';"
                  "const shell=" + json_js(shell) + ";const version=" + json_js(v) + ";"
                  "if(parent!==window){addEventListener('message',e=>{"
                  "if(e.origin===shell&&e.source===parent&&e.data?.type==='init'&&e.data.version===version){"
                  "document.documentElement.dataset.ready=version;parent.postMessage({type:'ready',version},shell)}});"
                  "parent.postMessage({type:'hello',version},shell)}")
        releases[v] = dict(document=html, script=script)
    return f"""// 模拟 Worker，不含实际审批能力。
const generation = {generation};
const releases = Object.freeze({json_js(releases)});
const policy = {json_js(policy(shell))};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {{
  if (event.data === 'lab-generation' && event.ports[0]) event.ports[0].postMessage(generation);
}});
function reject() {{
  return new Response('Unavailable', {{status:404, headers:{{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}}}});
}}
self.addEventListener('fetch', event => {{
  const request = event.request, url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/protected/')) return;
  if (request.method !== 'GET' || url.search) {{ event.respondWith(reject()); return; }}
  const match = /^\\/protected\\/(v[12])\\/(trust|ui\\.js)$/.exec(url.pathname);
  const release = match && releases[match[1]];
  if (!release) {{ event.respondWith(reject()); return; }}
  const common = {{'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'X-Lab-Generation':String(generation)}};
  if (match[2] === 'trust' && request.mode === 'navigate' && request.destination === 'iframe') {{
    event.respondWith(new Response(release.document, {{headers:{{...common,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy,'X-Lab-Version':match[1]}}}}));
  }} else if (match[2] === 'ui.js' && request.destination === 'script') {{
    event.respondWith(new Response(release.script, {{headers:{{...common,'Content-Type':'text/javascript; charset=utf-8','X-Lab-Version':match[1]}}}}));
  }} else event.respondWith(reject());
}});
"""


BOOT = """(async()=>{
 const v=new URL(location.href).searchParams.get('version');
 const fail=()=>{document.documentElement.dataset.failed='true';document.body.textContent='Unavailable';};
 if(!/^v[12]$/.test(v)||!isSecureContext||!('serviceWorker' in navigator)){fail();return;}
 let timer,changed;
 try {
   const controlled=new Promise(resolve=>{
     changed=()=>{if(navigator.serviceWorker.controller)resolve(true)};
     navigator.serviceWorker.addEventListener('controllerchange',changed);changed();
   });
   const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),10000)});
   const registered=navigator.serviceWorker.register('/sw.js',{scope:'/'}).then(async()=>{
     await navigator.serviceWorker.ready;changed();return controlled;
   }).catch(()=>false);
   if(!await Promise.race([registered,timeout])) {fail();return;}
   location.replace('/protected/'+v+'/trust');
 } catch {fail();}
 finally {clearTimeout(timer);if(changed)navigator.serviceWorker.removeEventListener('controllerchange',changed);}
})();"""


class Lab:
    """不同回环端口构造独立源，不改变 DNS 或浏览器管理策略。"""
    def __init__(self):
        self.generation = 1
        self.stack = ExitStack()
        self.origins = {}
        self.servers = []
        self.lock = threading.Lock()

    def __enter__(self):
        for role in ('shell', 'trust', 'sibling', 'outside'):
            server = ThreadingHTTPServer(('127.0.0.1', 0), self.handler(role))
            host = '127.0.0.1' if role == 'outside' else 'localhost'
            self.origins[role] = f'http://{host}:{server.server_port}'
            self.servers.append(server)
        for server in self.servers:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self.stack.callback(server.server_close)
            self.stack.callback(server.shutdown)
        return self

    def __exit__(self, *args):
        self.stack.close()

    def publish(self, generation):
        with self.lock:
            if generation != self.generation + 1 or generation not in RELEASES:
                raise ValueError('only next fixture generation may be published')
            self.generation = generation

    def handler(self, role):
        lab = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def send_body(self, status, body, mime='text/html; charset=utf-8'):
                data = body.encode('utf-8')
                self.send_response(status)
                self.send_header('Content-Type', mime)
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                if self.command != 'HEAD':
                    try:
                        self.wfile.write(data)
                    except (BrokenPipeError, ConnectionResetError):
                        pass

            def do_GET(self):
                path = urlsplit(self.path)
                q = parse_qs(path.query)
                version = q.get('version', ['v1'])[0]
                if not VERSION.fullmatch(version):
                    return self.send_body(404, 'Unavailable')
                shell, trust = lab.origins['shell'], lab.origins['trust']
                if role == 'trust':
                    if path.path == '/bootstrap.html':
                        return self.send_body(200, '<!doctype html><p>Inert bootstrap</p><script src="/bootstrap.js"></script>')
                    if path.path == '/bootstrap.js':
                        return self.send_body(200, BOOT, 'text/javascript; charset=utf-8')
                    if path.path == '/sw.js':
                        with lab.lock:
                            body = worker_source(shell, lab.generation)
                        return self.send_body(200, body, 'text/javascript; charset=utf-8')
                    return self.send_body(404, '<!doctype html><h1>Not Found</h1>')
                if path.path == '/parent.js':
                    body = f"""const trust={json_js(trust)};
const expected=new URL(location.href).searchParams.get('version')||'v1';
const frame=document.querySelector('iframe');
addEventListener('message',e=>{{
 if(e.origin!==trust||e.source!==frame.contentWindow||e.data?.version!==expected)return;
 if(e.data.type==='hello')frame.contentWindow.postMessage({{type:'init',version:expected}},trust);
 if(e.data.type==='ready')document.documentElement.dataset.ready=expected;
}});"""
                    return self.send_body(200, body, 'text/javascript; charset=utf-8')
                if path.path == '/nested.html':
                    src = shell + '/shell.html?version=' + version
                elif path.path == '/direct.html':
                    src = trust + '/protected/' + version + '/trust'
                elif path.path == '/shell.html':
                    src = trust + '/bootstrap.html?version=' + version
                else:
                    return self.send_body(404, 'Unavailable')
                return self.send_body(200, '<!doctype html><iframe src="'+src+'"></iframe><script src="/parent.js"></script>')

            def do_HEAD(self):
                self.do_GET()

            def do_POST(self):
                self.send_body(404, 'Unavailable')
        return Handler
