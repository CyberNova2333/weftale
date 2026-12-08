// SPDX-License-Identifier: AGPL-3.0-only
// 将显式 --pages 构建生成的字节收窄为两个裸静态站点；不上传、不改变部署配置。
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scanPaths } from './scan-release.mjs'
import { pagePolicy, renderHomePage, renderBootstrapPage, renderOfflinePage } from './pages-ui.mjs'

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
// 可见初始化页将原始进度节点接入共用外壳；信任页不承载导航或显示偏好。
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
      const label=bar.previousElementSibling,detail=bar.nextElementSibling
      if(label?.localName==='p')slot.querySelector('[data-progress-detail]').append(label)
      if(detail?.localName==='p'&&detail.hasAttribute('data-preparation-detail'))slot.querySelector('[data-progress-detail]').append(detail)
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
function createScope(root,role,files,origins,entry,policies,trustVersion,docsHref,shopHref) {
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
  const bootstrapPolicy=application?pagePolicy({application:true,frameOrigin:origins.trust}):"default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; frame-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'"
  // 文档不依赖 scope：先生成完整字节，再将其摘要追加到应用内容版本；旧 trust 描述符不变。
  const html=Buffer.from(application?renderBootstrapPage({role,policy:bootstrapPolicy,docsUrl:docsHref,shopUrl:shopHref}):'<!doctype html><html lang="zh-CN" data-pages-state="loading"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+bootstrapPolicy+'"><title>Weftale · 织叙</title><body><p>正在准备当前发布版本…</p><script src="bootstrap.js"></script></body></html>')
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
function buildTrustScope(runtime,trustOut) {
  const rm=marker(runtime,'runtime')
  const trustDirs=readdirSync(join(runtime,'offline-trust'));require(trustDirs.length===1&&/^[a-f0-9]{64}$/.test(trustDirs[0]),'信任页构建目录不合格')
  const trustSource=join(runtime,'offline-trust',trustDirs[0])
  const notice='licenses/runtime-dependencies.txt', noticeBytes=get(runtime,notice)
  require(existsSync(join(trustSource,notice))&&get(trustSource,notice).equals(noticeBytes),'三个发行入口必须附相同的第三方许可')
  mkdirSync(trustOut,{recursive:true})
  const tf=new Map();addFiles(tf,trustSource,list(trustSource).filter(n=>n!=='worker.js'))
  const tr=createScope(trustOut,'trust',tf,rm.origins,'trust.html',{entry:policyOf(runtime,'web-trust.csp')})
  output(join(trustOut,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Weftale 信任源</title><p>独立信任源</p></html>')
  output(join(trustOut,'.nojekyll'),'')
  return {rm,tr,notice,noticeBytes}
}
export function stageTrust({runtime,output:dest}) {
  require(!existsSync(dest),'输出目录必须不存在')
  list(runtime)
  require(scanPaths([runtime]).length===0,'发布产物扫描失败')
  const trust=join(dest,'trust')
  const {rm,tr}=buildTrustScope(runtime,trust)
  const result={buildId:rm.buildId,origins:rm.origins,trust:tr}
  output(join(dest,'trust-versions.json'),JSON.stringify(result,null,2)+'\n')
  return result
}
export function stagePages({runtime,editor,output:dest,docsUrl,shopUrl}) {
  require(!existsSync(dest),'输出目录必须不存在')
  const rm=marker(runtime,'runtime'),em=marker(editor,'editor')
  require(JSON.stringify(rm.origins)===JSON.stringify(em.origins)&&rm.buildId===em.buildId,'两个构建必须使用同一来源与双源配置')
  list(runtime);list(editor)
  require(scanPaths([runtime,editor]).length===0,'发布产物扫描失败')
  let docsHref;if(docsUrl){const u=new URL(docsUrl);require(u.protocol==='https:'&&!u.username&&!u.password,'文档链接必须使用 HTTPS');docsHref=u.href}
  let shopHref;if(shopUrl){const u=new URL(shopUrl);require(u.protocol==='https:'&&!u.username&&!u.password,'扩展商店链接必须使用 HTTPS');shopHref=u.href}
  const appDirs=readdirSync(join(runtime,'offline-app'));require(appDirs.length===1&&/^[a-f0-9]{64}$/.test(appDirs[0]),'运行时构建目录不合格')
  const appSource=join(runtime,'offline-app',appDirs[0])
  const origins=rm.origins, main=join(dest,'main'),trust=join(dest,'trust');mkdirSync(main,{recursive:true})
  const {tr,notice,noticeBytes}=buildTrustScope(runtime,trust)
  for(const dir of [appSource,editor]) {
    require(existsSync(join(dir,notice))&&get(dir,notice).equals(noticeBytes),'三个发行入口必须附相同的第三方许可')
  }
  const rf=new Map();addFiles(rf,appSource,list(appSource));rf.set('index.html',entryHtml(get(runtime,'index.html'),tr.version))
  if(existsSync(join(runtime,'licenses')))addFiles(rf,runtime,list(runtime).filter(n=>n.startsWith('licenses/')&&!rf.has(n)))
  const app=createScope(main,'runtime',rf,origins,'index.html',{entry:policyOf(runtime,'web-shell.csp'),codec:policyOf(runtime,'codec-sandbox.csp')},tr.version,docsHref,shopHref)
  const ef=new Map();addFiles(ef,editor,editorFiles(editor));ef.set('editor.html',entryHtml(get(editor,'editor.html'),tr.version))
  const ed=createScope(main,'editor',ef,origins,'editor.html',{entry:policyOf(editor,'web-shell.csp'),codec:policyOf(editor,'codec-sandbox.csp')},tr.version,docsHref,shopHref)
  output(join(main,'index.html'),renderHomePage({runtime:app.scope+'bootstrap.html',editor:ed.scope+'bootstrap.html',docsUrl:docsHref,shopUrl:shopHref}))
  output(join(main,'launcher-worker.js'),'const offlinePage = '+JSON.stringify(renderOfflinePage({docsUrl:docsHref,shopUrl:shopHref}))+'\n'+readFileSync(new URL('./pages-launcher-worker.js',import.meta.url),'utf8'))
  output(join(main,'.nojekyll'),'')
  const result={buildId:rm.buildId,origins,runtime:app,editor:ed,trust:tr};output(join(dest,'versions.json'),JSON.stringify(result,null,2)+'\n');return result
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const arg=name=>process.argv.find(s=>s.startsWith('--'+name+'='))?.slice(name.length+3)
  const out=arg('out');require(out,'须指定 --out=<新目录>')
  const runtimeDir=resolve(arg('runtime')??'dist'),editorDir=resolve(arg('editor')??'dist-editor')
  if(process.argv.includes('--trust-only')) {
    console.log(JSON.stringify(stageTrust({runtime:runtimeDir,output:resolve(out)}),null,2))
  } else {
    console.log(JSON.stringify(stagePages({runtime:runtimeDir,editor:editorDir,output:resolve(out),docsUrl:arg('docs-url'),shopUrl:arg('shop-url')}),null,2))
  }
}
