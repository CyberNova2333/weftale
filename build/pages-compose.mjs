// SPDX-License-Identifier: AGPL-3.0-only
// 只组装经过批准的静态构建产物与中央工具已验证的文档移交产物，不部署。
import { createHash } from 'node:crypto'
import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = (ok, message) => { if (!ok) throw Error(message) }
const LEGACY_TRUST_ORIGINS = new Map([['https://trust.weftale.cbnv.me', 'https://trust-weftale.cbnv.me']])
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const safePath = value => typeof value === 'string' && /^[A-Za-z0-9_./-]+$/.test(value) && value.split('/').every(part=>part&&part!=='.'&&part!=='..')
const regular = path => lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink()
const directory = path => lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink()
const read = (path, max=100*1024*1024) => {
  require(regular(path), '输入不是普通文件')
  require(lstatSync(path).size<=max, '单文件超出组装预算')
  return readFileSync(path)
}
function walk(root) {
  require(directory(root),'输入不是普通目录')
  const result=[]
  function visit(dir, prefix='') {
    for(const part of readdirSync(dir).sort()) {
      const p=join(dir,part), name=prefix+part
      require(safePath(name),'输入路径不合格')
      if(directory(p)) visit(p,name+'/')
      else {require(regular(p),'输入含非普通文件');result.push(name)}
    }
  }
  visit(root)
  return result
}
function sameSet(a,b) {return a.length===b.length && a.every(x=>b.includes(x))}
function sameFile(a,b) {return read(a).equals(read(b))}
function splitScript(path) {
  const value=read(path,4*1024*1024).toString('utf8'), newline=value.indexOf('\n')
  require(newline>0&&value.startsWith('const release = '),'版本脚本缺少构建元数据')
  return [JSON.parse(value.slice('const release = '.length,newline)),value.slice(newline+1)]
}
function verifyScope(dir,side,id,origins,allowLegacyTrust=false) {
  require(hex(id),'版本标识不合格')
  const actualPaths=walk(dir)
  const [release,worker]=splitScript(join(dir,'worker.js'))
  const [config,bootstrap]=splitScript(join(dir,'bootstrap.js'))
  const legacyTrust=allowLegacyTrust?LEGACY_TRUST_ORIGINS.get(origins.trust):undefined
  const scopeOrigins=legacyTrust&&release.trustOrigin===legacyTrust?{shell:origins.shell,trust:legacyTrust}:origins
  const prefix=side==='main'?'/offline-app/':'/offline-trust/'
  const allowedRoles=side==='main'?['runtime','editor']:['trust']
  const role=release.role, entry=role==='runtime'?'index.html':role==='editor'?'editor.html':'trust.html'
  require(allowedRoles.includes(role)&&release.scope===prefix+id+'/'&&release.version===id&&release.origin===(side==='main'?scopeOrigins.shell:scopeOrigins.trust)&&release.entry===entry,'版本归属不符')
  require(release.shellOrigin===scopeOrigins.shell&&release.trustOrigin===scopeOrigins.trust,'版本双源不符')
  require(side==='main'?hex(release.trustVersion):release.trustVersion===undefined,'版本信任源关联不符')
  const {files,...rest}=release
  require(JSON.stringify(config)===JSON.stringify(rest),'引导版本元数据不符')
  require(files&&typeof files==='object'&&!Array.isArray(files)&&Object.hasOwn(files,entry),'版本清单不合格')
  // 新应用的呈现文档显式进入版本内容标识；已发布的旧格式仍按其原始描述符核验。
  const bootstrapDocument=release.bootstrapDocument
  require(bootstrapDocument===undefined||(side==='main'&&hex(bootstrapDocument)&&bootstrapDocument===files['bootstrap.html']?.hash),'引导文档版本摘要不符')
  const meta={...files}
  delete meta['bootstrap.html'];delete meta['bootstrap.js']
  require(digest(JSON.stringify({role,origin:release.origin,entry,meta,origins:scopeOrigins,trustVersion:release.trustVersion,worker:digest(worker),bootstrap:digest(bootstrap),...(bootstrapDocument===undefined?{}:{bootstrapDocument})}))===id,'版本内容标识不符')
  const expected=new Set(['worker.js','bootstrap.js','bootstrap.html'])
  require(files['bootstrap.html']?.raw===true&&files['bootstrap.js']?.raw===true,'引导文件登记不合格')
  for(const [name,value] of Object.entries(files)) {
    require(safePath(name)&&!name.startsWith('payload/')&&name!=='worker.js','版本文件路径不合格')
    require(value&&hex(value.hash)&&Number.isSafeInteger(value.size)&&value.size>=0&&value.size<=64*1024*1024,'版本文件摘要不合格')
    const raw=name==='bootstrap.html'||name==='bootstrap.js'
    require(Boolean(value.raw)===raw,'版本含非引导裸文件')
    // 兼容已经发布的整文件载荷；新版本可有内容寻址分块。
    const chunks=value.chunks
    if(chunks!==undefined) {
      require(!raw&&Array.isArray(chunks)&&chunks.length>=2&&chunks.length<=128&&value.size>512*1024,'版本分块清单不合格')
      require(chunks.every((part,i)=>part&&hex(part.hash)&&Number.isSafeInteger(part.size)&&part.size>0&&part.size<=512*1024&&(i===chunks.length-1||part.size===512*1024)),'版本分块登记不合格')
      require(chunks.reduce((n,part)=>n+part.size,0)===value.size,'分块总长度不符')
    }
    const fileHash=createHash('sha256')
    let length=0
    for(const part of chunks??[value]) {
      const path=raw?name:'payload/'+part.hash+'.txt'
      expected.add(path)
      const bytes=read(join(dir,path))
      const decoded=raw?bytes:Buffer.from(bytes.toString('ascii'),'base64')
      if(!raw) require(decoded.toString('base64')===bytes.toString('ascii'),'版本载荷编码不合格')
      require(decoded.length===part.size&&digest(decoded)===part.hash,'版本分块或文件摘要不符')
      fileHash.update(decoded);length+=decoded.length
    }
    require(length===value.size&&fileHash.digest('hex')===value.hash,'版本文件摘要不符')
  }
  require(sameSet(actualPaths,[...expected]),'版本目录含未登记文件或缺失文件')
  return {role,version:id,scope:release.scope,entry,files:Object.keys(files).length,trustVersion:release.trustVersion}
}
function verifyDocs(stage) {
  const dir=join(stage,'central-docs-transfer','v1')
  require(directory(stage)&&directory(join(stage,'central-docs-transfer'))&&directory(dir),'文档移交目录不合格')
  const manifest=JSON.parse(read(join(dir,'manifest.json'),64*1024).toString('utf8')),entry=manifest.snapshot
  require(manifest.schema===1&&entry?.slug==='weftale'&&entry.storage==='pages'&&/^[a-f0-9]{40}$/.test(entry.commit??'')&&hex(entry.sha256)&&Number.isSafeInteger(entry.bytes)&&entry.bytes>0&&Number.isSafeInteger(entry.sequence)&&entry.sequence>0,'文档移交清单不合格')
  require(entry.asset==='weftale-'+entry.commit+'-'+entry.sha256+'.zip','文档归档标识不符')
  require(sameSet(walk(dir),['manifest.json',entry.asset]),'文档移交目录不符合中央产物边界')
  const zip=read(join(dir,entry.asset))
  require(zip.length===entry.bytes&&digest(zip)===entry.sha256,'文档归档摘要不符')
  return {dir,entry}
}
function copyTree(from,to) {
  mkdirSync(to,{recursive:true})
  for(const name of walk(from)) {
    const src=join(from,name),dst=join(to,name)
    mkdirSync(dirname(dst),{recursive:true})
    if(existsSync(dst)) require(sameFile(src,dst),'不可变版本同名文件冲突')
    else copyFileSync(src,dst,constants.COPYFILE_EXCL)
  }
}
export function composePages({current,previous=[],docsStage,output}) {
  require(!existsSync(output),'输出目录必须不存在')
  require(directory(current),'当前发布目录不合格')
  const currentMeta=JSON.parse(read(join(current,'versions.json'),64*1024).toString('utf8')),origins=currentMeta.origins
  require(origins&&['shell','trust'].every(k=>{try{const u=new URL(origins[k]);return u.protocol==='https:'&&u.origin===origins[k]}catch{return false}})&&origins.shell!==origins.trust,'发布双源不合格')
  const currentIds={main:new Set([currentMeta.runtime?.version,currentMeta.editor?.version].filter(Boolean)),trust:new Set([currentMeta.trust?.version].filter(Boolean))}
  const sources=[current,...previous], scopes={main:new Map(),trust:new Map()}
  for(const source of sources) {
    require(directory(source),'保留产物目录不合格')
    for(const side of ['main','trust']) {
      const base=join(source,side,side==='main'?'offline-app':'offline-trust')
      require(directory(join(source,side))&&directory(base),'版本根目录不合格')
      for(const id of readdirSync(base).sort()) {
        const dir=join(base,id),meta=verifyScope(dir,side,id,origins,!currentIds[side].has(id))
        const prior=scopes[side].get(id)
        if(prior) {
          const files=walk(dir)
          require(sameSet(files,walk(prior.dir))&&files.every(name=>sameFile(join(dir,name),join(prior.dir,name))),'不可变版本同名冲突')
        } else scopes[side].set(id,{dir,meta})
      }
    }
  }
  for(const [role,side] of [['runtime','main'],['editor','main'],['trust','trust']]) {
    const spec=currentMeta[role], item=scopes[side].get(spec?.version)
    require(item&&item.meta.role===role&&item.meta.scope===spec.scope&&item.meta.entry===spec.entry&&item.meta.files===spec.files,'当前版本元数据不符')
    require(directory(join(current,side,spec.scope.slice(1))),'当前版本必须存在于本次产物')
    if(side==='main')require(item.meta.trustVersion===currentMeta.trust.version,'当前应用和信任版本不一致')
  }
  for(const {meta} of scopes.main.values()) require(scopes.trust.has(meta.trustVersion),'保留版本缺少对应信任页')
  const docs=verifyDocs(docsStage)
  const root=dirname(resolve(output));mkdirSync(root,{recursive:true})
  const temp=mkdtempSync(join(root,'.pages-compose-'))
  try {
    for(const side of ['main','trust']) {
      const dest=join(temp,side);mkdirSync(dest)
      const files=side==='main'?['index.html','.nojekyll','launcher-worker.js']:['index.html','.nojekyll']
      for(const file of files) {
        const src=join(current,side,file);require(regular(src),'当前入口缺失');copyFileSync(src,join(dest,file),constants.COPYFILE_EXCL)
      }
      for(const {dir,meta} of scopes[side].values())copyTree(dir,join(dest,meta.scope.slice(1)))
    }
    copyTree(docs.dir,join(temp,'main','central-docs-transfer','v1'))
    const bytes={}
    for(const side of ['main','trust']) {
      const dir=join(temp,side);bytes[side]=walk(dir).reduce((n,name)=>n+lstatSync(join(dir,name)).size,0)
      require(bytes[side]<=900*1024*1024,'保留版本超过本地发布预算；不得自动删除旧版本')
    }
    writeFileSync(join(temp,'versions.json'),JSON.stringify(currentMeta,null,2)+'\n')
    const receipt={versions:currentMeta,retained:{main:[...scopes.main.keys()].sort(),trust:[...scopes.trust.keys()].sort()},docs:docs.entry,bytes}
    writeFileSync(join(temp,'composition.json'),JSON.stringify(receipt,null,2)+'\n')
    require(!existsSync(output),'输出目录已存在')
    renameSync(temp,output)
    return receipt
  } catch(error) {rmSync(temp,{recursive:true,force:true});throw error}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const arg=name=>process.argv.find(s=>s.startsWith('--'+name+'='))?.slice(name.length+3)
  const current=arg('current'),docsStage=arg('docs-stage'),output=arg('out')
  require(current&&docsStage&&output,'须指定 --current、--docs-stage、--out；可重复 --retain-from')
  const previous=process.argv.filter(s=>s.startsWith('--retain-from=')).map(s=>resolve(s.slice('--retain-from='.length)))
  console.log(JSON.stringify(composePages({current:resolve(current),previous,docsStage:resolve(docsStage),output:resolve(output)}),null,2))
}
