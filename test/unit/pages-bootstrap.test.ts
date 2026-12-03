// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const origin = 'https://trust.example.test'
const scope = origin + '/offline-trust/' + 'a'.repeat(64) + '/'
const progress = { verified: 100, total: 100, files: 1, totalFiles: 2, ready: false, phase: 'assemble' }
type Element = { tag: string; textContent: string; hidden: boolean; max?: number; value?: number; setAttribute: () => void; addEventListener: () => void }
function harness(updates?: unknown[]) {
  const nodes: Element[] = [], messages: any[] = []
  const document = {
    documentElement: { dataset: {} as Record<string,string> },
    createElement: (tag: string): Element => ({ tag, textContent: '', hidden: false, setAttribute() {}, addEventListener() {} }),
    body: { append: (...added: Element[]) => nodes.push(...added) },
  }
  let finish!: () => void, count = 0
  const done = new Promise<void>(resolve => { finish = resolve })
  const parent = { postMessage(data: any) {
    messages.push(data)
    if (data.type === 'weftale-pages-ready' || data.type === 'weftale-pages-unavailable') finish()
  } }
  class Channel {
    port1 = { onmessage: null as null | ((event: {data: unknown}) => void), close() {} }
    port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({data}) }
  }
  const active = { state: 'activated', scriptURL: scope + 'worker.js', postMessage(_data: unknown, ports: Channel['port2'][]) {
    ports[0]!.postMessage(updates?.[count++])
  } }
  const context = {
    document, window: { parent }, location: { origin, href: scope + 'bootstrap.html' },
    release: { origin, scope: scope.slice(origin.length), version: 'a'.repeat(64), role: 'trust', shellOrigin: 'https://app.example.test' },
    navigator: { serviceWorker: { getRegistration: () => updates ? Promise.resolve({scope,active}) : new Promise(() => {}) } },
    isSecureContext: true, MessageChannel: Channel, AbortController, URL, setTimeout, clearTimeout,
  }
  const api = runInNewContext(readFileSync(new URL('../../build/pages-bootstrap.js',import.meta.url),'utf8') + '\n;({ validProgress, showProgress })', context) as { validProgress(value: unknown): boolean; showProgress(side: string, value: unknown): void }
  return { ...api, nodes, messages, document, done, count: () => count }
}
describe('准备页进度与故障提示',()=>{
  it('字节齐全但文件未就绪时明确表示组装阶段，不显示准备完成',()=>{
    const h=harness()
    expect(h.validProgress(progress)).toBe(true)
    h.showProgress('trust',progress)
    expect(h.nodes.find((e:Element)=>e.tag==='progress')?.value).toBe(100)
    expect(h.nodes[0]!.textContent).toContain('文件 1 / 2')
    expect(h.nodes[0]!.textContent).toContain('校验并组装完整文件')
    expect(h.nodes[0]!.textContent).not.toContain('准备完成')
    expect(h.document.documentElement.dataset.pagesState).toBe('preparing')
  })
  it('存储配额失败显示阶段和相对资源，立即提供重试而不宣称就绪',async()=>{
    const h=harness([{...progress,failed:true,error:{stage:'store',kind:'quota',resource:'assets/font.otf'}}])
    await h.done
    expect(h.count()).toBe(1)
    expect(h.document.documentElement.dataset.pagesState).toBe('unavailable')
    const text=h.nodes.map((e:Element)=>e.textContent).join('\n')
    expect(text).toContain('浏览器报告存储空间不足')
    expect(text).toContain('写入版本缓存')
    expect(text).toContain('assets/font.otf')
    expect(text).toContain('检查此站点的存储权限')
    expect(text).toContain('重新准备')
    expect(h.messages.map(x=>x.type)).toEqual(['weftale-pages-progress','weftale-pages-unavailable'])
  })
  it('只有所有字节和文件都完成的进度才中继就绪',async()=>{
    const h=harness([{...progress,files:2,ready:true,phase:'ready'}])
    await h.done
    expect(h.document.documentElement.dataset.pagesState).toBe('ready')
    expect(h.messages.map(x=>x.type)).toEqual(['weftale-pages-progress','weftale-pages-ready'])
    expect(h.validProgress({...progress,ready:true})).toBe(false)
    expect(h.validProgress({...progress,files:2,ready:true,failed:true})).toBe(false)
  })
  it('拒绝不受控阶段、错误类别、绝对地址和越界资源，保留旧版进度兼容',()=>{
    const h=harness(),error={stage:'store',kind:'quota',resource:'assets/font.otf'}
    expect(h.validProgress({...progress,failed:true,error})).toBe(true)
    expect(h.validProgress({...progress,phase:undefined})).toBe(true)
    for(const resource of ['https://private.example/a','../secret','/absolute','a\\\\b','a\nfile','a'.repeat(241)]){
      expect(h.validProgress({...progress,failed:true,error:{...error,resource}})).toBe(false)
    }
    expect(h.validProgress({...progress,failed:true,error:{...error,kind:'arbitrary'}})).toBe(false)
    expect(h.validProgress({...progress,failed:true,error:{...error,stage:'ready'}})).toBe(false)
    expect(h.validProgress({...progress,phase:'__proto__'})).toBe(false)
    expect(h.validProgress({...progress,failed:false,error})).toBe(false)
  })
})
