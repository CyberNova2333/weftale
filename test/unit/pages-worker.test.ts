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
class Cache {
  data = new Map<string,Response>()
  async keys() { return [...this.data.keys()].map(url=>({url})) }
  async match(key:string) { return this.data.get(key)?.clone() }
  async put(key:string,response:Response) { this.data.set(key,response.clone()) }
  async delete(key:string) { return this.data.delete(key) }
}
type Listener = (e:any)=>void
function harness(f:ReturnType<typeof fixture>, store=new Map<string,Cache>()) {
  const requests = new Map<string,number>()
  const failures = new Set<string>()
  const corruption = new Set<string>()
  let active=0, maximum=0
  const listeners = new Map<string,Listener>()
  const caches = {
    has:async (name:string)=>store.has(name),
    open:async (name:string)=>{if(!store.has(name))store.set(name,new Cache());return store.get(name)!},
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
  return {requests,failures,corruption,store,message,read,maximum:()=>maximum}
}
async function complete(h:ReturnType<typeof harness>) {
  for(let i=0;i<12;i++)if((await h.message('offline-prepare'))?.ready)return
  throw Error('准备未完成')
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
    h.corruption.clear();await complete(h)
    const cache=h.store.get('weftale-pages:'+scope)!
    await cache.put(scope+'large.bin',new Response('bad'))
    expect((await h.read('large.bin'))?.status).toBe(404)
    expect(await h.message('offline-ready')).toBe(false)
    await complete(h)
    expect(Buffer.from(await (await h.read('large.bin'))!.arrayBuffer())).toEqual(f.whole)
  })
})
