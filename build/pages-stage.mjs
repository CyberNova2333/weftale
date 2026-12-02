// SPDX-License-Identifier: AGPL-3.0-only
// 将显式 --pages 构建生成的字节收窄为两个裸静态站点；不上传、不改变部署配置。
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scanPaths } from './scan-release.mjs'

const worker = readFileSync(new URL('./pages-worker.js', import.meta.url), 'utf8')
const bootstrap = readFileSync(new URL('./pages-bootstrap.js', import.meta.url), 'utf8')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
// 每块最多 512 KiB 原始字节；保留原文件摘要和完整字符覆盖。
const CHUNK_BYTES = 512 * 1024
function chunksOf(bytes) {
  const chunks=[]
  for(let offset=0;offset<bytes.length;offset+=CHUNK_BYTES) {
    const part=bytes.subarray(offset,offset+CHUNK_BYTES)
    chunks.push({hash:hash(part),size:part.length})
  }
  return chunks
}
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.txt':'text/plain; charset=utf-8', '.md':'text/plain; charset=utf-8', '.csp':'text/plain; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon', '.gif':'image/gif', '.woff':'font/woff', '.woff2':'font/woff2', '.otf':'font/otf', '.ttf':'font/ttf', '.wasm':'application/wasm', '.bin':'application/octet-stream', '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.wav':'audio/wav', '.mp4':'video/mp4', '.webm':'video/webm' }
const require = (condition, message) => { if (!condition) throw Error(message) }
const pathName = name => /^[A-Za-z0-9_./-]+$/.test(name) && name.split('/').every(p => p && p !== '.' && p !== '..')
const policyOf = (dir, name) => { const s=readFileSync(join(dir,name),'utf8').trim(); require(s.length > 0 && !s.includes('\n') && !s.includes('\r'), '缺少有效策略'); return s }
function list(root) {
  const out=[]
  function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      const p=join(dir,name), st=lstatSync(p)
      require(!st.isSymbolicLink(),'发布产物不接受符号链接')
      if (st.isDirectory()) visit(p)
      else { require(st.isFile(),'发布产物必须为普通文件'); out.push(relative(root,p).split(sep).join('/')) }
    }
  }
  require(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(),'构建目录无效');visit(root);return out
}
function get(root,name) { require(pathName(name),'不合格的相对产物路径'); const p=join(root,name);require(lstatSync(p).isFile()&&!lstatSync(p).isSymbolicLink(),'产物不是普通文件');const b=readFileSync(p);require(b.length<=64*1024*1024,'单文件超出静态发布预算');return b }
function output(file,bytes) { mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes,{flag:'wx'}) }
function marker(dir,target) {
  const m=JSON.parse(get(dir,'pages-build.json').toString('utf8')),rpm=JSON.parse(get(dir,'rpm.json').toString('utf8'))
  require(m.target===target && rpm.buildChannel==='release' && typeof rpm.buildId==='string' && !rpm.buildId.endsWith('-dirty'),'须使用干净的 --pages release 构建')
  require(rpm.manifestHash && typeof rpm.manifestHash==='string','缺少 RPM 哈希')
  require(m.origins && ['shell','trust'].every(k=>{const v=m.origins[k];try { const u=new URL(v);return u.protocol==='https:'&&u.origin===v }catch{return false}}) && m.origins.shell!==m.origins.trust,'构建双源不合格')
  return {origins:m.origins,buildId:rpm.buildId}
}
function addFiles(files,root,names) { for(const name of names) { require(!files.has(name),'重复产物');files.set(name,get(root,name)) } }
function entryHtml(bytes,trustVersion) {
  let html=bytes.toString('utf8')
  html=html.replace(/<base href="\.\/offline-app\/[a-f0-9]{64}\/" data-offline-trust="[a-f0-9]{64}">/,'')
  require(!/<base\b/i.test(html)&&html.includes('<head>'),'入口的基址不符合构建契约')
  return Buffer.from(html.replace('<head>','<head>\n    <base href="./" data-offline-trust="'+trustVersion+'">'))
}
function editorFiles(dir) {
  // Vite 的输出清单只在此构建模式生成。以编辑器入口和所有根插件入口为根，不拷贝信任页入口及其私有依赖。
  const manifest=JSON.parse(get(dir,'.vite/manifest.json').toString('utf8'))
  const selected=new Set(),seen=new Set()
  function collect(key) {
    if(seen.has(key))return;seen.add(key);const e=manifest[key];require(e&&typeof e.file==='string','构建清单依赖缺失')
    selected.add(e.file);for(const name of [...e.css??[],...e.assets??[]])selected.add(name)
    for(const dep of [...e.imports??[],...e.dynamicImports??[]])collect(dep)
  }
  require(manifest['editor.html'],'缺少编辑器入口清单');collect('editor.html')
  for(const [key,e] of Object.entries(manifest)) if(e.file?.startsWith('core/'))collect(key)
  for(const name of list(dir)) if(/^(brand|fonts|licenses|builtin)\//.test(name)||['rpm.json','ir-1.schema.json','codec-sandbox.html','codec-sandbox.csp'].includes(name)) selected.add(name)
  return [...selected].filter(name=>name!=='editor.html'&&name!=='trust.html').sort()
}
// 只给可见的应用初始化页添加呈现层；信任源继续使用原引导文档与脚本。
const bootstrapStyle = `:root {
  color-scheme: light;
  --primary: #0c5cab; --secondary: #0a4a8a; --cyan: #38bdf8;
  --canvas: #fafafa; --surface: #ffffff; --elevated: #f4f4f5;
  --text: #09090b; --text-2: #3f3f46; --muted: #71717a;
  --line: rgba(9,9,11,.1); --grid: rgba(12,92,171,.055); --tint: rgba(12,92,171,.1);
  --success: #10b981; --danger: #ef4444; --danger-tint: rgba(239,68,68,.1);
  --glow-a: rgba(12,92,171,.1); --glow-b: rgba(10,74,138,.09);
  --shadow: 0 1px 2px rgba(9,9,11,.06),0 4px 12px -6px rgba(9,9,11,.16);
  --inner: inset 0 1px 0 rgba(255,255,255,.7);
  --ease: cubic-bezier(.25,.46,.45,.94);
  font-family: "IBM Plex Sans","Microsoft YaHei UI",-apple-system,"Segoe UI",Roboto,sans-serif;
  font-synthesis: none;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --primary: #589fe4; --canvas: #09090b; --surface: #111114; --elevated: #18181b;
    --text: #fafafa; --text-2: #d4d4d8; --muted: #a1a1aa;
    --line: rgba(250,250,250,.1); --grid: rgba(88,159,228,.05); --tint: rgba(88,159,228,.14);
    --glow-a: rgba(88,159,228,.1); --glow-b: rgba(56,189,248,.07);
    --shadow: 0 1px 2px rgba(0,0,0,.5),0 4px 12px -6px rgba(0,0,0,.6);
    --inner: inset 0 1px 0 rgba(255,255,255,.06);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; min-height: 100svh; padding: 48px 24px;
  display: grid; place-items: center; color: var(--text); background-color: var(--canvas);
  background-image: radial-gradient(560px 380px at 84% -8%,var(--glow-a),transparent 70%),radial-gradient(680px 480px at -8% 28%,var(--glow-b),transparent 72%),linear-gradient(to right,transparent 31px,var(--grid) 31px,var(--grid) 32px),linear-gradient(to bottom,transparent 31px,var(--grid) 31px,var(--grid) 32px);
  background-size: auto,auto,32px 32px,32px 32px; background-attachment: fixed;
  font-size: 16px; line-height: 1.75;
}
body::before {
  content: ""; position: fixed; inset: 0 0 auto; height: 2px; pointer-events: none;
  background: linear-gradient(90deg,var(--primary),var(--cyan) 55%,var(--secondary));
}
main { width: 100%; max-width: 780px; }
.brand-row,.heading-row,.resource-heading,.footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { font-size: 18px; font-weight: 650; letter-spacing: -.02em; color: var(--primary); }
.brand span { color: var(--text-2); font-weight: 500; }
.progress-value { font-family: "JetBrains Mono",ui-monospace,SFMono-Regular,Consolas,monospace; }
.app-label { color: var(--muted); font-size: 12px; }
.hero { margin: 32px 0 28px; }
h1 { margin: 0; font-size: clamp(26px,4.5vw,36px); font-weight: 650; line-height: 1.3; letter-spacing: -.035em; }
.lead { margin: 12px 0 0; color: var(--text-2); }
.status { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 8px; padding: 5px 10px; border: 1px solid var(--line); border-radius: 4px; background: var(--surface); color: var(--muted); font-size: 12px; }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--primary); animation: breathe 1.8s var(--ease) infinite; }
@keyframes breathe { 50% { opacity: .35; } }
.resources { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 16px; }
.resource-card { min-width: 0; padding: 24px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); box-shadow: var(--shadow),var(--inner); }
.resource-heading { align-items: baseline; gap: 12px; }
h2 { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.5; }
.progress-value { flex: 0 0 auto; color: var(--primary); font-size: 13px; }
.progress-track { margin: 20px 0 14px; }
.waiting-track,progress { display: block; width: 100%; height: 8px; border: 0; border-radius: 4px; overflow: hidden; background: var(--elevated); }
progress { appearance: none; }
progress::-webkit-progress-bar { border-radius: 4px; background: var(--elevated); }
progress::-webkit-progress-value { border-radius: 4px; background: linear-gradient(90deg,var(--primary),var(--cyan)); }
progress::-moz-progress-bar { border-radius: 4px; background: linear-gradient(90deg,var(--primary),var(--cyan)); }
.progress-detail { min-height: 3.5em; color: var(--muted); font-size: 13px; line-height: 1.75; overflow-wrap: anywhere; }
.progress-detail p { margin: 0; }
[data-has-progress="true"] .waiting-track,[data-has-progress="true"] .waiting-copy { display: none; }
.error-panel { margin-top: 16px; padding: 20px 24px; border: 1px solid var(--danger); border-radius: 8px; background: var(--danger-tint); }
.error-panel p { margin: 10px 0 16px; color: var(--text-2); font-size: 14px; }
button,.docs-link { border-radius: 4px; font: inherit; font-size: 14px; font-weight: 600; transition: transform .2s var(--ease),box-shadow .2s var(--ease),background .2s var(--ease),color .2s var(--ease); }
button { padding: 9px 18px; border: 1px solid transparent; cursor: pointer; color: #fff; background: linear-gradient(135deg,#0c5cab,#0a4a8a); box-shadow: 0 8px 20px -8px rgba(12,92,171,.55); }
button:hover { transform: translateY(-2px); box-shadow: 0 10px 24px -8px rgba(12,92,171,.65); }
button:focus-visible,a:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
.footer { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; }
.footer p { margin: 0; }
.docs-link { flex: 0 0 auto; padding: 4px 8px; color: var(--primary); text-decoration: none; }
.docs-link:hover { background: var(--tint); }
[data-pages-state="unavailable"] .status-dot { background: var(--danger); animation: none; }
[data-pages-state="ready"] .status-dot { background: var(--success); animation: none; }
[hidden] { display: none !important; }
@media (max-width: 620px) {
  body { padding: 32px 20px; }
  .hero { margin: 26px 0 22px; }
  .heading-row { align-items: flex-start; flex-direction: column; gap: 12px; }
  .resources { grid-template-columns: 1fr; gap: 12px; }
  .resource-card { padding: 20px; }
  .progress-detail { min-height: 0; }
  .error-panel { padding: 18px 20px; }
  .footer { align-items: flex-start; flex-direction: column; gap: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  *,*::before,*::after { animation: none !important; transition: none !important; }
}`
const bootstrapStyleHash = createHash('sha256').update(bootstrapStyle).digest('base64')
const escapeHtml = text => text.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll("'",'&#39;')
function bootstrapHtml(role,policy,docsHref) {
  const name=role==='runtime'?'运行时':'编辑器',label=role==='runtime'?'运行时':'编辑器'
  const card=(side,title)=>'<section class="resource-card" data-bootstrap-slot="'+side+'" aria-labelledby="'+side+'-title"><div class="resource-heading"><h2 id="'+side+'-title">'+title+'</h2><span class="progress-value" data-progress-value>等待中</span></div><div class="progress-track" data-progress-track><div class="waiting-track" aria-hidden="true"></div></div><div class="progress-detail" data-progress-detail><p class="waiting-copy">等待资源信息</p></div></section>'
  return '<!doctype html><html lang="zh-CN" data-pages-state="loading"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="'+escapeHtml(policy)+'"><title>Weftale · 织叙 · '+name+'</title><style>'+bootstrapStyle+'</style></head><body><main data-bootstrap-ui data-application-name="'+name+'"><header><div class="brand-row"><div class="brand">Weftale <span>· 织叙</span></div><span class="app-label">'+label+'</span></div><div class="hero"><div class="heading-row"><h1 data-bootstrap-heading>正在准备'+name+'</h1><div class="status" role="status" aria-live="polite" aria-atomic="true"><span class="status-dot" aria-hidden="true"></span><span data-bootstrap-status>准备中</span></div></div><p class="lead" data-bootstrap-lead>正在准备当前版本，完成后会自动进入。</p></div></header><section class="resources" aria-label="资源准备进度">'+card('app','应用资源')+card('trust','字体与安全资源')+'</section><section class="error-panel" data-bootstrap-error role="alert" hidden><h2>请检查后重试</h2><div data-error-detail></div><div data-error-action></div></section><noscript><div class="error-panel"><p>需要启用 JavaScript 才能准备并打开此应用。</p></div></noscript><footer class="footer"><p>首次准备可能需要一些时间。请保持页面打开。</p>'+(docsHref?'<a class="docs-link" href="'+escapeHtml(docsHref)+'" target="_blank" rel="noopener noreferrer" aria-label="打开正式文档（新窗口）">使用文档 ↗</a>':'')+'</footer></main><script src="bootstrap.js"></script></body></html>'
}
function presentBootstrap() {
  // 仅移动原引导脚本生成的节点；准备、校验、重试与缓存仍由原脚本负责。
  const root=document.documentElement,ui=document.querySelector('[data-bootstrap-ui]')
  if(!ui)return
  const slots=new Map([
    ['应用准备进度',ui.querySelector('[data-bootstrap-slot="app"]')],
    ['信任源准备进度',ui.querySelector('[data-bootstrap-slot="trust"]')]
  ])
  const bars=new Map(),error=ui.querySelector('[data-bootstrap-error]')
  const heading=ui.querySelector('[data-bootstrap-heading]'),lead=ui.querySelector('[data-bootstrap-lead]'),status=ui.querySelector('[data-bootstrap-status]')
  const setText=(node,text)=>{if(node.textContent!==text)node.textContent=text}
  function render() {
    for(const bar of [...document.body.children].filter(node=>node.localName==='progress')) {
      const slot=slots.get(bar.getAttribute('aria-label'))
      if(!slot)continue
      const label=bar.previousElementSibling
      if(label?.localName==='p')slot.querySelector('[data-progress-detail]').append(label)
      slot.querySelector('[data-progress-track]').append(bar)
      slot.dataset.hasProgress='true'
      bars.set(bar,slot.querySelector('[data-progress-value]'))
    }
    for(const [bar,value] of bars) {
      const known=bar.hasAttribute('value')&&Number.isFinite(bar.value)&&Number.isFinite(bar.max)&&bar.max>0
      setText(value,known?Math.floor(bar.value/bar.max*100)+'%':'等待资源信息')
    }
    const state=root.dataset.pagesState
    if(state==='unavailable') {
      error.hidden=false
      for(const node of [...document.body.children]) {
        if(node.localName==='p')error.querySelector('[data-error-detail]').append(node)
        else if(node.localName==='button')error.querySelector('[data-error-action]').append(node)
      }
      setText(heading,'暂时无法进入'+ui.dataset.applicationName)
      setText(lead,'此次准备未能完成，请查看下方提示。')
      setText(status,'准备未完成')
    } else if(state==='ready') {
      setText(heading,'正在打开'+ui.dataset.applicationName)
      setText(lead,'资源已就绪，正在进入当前版本。')
      setText(status,'准备完成')
    }
  }
  const observer=new MutationObserver(render)
  observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['value','max']})
  observer.observe(root,{attributes:true,attributeFilter:['data-pages-state']})
  render()
}
function createScope(root,role,files,origins,entry,policies,trustVersion,docsHref) {
  const origin=role==='trust'?origins.trust:origins.shell
  const meta={}
  for(const [name,bytes] of [...files.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    require(pathName(name)&&!name.startsWith('payload/')&&!['worker.js','bootstrap.js','bootstrap.html'].includes(name),'保留路径冲突')
    const type=MIME[extname(name).toLowerCase()];require(type,'不支持的发布文件类型：'+name)
    const policy=name===entry?policies.entry:name==='codec-sandbox.html'?policies.codec:undefined
    require(!name.endsWith('.html')||policy,'不允许未登记的 HTML 文档')
    meta[name]={hash:hash(bytes),size:bytes.length,type,...(bytes.length>CHUNK_BYTES?{chunks:chunksOf(bytes)}:{}),...(policy?{policy,document:name===entry?(role==='trust'?'iframe':'document'):'iframe'}:{})}
  }
  require(meta[entry],'缺少受保护入口')
  const application=role!=='trust'
  const bootstrapSource=application?';('+presentBootstrap.toString()+')()\n'+bootstrap:bootstrap
  const bootstrapPolicy="default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; frame-src "+(role==='trust'?"'none'":origins.trust)+"; base-uri 'none'; object-src 'none'; form-action 'none'"+(application?"; style-src 'sha256-"+bootstrapStyleHash+"'":"")
  // 文档不依赖 scope：先生成完整字节，再将其摘要追加到应用内容版本；旧 trust 描述符不变。
  const html=Buffer.from(application?bootstrapHtml(role,bootstrapPolicy,docsHref):'<!doctype html><html lang="zh-CN" data-pages-state="loading"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+bootstrapPolicy+'"><title>Weftale · 织叙</title><body><p>正在准备当前发布版本…</p><script src="bootstrap.js"></script></body></html>')
  const documentFingerprint=application?{bootstrapDocument:hash(html)}:{}
  const version=hash(JSON.stringify({role,origin,entry,meta,origins,trustVersion,worker:hash(worker),bootstrap:hash(bootstrapSource),...documentFingerprint}))
  const scope=(role==='trust'?'/offline-trust/':'/offline-app/')+version+'/'
  const dir=join(root,scope.slice(1));mkdirSync(dir,{recursive:true})
  const configuration={role,origin,scope,version,entry,shellOrigin:origins.shell,trustOrigin:origins.trust,trustVersion,...documentFingerprint}
  const js=Buffer.from('const release = '+JSON.stringify(configuration)+'\n'+bootstrapSource)
  for(const [name,bytes,type] of [['bootstrap.html',html,MIME['.html']],['bootstrap.js',js,MIME['.js']]]) {
    meta[name]={hash:hash(bytes),size:bytes.length,type,raw:true,...(name.endsWith('.html')?{document:'bootstrap',policy:bootstrapPolicy}:{})};output(join(dir,name),bytes)
  }
  for(const [name,bytes] of files) {
    let offset=0
    for(const part of meta[name].chunks??[meta[name]]) {
      const data=bytes.subarray(offset,offset+part.size)
      const to=join(dir,'payload',part.hash+'.txt')
      if(!existsSync(to))output(to,data.toString('base64'))
      offset+=part.size
    }
  }
  output(join(dir,'worker.js'),'const release = '+JSON.stringify({...configuration,files:meta})+'\n'+worker)
  require(!existsSync(join(dir,entry)),'受保护入口不应存在于原始静态文件中')
  return {version,scope,entry,files:Object.keys(meta).length}
}
export function stagePages({runtime,editor,output:dest,docsUrl}) {
  require(!existsSync(dest),'输出目录必须不存在')
  const rm=marker(runtime,'runtime'),em=marker(editor,'editor')
  require(JSON.stringify(rm.origins)===JSON.stringify(em.origins)&&rm.buildId===em.buildId,'两个构建必须使用同一来源与双源配置')
  list(runtime);list(editor)
  require(scanPaths([runtime,editor]).length===0,'发布产物扫描失败')
  const escape = s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')
  let docs='',docsHref;if(docsUrl){const u=new URL(docsUrl);require(u.protocol==='https:'&&!u.username&&!u.password,'文档链接必须使用 HTTPS');docsHref=u.href;docs='<li><a href="'+escape(u.href)+'">正式文档</a></li>'}
  const origins=rm.origins, main=join(dest,'main'),trust=join(dest,'trust');mkdirSync(main,{recursive:true});mkdirSync(trust,{recursive:true})
  const trustDirs=readdirSync(join(runtime,'offline-trust'));require(trustDirs.length===1&&/^[a-f0-9]{64}$/.test(trustDirs[0]),'信任页构建目录不合格')
  const trustSource=join(runtime,'offline-trust',trustDirs[0]),tf=new Map();addFiles(tf,trustSource,list(trustSource).filter(n=>n!=='worker.js'))
  const tr=createScope(trust,'trust',tf,origins,'trust.html',{entry:policyOf(runtime,'web-trust.csp')})
  const appDirs=readdirSync(join(runtime,'offline-app'));require(appDirs.length===1&&/^[a-f0-9]{64}$/.test(appDirs[0]),'运行时构建目录不合格')
  const appSource=join(runtime,'offline-app',appDirs[0]),rf=new Map();addFiles(rf,appSource,list(appSource));rf.set('index.html',entryHtml(get(runtime,'index.html'),tr.version))
  if(existsSync(join(runtime,'licenses')))addFiles(rf,runtime,list(runtime).filter(n=>n.startsWith('licenses/')))
  const app=createScope(main,'runtime',rf,origins,'index.html',{entry:policyOf(runtime,'web-shell.csp'),codec:policyOf(runtime,'codec-sandbox.csp')},tr.version,docsHref)
  const ef=new Map();addFiles(ef,editor,editorFiles(editor));ef.set('editor.html',entryHtml(get(editor,'editor.html'),tr.version))
  const ed=createScope(main,'editor',ef,origins,'editor.html',{entry:policyOf(editor,'web-shell.csp'),codec:policyOf(editor,'codec-sandbox.csp')},tr.version,docsHref)
  output(join(main,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale · 织叙</title><h1>Weftale · 织叙</h1><ul><li><a href="'+app.scope+'bootstrap.html">运行时</a></li><li><a href="'+ed.scope+'bootstrap.html">编辑器</a></li>'+docs+'</ul></html>')
  output(join(main,'launcher-worker.js'),readFileSync(new URL('./pages-launcher-worker.js',import.meta.url)))
  output(join(trust,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale 信任源</title><p>独立信任源</p></html>')
  output(join(main,'.nojekyll'),'');output(join(trust,'.nojekyll'),'')
  const result={buildId:rm.buildId,origins,runtime:app,editor:ed,trust:tr};output(join(dest,'versions.json'),JSON.stringify(result,null,2)+'\n');return result
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const arg=name=>process.argv.find(s=>s.startsWith('--'+name+'='))?.slice(name.length+3)
  const out=arg('out');require(out,'须指定 --out=<新目录>');console.log(JSON.stringify(stagePages({runtime:resolve('dist'),editor:resolve('dist-editor'),output:resolve(out),docsUrl:arg('docs-url')}),null,2))
}
