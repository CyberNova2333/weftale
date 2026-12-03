// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, it, expect } from 'vitest'

const origin = 'https://app.example.test'
const version = 'a'.repeat(64)
const scope = origin + '/offline-app/' + version + '/'
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const bytes = (s: string) => new TextEncoder().encode(s)
const info = (data: Uint8Array) => ({ size: data.length, hash: sha(data) })
const url = (hash: string) => scope + 'payload/' + hash + '.txt'
const fixture = () => {
  const small = bytes('entry fixture')
  const html = bytes('<!doctype html>')
  const js = bytes('// fixture')
  const chunks = Array.from({length: 8}, (_, i) => bytes('part-' + i))
  const whole = Buffer.concat(chunks)
  const files = {
    'index.html': {...info(small),type:'text/html',document:'document',policy:"default-src 'none'"},
    'large.bin': {...info(whole),type:'application/octet-stream',chunks:chunks.map(info)},
    'bootstrap.html': {...info(html),type:'text/html',raw:true,document:'bootstrap'},
    'bootstrap.js': {...info(js),type:'text/javascript',raw:true},
  }
  const network = new Map<string,Uint8Array>([
    [url(sha(small)),bytes(Buffer.from(small).toString('base64'))],
    [scope+'bootstrap.html',html],[scope+'bootstrap.js',js],
    ...chunks.map(x=>[url(sha(x)),bytes(Buffer.from(x).toString('base64'))] as [string,Uint8Array]),
  ])
  return {files,network,whole,chunks}
}
type StorageLimits = { budget?: number; failWrites?: Set<string> }
class Cache {
  sizes = new Map<string, number>()
  beforePut?: (key: string, size: number, previous: number) => void
  data = new Map<string,Response>()
  async keys() { return [...this.data.keys()].map(url=>({url})) }
  async match(key:string) { return this.data.get(key)?.clone() }
  async put(key:string,response:Response) {
    const copy=response.clone(), size=(await response.arrayBuffer()).byteLength
    this.beforePut?.(key,size,this.sizes.get(key)??0)
    this.data.set(key,copy);this.sizes.set(key,size)
  }
  async delete(key:string) { this.sizes.delete(key);return this.data.delete(key) }
}
type Listener = (e:any)=>void
function harness(f:ReturnType<typeof fixture>, store=new Map<string,Cache>(), limits:StorageLimits={}) {
  const requests = new Map<string,number>()
  const failures = new Set<string>()
  const corruption = new Set<string>()
  let active=0, maximum=0, peak=0
  const beforePut=(key:string,size:number,previous:number)=>{
    if(limits.failWrites?.has(key))throw Object.assign(Error('模拟写入失败'),{name:'QuotaExceededError'})
    const next=[...store.values()].reduce((sum,c)=>sum+[...c.sizes.values()].reduce((a,b)=>a+b,0),0)-previous+size
    if(limits.budget!==undefined&&next>limits.budget)throw Object.assign(Error('模拟存储空间不足'),{name:'QuotaExceededError'})
    peak=Math.max(peak,next)
  }
  for(const cache of store.values())cache.beforePut=beforePut
  const listeners = new Map<string,Listener>()
  const caches = {
    has:async (name:string)=>store.has(name),
    open:async (name:string)=>{if(!store.has(name)){const cache=new Cache();cache.beforePut=beforePut;store.set(name,cache)}return store.get(name)!},
    delete:async (name:string)=>store.delete(name),
  }
  async function fetch(key:string) {
    requests.set(key,(requests.get(key)??0)+1)
    active++;maximum=Math.max(maximum,active)
    try {
      await new Promise(r=>setTimeout(r,2))
      if(failures.has(key))throw Error('模拟网络中断')
      const body=f.network.get(key)
      const r=new Response(corruption.has(key)?'corrupt':body?new Uint8Array(body):null,{status:body?200:404})
      Object.defineProperty(r,'url',{value:key})
      return r
    } finally {active--}
  }
  runInNewContext(readFileSync(new URL('../../build/pages-worker.js',import.meta.url),'utf8'),{
    self:{registration:{scope},location:{origin},addEventListener:(name:string,fn:Listener)=>listeners.set(name,fn)},
    release:{origin,scope:scope.slice(origin.length),version,files:f.files},
    caches,fetch,URL,Response,AbortController,TextDecoder,Uint8Array,crypto:webcrypto,
    atob,setTimeout,clearTimeout,Promise,
  })
  async function message(data:string,source=scope+'bootstrap.html') {
    let result:any,waiting:Promise<unknown>|undefined
    listeners.get('message')!({data,source:{url:source},ports:[{postMessage:(x:any)=>{result=x}}],waitUntil:(p:Promise<unknown>)=>{waiting=p}})
    await waiting
    return result
  }
  async function read(name:string) {
    let response:Promise<Response>|Response|undefined
    listeners.get('fetch')!({request:{url:scope+name,method:'GET',mode:'navigate',destination:'document'},respondWith:(r:Promise<Response>|Response)=>{response=r}})
    return await response
  }
  return {requests,failures,corruption,store,message,read,maximum:()=>maximum,peak:()=>peak}
}
async function complete(h:ReturnType<typeof harness>) {
  for(let i=0;i<12;i++)if((await h.message('offline-prepare'))?.ready)return
  throw Error('准备未完成')
}
function twoLargeFiles(shared=false) {
  const f=fixture()
  const first=Array.from({length:4},(_,i)=>new Uint8Array(1024).fill(i+1))
  const second=Array.from({length:4},(_,i)=>shared&&i===0?first[0]!:new Uint8Array(1024).fill(i+11))
  f.chunks=first;f.whole=Buffer.concat(first)
  f.files['large.bin']={...info(f.whole),type:'application/octet-stream',chunks:first.map(info)}
  Object.assign(f.files,{'second.bin':{...info(Buffer.concat(second)),type:'application/octet-stream',chunks:second.map(info)}})
  for(const part of [...first,...second])f.network.set(url(sha(part)),bytes(Buffer.from(part).toString('base64')))
  return {...f,second}
}
describe('静态版本有界准备',()=>{
  it('未就绪拒绝受保护响应；并发合并、失败后重启保留已核验分块',async()=>{
    const f=fixture(),h=harness(f)
    expect(await h.message('offline-ready')).toBe(false)
    expect((await h.read('index.html'))?.status).toBe(404)
    expect(await h.message('offline-prepare',origin+'/unrelated.html')).toBeUndefined()
    expect((await h.read('bootstrap.html'))?.status).toBe(200)
    const bad=url(sha(f.chunks[1]!));h.failures.add(bad)
    const [a,b]=await Promise.all([h.message('offline-prepare'),h.message('offline-prepare')])
    expect(a).toEqual(b);expect(a.failed).toBe(true);expect(a.ready).toBe(false)
    expect(a.error).toEqual({stage:'download',kind:'network',resource:'large.bin'})
    expect(h.maximum()).toBeLessThanOrEqual(4)
    expect(h.requests.get(bad)).toBe(1)
    const good=url(sha(f.chunks[0]!));expect(h.requests.get(good)).toBe(1)
    const resumed=harness(f,h.store)
    await complete(resumed)
    expect(resumed.requests.has(good)).toBe(false)
    expect(resumed.requests.get(bad)).toBe(1)
    expect(await resumed.message('offline-ready')).toBe(true)
    expect((await resumed.read('index.html'))?.headers.get('Content-Security-Policy')).toBe("default-src 'none'")
    expect(Buffer.from(await (await resumed.read('large.bin'))!.arrayBuffer())).toEqual(f.whole)
    expect(resumed.store.has('weftale-pages:'+scope+':parts')).toBe(false)
  })
  it('损坏的下载与缓存不能提交就绪，重试恢复且保留完整原文件摘要',async()=>{
    const f=fixture(),h=harness(f),bad=url(sha(f.chunks[0]!))
    h.corruption.add(bad);const first=await h.message('offline-prepare')
    expect(first.failed).toBe(true);expect(await h.message('offline-ready')).toBe(false)
    expect(first.error).toEqual({stage:'verify',kind:'integrity',resource:'large.bin'})
    h.corruption.clear();await complete(h)
    const cache=h.store.get('weftale-pages:'+scope)!
    await cache.put(scope+'large.bin',new Response('bad'))
    expect((await h.read('large.bin'))?.status).toBe(404)
    expect(await h.message('offline-ready')).toBe(false)
    await complete(h)
    expect(Buffer.from(await (await h.read('large.bin'))!.arrayBuffer())).toEqual(f.whole)
  })
  it('逐文件回收重复分块后，在无法容纳两份完整资源的缓存预算内完成',async()=>{
    const f=twoLargeFiles(),budget=13*1024,h=harness(f,new Map(),{budget})
    await complete(h)
    expect(h.peak()).toBeLessThanOrEqual(budget)
    expect(await h.message('offline-ready')).toBe(true)
    expect(Buffer.from(await (await h.read('large.bin'))!.arrayBuffer())).toEqual(f.whole)
    expect(Buffer.from(await (await h.read('second.bin'))!.arrayBuffer())).toEqual(Buffer.concat(f.second))
  })
  it('完整文件写入失败保留全部分块并报告资源和存储阶段，重试不用重下',async()=>{
    const f=fixture(),failWrites=new Set([scope+'large.bin']),h=harness(f,new Map(),{failWrites})
    let progress:any
    for(let i=0;i<5;i++)progress=await h.message('offline-prepare')
    expect(progress.failed).toBe(true)
    expect(progress.error).toEqual({stage:'store',kind:'quota',resource:'large.bin'})
    expect(progress.ready).toBe(false)
    const parts=h.store.get('weftale-pages:'+scope+':parts')!
    for(const part of f.chunks)expect(await parts.match(url(sha(part)))).toBeDefined()
    const before=new Map(h.requests)
    failWrites.clear();await complete(h)
    for(const part of f.chunks)expect(h.requests.get(url(sha(part)))).toBe(before.get(url(sha(part))))
  })
  it('重启先重验完整文件并回收遗留分块，不动其他版本或业务缓存',async()=>{
    const f=twoLargeFiles(),store=new Map<string,Cache>(),full=new Cache(),parts=new Cache(),other=new Cache()
    await full.put(scope+'large.bin',new Response(f.whole))
    for(const part of [...f.chunks,...f.second])await parts.put(url(sha(part)),new Response(part))
    await other.put(origin+'/business-data',new Response('用户数据'))
    store.set('weftale-pages:'+scope,full);store.set('weftale-pages:'+scope+':parts',parts);store.set('another-version',other)
    const h=harness(f,store,{budget:13*1024})
    await complete(h)
    expect(h.requests.has(url(sha(f.chunks[0]!)))).toBe(false)
    expect(h.requests.has(url(sha(f.second[0]!)))).toBe(false)
    expect(await (await other.match(origin+'/business-data'))!.text()).toBe('用户数据')
    expect(h.store.get('another-version')).toBe(other)
  })
  it('重启发现完整文件损坏时，保留仍可恢复的原分块',async()=>{
    const f=fixture(),store=new Map<string,Cache>(),full=new Cache(),parts=new Cache()
    await full.put(scope+'large.bin',new Response('损坏的完整文件'))
    for(const part of f.chunks)await parts.put(url(sha(part)),new Response(part))
    store.set('weftale-pages:'+scope,full);store.set('weftale-pages:'+scope+':parts',parts)
    const failWrites=new Set([scope+'large.bin']),h=harness(f,store,{failWrites})
    const progress=await h.message('offline-prepare')
    expect(progress.ready).toBe(false)
    expect(await full.match(scope+'large.bin')).toBeUndefined()
    for(const part of f.chunks)expect(await parts.match(url(sha(part)))).toBeDefined()
    failWrites.clear();await complete(h)
    for(const part of f.chunks)expect(h.requests.has(url(sha(part)))).toBe(false)
    expect(Buffer.from(await (await h.read('large.bin'))!.arrayBuffer())).toEqual(f.whole)
  })
  it('共享分块仍被未完成文件依赖时保留，其他重复分块及时回收',async()=>{
    const f=twoLargeFiles(true),failWrites=new Set([scope+'second.bin']),h=harness(f,new Map(),{failWrites})
    let progress:any
    for(let i=0;i<8;i++)progress=await h.message('offline-prepare')
    expect(progress.error).toEqual({stage:'store',kind:'quota',resource:'second.bin'})
    expect(await h.store.get('weftale-pages:'+scope)!.match(scope+'large.bin')).toBeDefined()
    const parts=h.store.get('weftale-pages:'+scope+':parts')!
    expect(await parts.match(url(sha(f.chunks[0]!)))).toBeDefined()
    for(const part of f.chunks.slice(1))expect(await parts.match(url(sha(part)))).toBeUndefined()
    for(const part of f.second)expect(await parts.match(url(sha(part)))).toBeDefined()
    const before=new Map(h.requests);failWrites.clear();await complete(h)
    expect(h.requests).toEqual(before)
    expect(Buffer.from(await (await h.read('second.bin'))!.arrayBuffer())).toEqual(Buffer.concat(f.second))
  })

})
