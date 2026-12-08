// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { stagePages, type PagesScope } from '../../build/pages-stage.mjs'
import { composePages } from '../../build/pages-compose.mjs'
const id = 'a'.repeat(64)
const notice = 'licenses/runtime-dependencies.txt'
const origins = { shell: 'https://app.example.test', trust: 'https://trust.example.test' }
const shellPolicy = "default-src 'self'; script-src 'self' blob:; frame-src 'self' " + origins.trust
const trustPolicy = "default-src 'self'; script-src 'self'; frame-ancestors " + origins.shell
const codecPolicy = "default-src 'none'; script-src 'sha256-fixture'"
function put(root: string, name: string, value: string) { const p = join(root, name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, value) }
function fixtures(root: string) {
  const runtime = join(root, 'runtime'), editor = join(root, 'editor')
  for (const [dir, target] of [[runtime, 'runtime'], [editor, 'editor']] as const) {
    put(dir, 'pages-build.json', JSON.stringify({ target, origins }))
    put(dir, 'rpm.json', JSON.stringify({ buildChannel: 'release', buildId: 'fixture', manifestHash: 'sha256:fixture' }))
    put(dir, 'web-shell.csp', shellPolicy); put(dir, 'web-trust.csp', trustPolicy); put(dir, 'codec-sandbox.csp', codecPolicy)
  }
  for (const dir of [runtime, editor, join(runtime,'offline-app',id), join(runtime,'offline-trust',id)]) put(dir,notice,'third-party license fixture')
  put(runtime, 'index.html', '<html><head><base href="./offline-app/'+id+'/" data-offline-trust="'+id+'"></head><body></body></html>')
  put(runtime, 'offline-app/'+id+'/assets/main.js', 'export const value = 1;')
  put(runtime, 'offline-app/'+id+'/rpm.json', '{}')
  put(runtime, 'offline-app/'+id+'/codec-sandbox.html', '<html><head></head><body></body></html>')
  put(runtime, 'offline-trust/'+id+'/trust.html', '<html><head></head><body></body></html>')
  put(runtime, 'offline-trust/'+id+'/assets/trust.js', 'export const value = 2;')
  put(runtime, 'offline-trust/'+id+'/worker.js', '// legacy worker')
  put(editor, 'editor.html', '<html><head></head><body></body></html>')
  put(editor, 'assets/editor.js', 'export const value = 3;')
  put(editor, 'assets/trust-only.js', 'export const value = 4;')
  put(editor, 'codec-sandbox.html', '<html><head></head><body></body></html>')
  put(editor, '.vite/manifest.json', JSON.stringify({'editor.html': {file: 'assets/editor.js'}, 'trust.html': {file: 'assets/trust-only.js'}}))
  return {runtime,editor}
}
function metadata(dir: string, scope: PagesScope) {
  const worker = readFileSync(join(dir, scope.scope, 'worker.js'), 'utf8')
  return JSON.parse(worker.split('\n')[0]!.slice('const release = '.length)) as { bootstrapDocument?: string; files: Record<string, { hash: string; size: number; raw?: boolean; chunks?: {hash:string;size:number}[]; policy?: string; document?: string }> }
}
function inspect(dir: string, scope: PagesScope) {
  const at = join(dir, scope.scope), meta = metadata(dir, scope)
  expect(existsSync(join(at, scope.entry))).toBe(false)
  expect(readdirSync(at).sort()).toEqual(['bootstrap.html', 'bootstrap.js', 'payload', 'worker.js'])
  for (const [name, file] of Object.entries(meta.files)) {
    const bytes = file.raw ? readFileSync(join(at,name)) : Buffer.concat((file.chunks ?? [file]).map(part => {
      const decoded=Buffer.from(readFileSync(join(at,'payload',part.hash+'.txt'),'utf8'),'base64')
      expect(decoded.length).toBe(part.size)
      expect(createHash('sha256').update(decoded).digest('hex')).toBe(part.hash)
      return decoded
    }))
    expect(bytes.length).toBe(file.size)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.hash)
  }
  return meta.files
}
describe('裸静态发布组装', () => {
  it('分离三种版本作用域，只公开引导页、Worker 与校验载荷；保留三类文档各自策略', () => {
    const root=mkdtempSync(join(tmpdir(),'weftale-pages-stage-'))
    try {
      const f=fixtures(root), output=join(root,'release'), result=stagePages({...f,output})
      expect(existsSync(join(output,'main','launcher-worker.js'))).toBe(true)
      expect(existsSync(join(output,'trust','launcher-worker.js'))).toBe(false)
      const runtime=inspect(join(output,'main'),result.runtime),editor=inspect(join(output,'main'),result.editor),trust=inspect(join(output,'trust'),result.trust)
      for (const files of [runtime, editor, trust]) expect(files[notice]?.hash).toBe(createHash('sha256').update('third-party license fixture').digest('hex'))
      expect(runtime['index.html']?.policy).toBe(shellPolicy)
      expect(runtime['codec-sandbox.html']?.policy).toBe(codecPolicy)
      expect(editor['editor.html']?.document).toBe('document')
      expect(editor['assets/trust-only.js']).toBeUndefined()
      expect(trust['trust.html']?.policy).toBe(trustPolicy)
      expect(trust['trust.html']?.document).toBe('iframe')
      expect(stagePages({...f,output:join(root,'repeat')})).toEqual(result)
      put(f.runtime,'offline-trust/'+id+'/assets/trust.js','export const value = 5;')
      const next=stagePages({...f,output:join(root,'next')})
      expect(next.trust.version).not.toBe(result.trust.version)
      expect(next.runtime.version).not.toBe(result.runtime.version)
      expect(next.editor.version).not.toBe(result.editor.version)
      expect(() => stagePages({...f,output})).toThrow('输出目录必须不存在')
      put(f.runtime,'offline-trust/'+id+'/'+notice,'changed license fixture')
      expect(() => stagePages({...f,output:join(root,'bad-notice')})).toThrow('三个发行入口必须附相同的第三方许可')
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
  it('引导文档进入应用内容标识，样式受精确策略授权且不改变信任版本', () => {
    const root=mkdtempSync(join(tmpdir(),'weftale-pages-presentation-'))
    try {
      const f=fixtures(root),a=join(root,'a'),b=join(root,'b')
      const first=stagePages({...f,output:a,docsUrl:'https://docs.example.test/first/'}),second=stagePages({...f,output:b,docsUrl:'https://docs.example.test/second/'})
      expect(first.runtime.version).not.toBe(second.runtime.version)
      expect(first.editor.version).not.toBe(second.editor.version)
      expect(first.trust).toEqual(second.trust)
      const trust=metadata(join(a,'trust'),first.trust)
      expect(trust.bootstrapDocument).toBeUndefined()
      expect(readFileSync(join(a,'trust',first.trust.scope,'bootstrap.html'))).toEqual(readFileSync(join(b,'trust',second.trust.scope,'bootstrap.html')))
      for(const scope of [first.runtime,first.editor]) {
        const meta=metadata(join(a,'main'),scope),html=readFileSync(join(a,'main',scope.scope,'bootstrap.html'),'utf8')
        expect(meta.bootstrapDocument).toBe(createHash('sha256').update(html).digest('hex'))
        const style=html.match(/<style>([\s\S]*?)<\/style>/)?.[1]
        expect(style).toBeDefined()
        expect(meta.files['bootstrap.html']?.policy).toContain("style-src 'sha256-"+createHash('sha256').update(style!).digest('base64')+"'")
        expect(meta.files['bootstrap.html']?.policy).not.toContain('unsafe-inline')
        expect(html).not.toMatch(/@font-face|@import|<link[^>]+stylesheet/)
      }
      const code=(dir:string,scope:PagesScope)=>readFileSync(join(dir,'main',scope.scope,'bootstrap.js'),'utf8').split('\n').slice(1).join('\n')
      expect(code(a,first.runtime)).toBe(code(b,second.runtime))
      const withShop=stagePages({...f,output:join(root,'with-shop'),docsUrl:'https://docs.example.test/first/',shopUrl:'https://shop.example.test/'})
      const homeHtml=readFileSync(join(root,'with-shop','main','index.html'),'utf8')
      expect(homeHtml).toContain('进入扩展商店')
      expect(homeHtml).toContain('https://shop.example.test/')
      expect(homeHtml).toContain('entry-workspaces--3')
      expect(homeHtml).toContain('data-entry-dropdown')
      expect(homeHtml).toContain('data-entry-dropdown-trigger')
      expect(homeHtml).toContain('entry-dropdown-menu')
      expect(homeHtml).toContain('entry-dropdown-item" href="' + withShop.editor.scope + 'bootstrap.html"')
      expect(homeHtml).toContain('id="experience"')
      expect(homeHtml).toContain('进入编辑环境，查看创作界面与项目工作区。')
      expect(withShop.runtime.version).not.toBe(first.runtime.version)
      expect(withShop.editor.version).not.toBe(first.editor.version)
      expect(withShop.trust).toEqual(first.trust)
      expect(()=>stagePages({...f,output:join(root,'bad-shop-http'),shopUrl:'http://shop.example.test/'})).toThrow('扩展商店链接必须使用 HTTPS')
      expect(()=>stagePages({...f,output:join(root,'bad-shop-cred'),shopUrl:'https://user@shop.example.test/'})).toThrow('扩展商店链接必须使用 HTTPS')
    } finally {rmSync(root,{recursive:true,force:true})}
  })
  it('同时改写引导字节与文件摘要也不能在原应用作用域覆盖外观', () => {
    const root=mkdtempSync(join(tmpdir(),'weftale-pages-presentation-integrity-'))
    try {
      const f=fixtures(root),current=join(root,'current'),result=stagePages({...f,output:current}),docs=join(root,'docs')
      const payload='verified documentation fixture',sha256=createHash('sha256').update(payload).digest('hex'),commit='d'.repeat(40),asset='weftale-'+commit+'-'+sha256+'.zip'
      put(docs,'central-docs-transfer/v1/'+asset,payload)
      put(docs,'central-docs-transfer/v1/manifest.json',JSON.stringify({schema:1,snapshot:{slug:'weftale',storage:'pages',commit,sequence:1,sha256,bytes:Buffer.byteLength(payload),asset}}))
      const dir=join(current,'main',result.runtime.scope),html=readFileSync(join(dir,'bootstrap.html'),'utf8')+'\n<!-- 呈现变更 -->\n'
      writeFileSync(join(dir,'bootstrap.html'),html)
      const workerText=readFileSync(join(dir,'worker.js'),'utf8'),workerBreak=workerText.indexOf('\n'),release=JSON.parse(workerText.slice('const release = '.length,workerBreak))
      const hash=createHash('sha256').update(html).digest('hex')
      release.files['bootstrap.html'].hash=hash;release.files['bootstrap.html'].size=Buffer.byteLength(html)
      const writeWorker=()=>writeFileSync(join(dir,'worker.js'),'const release = '+JSON.stringify(release)+workerText.slice(workerBreak))
      writeWorker()
      expect(()=>composePages({current,docsStage:docs,output:join(root,'replaced-file')})).toThrow('引导文档版本摘要不符')
      release.bootstrapDocument=hash;writeWorker()
      const bootstrapText=readFileSync(join(dir,'bootstrap.js'),'utf8'),bootstrapBreak=bootstrapText.indexOf('\n'),config=JSON.parse(bootstrapText.slice('const release = '.length,bootstrapBreak))
      config.bootstrapDocument=hash
      writeFileSync(join(dir,'bootstrap.js'),'const release = '+JSON.stringify(config)+bootstrapText.slice(bootstrapBreak))
      expect(()=>composePages({current,docsStage:docs,output:join(root,'replaced-descriptor')})).toThrow('版本内容标识不符')
    } finally {rmSync(root,{recursive:true,force:true})}
  })
  it('拒绝不同构建来源、调试构建和未登记的文档', () => {
    const root=mkdtempSync(join(tmpdir(),'weftale-pages-stage-'))
    try {
      const f=fixtures(root)
      put(f.editor,'rpm.json',JSON.stringify({buildChannel:'debug',buildId:'fixture',manifestHash:'x'}))
      expect(()=>stagePages({...f,output:join(root,'bad')})).toThrow('release 构建')
      put(f.editor,'rpm.json',JSON.stringify({buildChannel:'release',buildId:'another',manifestHash:'x'}))
      expect(()=>stagePages({...f,output:join(root,'bad2')})).toThrow('同一来源')
      put(f.editor,'rpm.json',JSON.stringify({buildChannel:'release',buildId:'fixture',manifestHash:'x'}))
      put(f.runtime,'offline-app/'+id+'/unknown.html','<html>fixture</html>')
      expect(()=>stagePages({...f,output:join(root,'bad3')})).toThrow('未登记的 HTML')
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
})

describe('统一发布产物组装', () => {
  it('保留旧版双源作用域并合成经中央工具验证的文档移交，不覆盖根入口', () => {
    const root=mkdtempSync(join(tmpdir(),'weftale-pages-compose-'))
    try {
      const f=fixtures(root),old=join(root,'old'),current=join(root,'current'),docs=join(root,'docs')
      const first=stagePages({...f,output:old})
      put(f.runtime,'offline-trust/'+id+'/assets/trust.js','export const value = 6;')
      const large='a'.repeat(512*1024)+'b'.repeat(512*1024)+'end'
      put(f.runtime,'offline-trust/'+id+'/assets/large.txt',large)
      const second=stagePages({...f,output:current})
      const payload='central verified archive fixture'
      const sha256=createHash('sha256').update(payload).digest('hex'),commit='b'.repeat(40),asset='weftale-'+commit+'-'+sha256+'.zip'
      put(docs,'central-docs-transfer/v1/'+asset,payload)
      put(docs,'central-docs-transfer/v1/manifest.json',JSON.stringify({schema:1,snapshot:{slug:'weftale',storage:'pages',commit,sequence:7,sha256,bytes:Buffer.byteLength(payload),asset}}))
      const out=join(root,'composed'),receipt=composePages({current,previous:[old],docsStage:docs,output:out})
      expect(receipt.retained.main).toHaveLength(4);expect(receipt.retained.trust).toHaveLength(2)
      const parts=metadata(join(current,'trust'),second.trust).files['assets/large.txt']!.chunks!
      expect(parts.map(x=>x.size)).toEqual([512*1024,512*1024,3])
      expect(existsSync(join(current,'trust',second.trust.scope,'payload',createHash('sha256').update(large).digest('hex')+'.txt'))).toBe(false)
      const partPath=join(current,'trust',second.trust.scope,'payload',parts[0]!.hash+'.txt')
      const partBytes=readFileSync(partPath)
      writeFileSync(partPath,Buffer.from('invalid').toString('base64'))
      expect(()=>composePages({current,docsStage:docs,output:join(root,'corrupt-part')})).toThrow('版本分块或文件摘要不符')
      expect(existsSync(join(root,'corrupt-part'))).toBe(false)
      writeFileSync(partPath,partBytes)

      for(const [dir,scope] of [['main',first.runtime],['main',first.editor],['trust',first.trust],['main',second.runtime],['main',second.editor],['trust',second.trust]] as const)inspect(join(out,dir),scope)
      expect(readFileSync(join(out,'main','index.html'))).toEqual(readFileSync(join(current,'main','index.html')))
      expect(readFileSync(join(out,'main','central-docs-transfer/v1',asset),'utf8')).toBe(payload)
      expect(existsSync(join(out,'trust','central-docs-transfer'))).toBe(false)
      expect(receipt.docs.sequence).toBe(7)
      // 文档独立更新时只替换获准的移交目录，不重新选择或删除已发布应用版本。
      const nextDocs=join(root,'next-docs'),nextPayload='next central archive fixture'
      const nextHash=createHash('sha256').update(nextPayload).digest('hex'),nextCommit='c'.repeat(40),nextAsset='weftale-'+nextCommit+'-'+nextHash+'.zip'
      put(nextDocs,'central-docs-transfer/v1/'+nextAsset,nextPayload)
      put(nextDocs,'central-docs-transfer/v1/manifest.json',JSON.stringify({schema:1,snapshot:{slug:'weftale',storage:'pages',commit:nextCommit,sequence:8,sha256:nextHash,bytes:Buffer.byteLength(nextPayload),asset:nextAsset}}))
      const refreshed=join(root,'refreshed'),refreshReceipt=composePages({current:out,docsStage:nextDocs,output:refreshed})
      expect(refreshReceipt.retained).toEqual(receipt.retained);expect(refreshReceipt.docs.sequence).toBe(8)
      expect(readFileSync(join(refreshed,'main','index.html'))).toEqual(readFileSync(join(out,'main','index.html')))
      expect(readFileSync(join(refreshed,'main',second.runtime.scope,'worker.js'))).toEqual(readFileSync(join(out,'main',second.runtime.scope,'worker.js')))
      expect(existsSync(join(refreshed,'main','central-docs-transfer/v1',asset))).toBe(false)
      expect(()=>composePages({current,previous:[old],docsStage:docs,output:out})).toThrow('输出目录必须不存在')
      put(old,'main'+first.runtime.scope+'index.html','unexpected raw entry')
      const bad=join(root,'bad')
      expect(()=>composePages({current,previous:[old],docsStage:docs,output:bad})).toThrow('版本目录含未登记文件')
      expect(existsSync(bad)).toBe(false)
      put(docs,'central-docs-transfer/v1/'+asset,'corrupt')
      expect(()=>composePages({current,docsStage:docs,output:bad})).toThrow('文档归档摘要不符')
      expect(existsSync(bad)).toBe(false)
    } finally {rmSync(root,{recursive:true,force:true})}
  })
})
