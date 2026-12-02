// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { stagePages, type PagesScope } from '../../build/pages-stage.mjs'
import { composePages } from '../../build/pages-compose.mjs'
const id = 'a'.repeat(64)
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
  return JSON.parse(worker.split('\n')[0]!.slice('const release = '.length)) as { files: Record<string, { hash: string; size: number; raw?: boolean; chunks?: {hash:string;size:number}[]; policy?: string; document?: string }> }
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
    } finally { rmSync(root,{recursive:true,force:true}) }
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
