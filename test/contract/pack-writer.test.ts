// 产物写出（设计文稿附录 D Q48，doc-v1.35.0）：公共状态机、Tauri 路由适配与网页真实 OPFS。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { managedPackWriter } from '../../src/host/shared/pack-writer'
import { createOpfsPack, listOpfsPacks, OPFS_UNFINISHED_TTL_MS } from '../../src/host/web/pack-writer'
import { createTauriPack } from '../../src/host/tauri/pack-writer'
import { createWebHost } from '../../src/host/web/backend'
import { createTauriHost } from '../../src/host/tauri/backend'
import { fromBase64 } from '../../src/shared/bytes'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { ImplSlot } from '../../src/shared/slots'
import type { Emitter } from '../../src/core/translate'
import { startKernel } from '../helpers/kernel-harness'
import { baseManifest, makeUnit } from '../helpers/packs'

afterEach(() => vi.unstubAllGlobals())
const source: DirectorySource = { list: async () => [], read: async () => new Uint8Array() }

describe('产物写出生命周期', () => {
  it('按调用顺序串行写出并复制输入；提交后取消不会删除产物', async () => {
    const calls: string[] = []
    const bytes = new Uint8Array([1])
    const writer = managedPackWriter({
      async put(path, input) { await Promise.resolve(); expect(input[0]).toBe(1); calls.push(path) },
      async commit() { calls.push('commit'); return source },
      async abort() { calls.push('abort') },
    })
    const pending = writer.put('file', bytes)
    bytes[0] = 2
    const committed = writer.commit()
    await pending
    expect(await committed).toBe(source)
    await writer.abort()
    await expect(writer.put('late', bytes)).rejects.toThrow('已结束')
    await expect(writer.commit()).rejects.toThrow('已结束')
    expect(calls).toEqual(['file', 'commit'])
  })
  it('写出失败会清理暂存并拒绝排队的后续提交', async () => {
    const abort = vi.fn(async () => {})
    const commit = vi.fn(async () => source)
    const writer = managedPackWriter({ put: async () => { throw new Error('写入失败') }, commit, abort })
    const pending = writer.put('file', new Uint8Array())
    const committed = writer.commit()
    await expect(pending).rejects.toThrow('写入失败')
    await expect(committed).rejects.toThrow('已结束')
    await writer.abort()
    expect(abort).toHaveBeenCalledTimes(1)
    expect(commit).not.toHaveBeenCalled()
  })
  it('清理失败会报告两项错误，并允许显式重试清理', async () => {
    const abort = vi.fn().mockRejectedValueOnce(new Error('清理失败')).mockResolvedValue(undefined)
    const writer = managedPackWriter({ put: async () => { throw new Error('写入失败') }, commit: async () => source, abort })
    await expect(writer.put('file', new Uint8Array())).rejects.toThrow('暂存清理也未成功')
    await writer.abort()
    expect(abort).toHaveBeenCalledTimes(2)
  })
  it('拒绝越界与 URL 路径且不调用底层写入', async () => {
    for (const path of ['../file', '/file', 'a//b', 'a/./b', 'a\\b', 'a\0b', 'https://example.invalid/a', 'C:/file']) {
      const put = vi.fn(async () => {})
      const abort = vi.fn(async () => {})
      const writer = managedPackWriter({ put, commit: async () => source, abort })
      await expect(writer.put(path, new Uint8Array())).rejects.toThrow('包内相对路径')
      expect(put).not.toHaveBeenCalled()
      expect(abort).toHaveBeenCalledOnce()
    }
  })
  it('打开期按单元包上限累计：超过 256 MiB 的单个文件、超过 100,000 个文件即拒绝并清理（TBD 15）', async () => {
    const put = vi.fn(async () => {})
    const abort = vi.fn(async () => {})
    const big = managedPackWriter({ put, commit: async () => source, abort })
    await expect(big.put('file', new Uint8Array(256 * 1024 * 1024 + 1))).rejects.toThrow('单个文件超出上限')
    expect(put).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledOnce()
    const many = managedPackWriter({ put, commit: async () => source, abort: async () => {} })
    const empty = new Uint8Array()
    await Promise.all(Array.from({ length: 100_000 }, (_, i) => many.put(`f/${i}`, empty)))
    await expect(many.put('one-more', empty)).rejects.toThrow('文件数超出上限')
    expect(put).toHaveBeenCalledTimes(100_000)
  })
  it('取消保持幂等，提交失败也会清理', async () => {
    const abort = vi.fn(async () => {})
    const driver = { put: async () => {}, commit: async (): Promise<DirectorySource> => { throw new Error('提交失败') }, abort }
    const writer = managedPackWriter(driver)
    await expect(writer.commit()).rejects.toThrow('提交失败')
    await writer.abort()
    await writer.abort()
    expect(abort).toHaveBeenCalledOnce()
    const cancelled = managedPackWriter(driver)
    await cancelled.abort()
    await expect(cancelled.put('file', new Uint8Array())).rejects.toThrow('已结束')
  })
})

describe('Tauri 产物写出适配', () => {
  it('只传随机句柄和相对路径，编码二进制并返回可读来源', async () => {
    const bytes = Uint8Array.from({ length: 70001 }, (_, index) => index % 256)
    const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
      if (command === 'host.packs.create') return 'pending'
      if (command === 'host.packs.put') {
        expect(args.handle).toBe('pending')
        expect(args.path).toBe('assets/demo/item.bin')
        expect(fromBase64(args.bytes as string)).toEqual(bytes)
        return null
      }
      if (command === 'host.packs.commit') return { handle: 'published', name: 'output', form: 'directory' }
      expect(args.handle).toBe('published')
      if (command === 'host.packs.files') return [{ path: 'assets/demo/item.bin', size: 3 }]
      if (command === 'host.packs.read') return { size: 3, bytes: 'AAEC' }
      throw new Error('不应调用其他路由')
    })
    vi.stubGlobal('__ADV_HOST_INVOKE__', invoke)
    const writer = await createTauriHost('tauri-desktop').createPack!()
    await writer.put('assets/demo/item.bin', bytes)
    const result = await writer.commit()
    expect(await result.list()).toEqual([{ path: 'assets/demo/item.bin', size: 3 }])
    expect(await result.read('assets/demo/item.bin')).toEqual(new Uint8Array([0, 1, 2]))
    await writer.abort()
    expect(invoke.mock.calls.map(call => call[0])).not.toContain('host.packs.abort')
  })
  it('路由失败后请求清理本次句柄', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'host.packs.create') return 'pending'
      if (command === 'host.packs.put') throw new Error('磁盘写入失败')
      return null
    })
    vi.stubGlobal('__ADV_HOST_INVOKE__', invoke)
    const writer = await createTauriPack()
    await expect(writer.put('file', new Uint8Array())).rejects.toThrow('磁盘写入失败')
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['host.packs.create', 'host.packs.put', 'host.packs.abort'])
  })
})

// 从宿主实际提供的方法判断写出用例是否适用，无痕等会话还可能拒绝打开目录。
const writable = typeof globalThis.navigator?.storage?.getDirectory === 'function'
  && typeof globalThis.navigator?.locks?.request === 'function'
  && typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function'
const opfs = writable
  && await navigator.storage.getDirectory().then(() => true, () => false)

describe('网页宿主的写出入口', () => {
  it('当前网页宿主按实际写入能力提供入口，原生宿主使用自己的写出接口', () => {
    expect(createWebHost().createPack).toBeTypeOf(writable ? 'function' : 'undefined')
    expect(createTauriHost('tauri-desktop').createPack).toBeTypeOf('function')
  })

  it('只有目录、锁和可写文件句柄都可用时才提供写出', () => {
    vi.stubGlobal('FileSystemFileHandle', class { createWritable() {} })
    vi.stubGlobal('navigator', { storage: {}, locks: { request: vi.fn() } })
    expect(createWebHost().createPack).toBeUndefined()
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn() }, locks: {} })
    expect(createWebHost().createPack).toBeUndefined()
    vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn() }, locks: { request: vi.fn() } })
    expect(createWebHost().createPack).toBeTypeOf('function')
  })

  it('只能读取目录时，翻译明确报告不支持，列举既有产物仍可用', async () => {
    const file = { getFile: async () => new Blob([Uint8Array.of(42)]) }
    const pack = {
      kind: 'directory',
      getFileHandle: async () => ({ getFile: async () => new Blob(['1']) }),
      getDirectoryHandle: async () => ({ getFileHandle: async () => file }),
    }
    const directory = { getDirectoryHandle: vi.fn(async () => new Map([['saved-pack', pack]])) }
    const getDirectory = vi.fn(async () => directory)
    vi.stubGlobal('navigator', { storage: { getDirectory }, locks: { request: vi.fn() } })
    vi.stubGlobal('FileSystemFileHandle', class {})
    const host = createWebHost()
    expect(host.createPack).toBeUndefined()
    const kernel = await startKernel({ host, translate: true })
    try {
      const emitters = kernel.root.get('translate:emitter@1') as ImplSlot<Emitter>
      await expect(emitters.get('directory')!.emit({})).rejects.toThrow('当前宿主不支持写出产物')
      await expect(createOpfsPack()).rejects.toThrow('当前宿主不支持写出产物')
      expect(getDirectory).not.toHaveBeenCalled()
      const packs = await listOpfsPacks()
      expect(packs.map(item => item.name)).toEqual(['saved-pack'])
      expect(await packs[0]!.source.read('item.bin')).toEqual(Uint8Array.of(42))
      expect(directory.getDirectoryHandle).toHaveBeenCalledWith('adv-packs')
    } finally {
      await kernel.dispose()
    }
  })

  it('created.write 失败或锁请求异常时会中止可写流、移除临时目录且不阻塞后续写出', async () => {
    const abortCreated = vi.fn(async () => {})
    const removeEntry = vi.fn(async () => {})
    const subDir = {
      getFileHandle: vi.fn(async () => ({
        createWritable: async () => ({
          write: async () => { throw new Error('磁盘已满') },
          close: async () => {},
          abort: abortCreated,
        }),
      })),
    }
    const home = {
      getDirectoryHandle: vi.fn(async (_name: string, opts?: { create?: boolean }) => {
        if (!opts?.create) throw new DOMException('missing', 'NotFoundError')
        return subDir
      }),
      removeEntry,
    }
    const rootDir = { getDirectoryHandle: vi.fn(async () => home) }
    vi.stubGlobal('FileSystemFileHandle', class { createWritable() {} })

    let lockReject = false
    const lockMock = vi.fn((_name: string, cb: () => Promise<unknown>) => {
      if (_name.startsWith('adv:opfs-pack:') && lockReject) {
        return Promise.reject(new Error('锁服务异常'))
      }
      return cb()
    })
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => rootDir }, locks: { request: lockMock } })

    lockReject = true
    await expect(createOpfsPack(rootDir as unknown as FileSystemDirectoryHandle)).rejects.toThrow('锁服务异常')

    lockReject = false
    await expect(createOpfsPack(rootDir as unknown as FileSystemDirectoryHandle)).rejects.toThrow('磁盘已满')
    expect(abortCreated).toHaveBeenCalledOnce()
    expect(removeEntry).toHaveBeenCalledOnce()
  })
})

describe.skipIf(!opfs)('网页真实 OPFS 写出', () => {
  let root: FileSystemDirectoryHandle | undefined
  let name: string | undefined
  const setup = async () => {
    root = await navigator.storage.getDirectory()
    name = `writer-test-${crypto.randomUUID()}`
    return root.getDirectoryHandle(name, { create: true })
  }
  afterEach(async () => {
    if (root && name?.startsWith('writer-test-')) await root.removeEntry(name, { recursive: true })
    root = undefined
    name = undefined
  })
  it('新命名空间不读取或回收旧目录，已完成与过期未完成的旧产物均保持原字节（§11）', async () => {
    const storage = await setup()
    const previous = await storage.getDirectoryHandle('packs', { create: true })
    const write = async (directory: FileSystemDirectoryHandle, name: string, value: string) => {
      const stream = await (await directory.getFileHandle(name, { create: true })).createWritable()
      await stream.write(value)
      await stream.close()
    }
    const old = String(Date.now() - OPFS_UNFINISHED_TTL_MS - 1000)
    for (const name of ['finished', 'unfinished']) {
      const directory = await previous.getDirectoryHandle(name, { create: true })
      await write(directory, 'created', old)
      await write(await directory.getDirectoryHandle('files', { create: true }), 'item', `旧产物：${name}`)
      if (name === 'finished') await write(directory, 'complete', '1')
    }
    expect(await listOpfsPacks(storage)).toEqual([])
    const writer = await createOpfsPack(storage)
    await writer.put('item', new Uint8Array([42]))
    await writer.commit()
    const current = await listOpfsPacks(storage)
    expect(current).toHaveLength(1)
    expect(await current[0]!.source.read('item')).toEqual(new Uint8Array([42]))
    const names: string[] = []
    for await (const name of previous.keys()) names.push(name)
    expect(names.sort()).toEqual(['finished', 'unfinished'])
    for (const name of names) {
      const directory = await previous.getDirectoryHandle(name)
      const files = await directory.getDirectoryHandle('files')
      expect(await (await files.getFileHandle('item')).getFile().then(file => file.text())).toBe(`旧产物：${name}`)
      expect(await (await directory.getFileHandle('created')).getFile().then(file => file.text())).toBe(old)
      if (name === 'finished') expect(await (await directory.getFileHandle('complete')).getFile().then(file => file.text())).toBe('1')
    }
  })
  it('提交前不可列出，提交后重读来源仍能通过普通装载并要求批准', async () => {
    const storage = await setup()
    const writer = await createOpfsPack(storage)
    const files = await makeUnit({ ...baseManifest, kind: 'resourcepack', ir: '^1' }, { 'assets/demo/message.txt': '原创内容' })
    for (const [path, bytes] of Object.entries(files)) await writer.put(path, bytes)
    expect(await listOpfsPacks(storage)).toEqual([])
    const result = await writer.commit()
    expect((await result.list()).map(file => file.path)).toEqual(['assets/demo/message.txt', 'pack.json'])
    const persisted = (await listOpfsPacks(storage))[0]!
    expect(await persisted.source.read('assets/demo/message.txt')).toEqual(files['assets/demo/message.txt'])
    const harness = await startKernel()
    try {
      expect(await harness.control.load({ form: 'directory', source: persisted.source })).toMatchObject([{ status: 'loaded' }])
      expect(harness.decisions.map(decision => decision.codes)).toEqual([['GUARD_UNSIGNED_UNAPPROVED']])
    } finally { await harness.dispose() }
    await writer.abort()
    expect(await listOpfsPacks(storage)).toHaveLength(1)
  })
  it('写入错误与取消不删除其他产物，也不覆盖同路径文件', async () => {
    const storage = await setup()
    const kept = await createOpfsPack(storage)
    await kept.put('pack.json', new Uint8Array([1]))
    await kept.commit()
    const failed = await createOpfsPack(storage)
    await failed.put('pack.json', new Uint8Array([2]))
    await expect(failed.put('pack.json', new Uint8Array([3]))).rejects.toThrow('拒绝覆盖')
    const cancelled = await createOpfsPack(storage)
    await cancelled.put('pack.json', new Uint8Array([4]))
    await cancelled.abort()
    await expect(cancelled.commit()).rejects.toThrow('已结束')
    const remaining = await listOpfsPacks(storage)
    expect(remaining).toHaveLength(1)
    expect(await remaining[0]!.source.read('pack.json')).toEqual(new Uint8Array([1]))
    const home = await storage.getDirectoryHandle('adv-packs')
    const entries = []
    for await (const entry of home.keys()) entries.push(entry)
    expect(entries).toHaveLength(1)
  })
  it('拒绝越界且读取时不创建新路径', async () => {
    const storage = await setup()
    const failed = await createOpfsPack(storage)
    await expect(failed.put('../outside', new Uint8Array())).rejects.toThrow('包内相对路径')
    expect(await listOpfsPacks(storage)).toEqual([])
    const writer = await createOpfsPack(storage)
    const result = await writer.commit()
    await expect(result.read('../outside')).rejects.toThrow('包内相对路径')
    await expect(result.read('missing/file')).rejects.toThrow()
    expect(await result.list()).toEqual([])
  })
  it('完成标记超过 4 KiB 即不算发布，不整个读进来（Q81）', async () => {
    const storage = await setup()
    const writer = await createOpfsPack(storage)
    await writer.put('item', new Uint8Array([1]))
    await writer.commit()
    expect(await listOpfsPacks(storage)).toHaveLength(1)
    const home = await storage.getDirectoryHandle('adv-packs')
    for await (const [, handle] of home.entries()) {
      const marker = await (await (handle as FileSystemDirectoryHandle).getFileHandle('complete')).createWritable()
      await marker.write('1'.padEnd(4 * 1024 + 1, ' '))
      await marker.close()
    }
    expect(await listOpfsPacks(storage)).toEqual([])
  })
  it('未完成目录超过 24 小时即在列举时回收；正在写的与新建的不动（Q82）', async () => {
    const storage = await setup()
    const home = await storage.getDirectoryHandle('adv-packs', { create: true })
    const stale = async (name: string, at: number) => {
      const dir = await home.getDirectoryHandle(name, { create: true })
      const created = await (await dir.getFileHandle('created', { create: true })).createWritable()
      await created.write(String(at))
      await created.close()
      await dir.getDirectoryHandle('files', { create: true })
    }
    const old = Date.now() - OPFS_UNFINISHED_TTL_MS - 1000
    await stale('crashed', old)
    await stale('recent', Date.now())
    // 正在写的产物：把它的创建时刻改旧，仍因持有锁而不被回收
    const writing = await createOpfsPack(storage)
    await writing.put('item', new Uint8Array([1]))
    for await (const [name, handle] of home.entries()) {
      if (name === 'crashed' || name === 'recent') continue
      const created = await (await (handle as FileSystemDirectoryHandle).getFileHandle('created')).createWritable()
      await created.write(String(old))
      await created.close()
    }
    expect(await listOpfsPacks(storage)).toEqual([])
    const names: string[] = []
    for await (const [name] of home.entries()) names.push(name)
    expect(names).not.toContain('crashed')
    expect(names).toContain('recent')
    expect(names).toHaveLength(2)
    await writing.commit()
    expect(await listOpfsPacks(storage)).toHaveLength(1)
  })
  it('新建产物与列举同时进行：刚建的目录不会被当成残留回收；判断不出创建时刻的目录不回收', async () => {
    const storage = await setup()
    const home = await storage.getDirectoryHandle('adv-packs', { create: true })
    await home.getDirectoryHandle('empty-unknown', { create: true })
    const writers = await Promise.all(Array.from({ length: 8 }, async () => {
      const [writer] = await Promise.all([createOpfsPack(storage), listOpfsPacks(storage), listOpfsPacks(storage)])
      return writer
    }))
    await Promise.all(writers.map((writer, index) => writer.put('item', new Uint8Array([index]))))
    await Promise.all(writers.map((writer) => writer.commit()))
    expect(await listOpfsPacks(storage)).toHaveLength(8)
    const names: string[] = []
    for await (const [name] of home.entries()) names.push(name)
    expect(names).toContain('empty-unknown')
  })
  it('并行建立多个产物不复用目录，未完成标记不算发布', async () => {
    const storage = await setup()
    const writers = await Promise.all([createOpfsPack(storage), createOpfsPack(storage)])
    await Promise.all(writers.map((writer, index) => writer.put('item', new Uint8Array([index]))))
    const home = await storage.getDirectoryHandle('adv-packs')
    const unfinished = await home.getDirectoryHandle('unfinished', { create: true })
    await unfinished.getFileHandle('complete', { create: true })
    expect(await listOpfsPacks(storage)).toEqual([])
    await Promise.all(writers.map(writer => writer.commit()))
    const published = await listOpfsPacks(storage)
    expect(published).toHaveLength(2)
    expect(new Set(await Promise.all(published.map(async pack => (await pack.source.read('item'))[0])))).toEqual(new Set([0, 1]))
  })
})
