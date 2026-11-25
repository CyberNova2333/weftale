// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 网页产物写出（设计文稿附录 D Q48，doc-v1.35.0）：写入外壳源 OPFS 的 packs/<随机名>/files/，
// 提交时最后写 complete 标记；没有标记的目录不进入产物列表。保存在站点内部，不自动导出。
import type { PackWriter } from '../../shared/host-types'
import { DIRECTORY_LIMIT, DIRECTORY_LIMIT_MESSAGE, LISTING_LIMIT, PACK_FILE_BYTES, ListingLimitError, type DirectorySource, type PackFile } from '../../shared/pack-source'
import { checkOutputPath, managedPackWriter } from '../shared/pack-writer'

const notFound = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError'

function hasPackStorage(): boolean {
  return typeof globalThis.navigator?.storage?.getDirectory === 'function'
    && typeof globalThis.navigator?.locks?.request === 'function'
}

// 旧版 WebKit 能打开目录和读取文件，但文件句柄可能没有流式写入方法。
export function canWriteOpfsPacks(): boolean {
  return hasPackStorage() && typeof globalThis.FileSystemFileHandle?.prototype.createWritable === 'function'
}

async function storage(): Promise<FileSystemDirectoryHandle> {
  if (!hasPackStorage()) throw new Error('当前网页宿主不支持 OPFS 产物写出')
  try {
    return await navigator.storage.getDirectory()
  } catch (error) {
    // WebKit 系浏览器的无痕模式等场合，接口存在但打不开站点私有存储
    throw new Error(`当前浏览器会话打不开站点私有存储（OPFS），无法写出产物；无痕模式下常见：${(error as Error)?.name ?? String(error)}`)
  }
}

async function parent(root: FileSystemDirectoryHandle, path: string, create: boolean) {
  checkOutputPath(path)
  const segments = path.split('/')
  const name = segments.pop()!
  let directory = root
  for (const segment of segments) directory = await directory.getDirectoryHandle(segment, { create })
  return { directory, name }
}

function directorySource(root: FileSystemDirectoryHandle): DirectorySource {
  return {
    async list() {
      // 文件数到 LISTING_LIMIT + 1 即停（Q77），目录另行计数（Q79）；不按字节截止，大小照实列出，
      // 由装载器按 TBD 15 判定（Q80）。显式栈，不递归。
      const files: PackFile[] = []
      let directoryCount = 0
      const stack: Array<{ directory: FileSystemDirectoryHandle; prefix: string }> = [{ directory: root, prefix: '' }]
      while (stack.length > 0) {
        const { directory, prefix } = stack.pop()!
        for await (const [name, handle] of directory.entries()) {
          const path = prefix + name
          if (handle.kind === 'directory') {
            if (++directoryCount > DIRECTORY_LIMIT) throw new ListingLimitError(DIRECTORY_LIMIT_MESSAGE)
            stack.push({ directory: handle as FileSystemDirectoryHandle, prefix: `${path}/` })
          }
          else {
            const file = await (handle as FileSystemFileHandle).getFile()
            files.push({ path, size: file.size, modifiedAt: file.lastModified })
            if (files.length > LISTING_LIMIT) return files
          }
        }
      }
      return files.sort((left, right) => left.path.localeCompare(right.path))
    },
    async read(path) {
      const { directory, name } = await parent(root, path, false)
      const file = await (await directory.getFileHandle(name)).getFile()
      if (file.size > PACK_FILE_BYTES) throw new Error('单个文件超出上限（256 MiB）')
      return new Uint8Array(await file.arrayBuffer())
    },
  }
}

/**
 * 未完成产物的回收（设计文稿附录 D Q82）：写出期间持有 `adv:opfs-pack:<名称>` 锁直到提交或取消，并在目录里记下创建时刻；
 * 列举时遇到没有完成标记、创建超过 24 小时、锁也拿得到（没人在写）的目录即删除。没有创建时刻的旧目录按文件修改时间判断。
 */
export const OPFS_UNFINISHED_TTL_MS = 24 * 60 * 60 * 1000
const CREATED = 'created'
const packLock = (name: string) => `adv:opfs-pack:${name}`

// §11：目录与锁使用同一代命名；旧目录不读取、不回收，避免旧窗口的写入失去互斥保护。
export async function createOpfsPack(root?: FileSystemDirectoryHandle): Promise<PackWriter> {
  if (!canWriteOpfsPacks()) throw new Error('当前宿主不支持写出产物')
  const home = await (root ?? await storage()).getDirectoryHandle('adv-packs', { create: true })
  // 写出期间一直持有本产物的锁：列举时的回收据此跳过正在写的目录（Q82）
  let finish!: () => void
  const writing = new Promise<void>((resolve) => { finish = resolve })
  const pending = await navigator.locks.request('adv:opfs-pack-create', async () => {
    let name: string
    for (;;) {
      name = crypto.randomUUID()
      try { await home.getDirectoryHandle(name) } catch (error) {
        if (notFound(error)) break
        throw error
      }
    }
    // 先拿到本产物的锁、再建目录：列举时的回收只要看得见这个目录，就一定拿不到它的锁，
    // 不会把刚建、还没写下创建时刻的目录当成残留删掉；若持锁请求本身异常则释放 writing 并拒绝，避免死锁
    await new Promise<void>((held, fail) => {
      void navigator.locks.request(packLock(name), () => {
        held()
        return writing
      }).catch((error) => {
        finish()
        fail(error)
      })
    })
    try {
      return { name, directory: await home.getDirectoryHandle(name, { create: true }) }
    } catch (error) {
      finish()
      throw error
    }
  })
  let files: FileSystemDirectoryHandle
  try {
    const created = await (await pending.directory.getFileHandle(CREATED, { create: true })).createWritable()
    try {
      await created.write(String(Date.now()))
      await created.close()
    } catch (error) {
      await created.abort().catch(() => {})
      throw error
    }
    files = await pending.directory.getDirectoryHandle('files', { create: true })
  } catch (error) {
    // 先删目录、再放锁：放锁之后的列举不会再看到这个半成品
    try {
      await home.removeEntry(pending.name, { recursive: true })
    } finally {
      finish()
    }
    throw error
  }
  return managedPackWriter({
    async put(path, bytes) {
      const { directory, name } = await parent(files, path, true)
      let exists = true
      try { await directory.getFileHandle(name) } catch (error) {
        if (!notFound(error)) throw error
        exists = false
      }
      if (exists) throw new Error(`产物文件已存在，拒绝覆盖：${path}`)
      const stream = await (await directory.getFileHandle(name, { create: true })).createWritable()
      try {
        // managedPackWriter 已在入队时复制输入；这里直接交给 OPFS，避免写出前再保留
        // 一份同样大小的临时 Uint8Array。
        await stream.write(bytes as Uint8Array<ArrayBuffer>)
        await stream.close()
      } catch (error) {
        await stream.abort().catch(() => {})
        throw error
      }
    },
    async commit() {
      const marker = await (await pending.directory.getFileHandle('complete', { create: true })).createWritable()
      try {
        await marker.write('1')
        await marker.close()
      } catch (error) {
        await marker.abort().catch(() => {})
        throw error
      }
      finish()
      return directorySource(files)
    },
    abort: async () => {
      try {
        await home.removeEntry(pending.name, { recursive: true })
      } finally {
        finish()
      }
    },
  })
}

/** 未完成目录的创建时刻：读 created（至多 64 字节）；没有的旧目录取其中文件的最新修改时间（至多看 LISTING_LIMIT 项）。 */
async function createdAt(directory: FileSystemDirectoryHandle): Promise<number | undefined> {
  try {
    const file = await (await directory.getFileHandle(CREATED)).getFile()
    if (file.size <= 64) {
      const at = Number(await file.text())
      if (Number.isSafeInteger(at)) return at
    }
  } catch (error) {
    if (!notFound(error)) throw error
  }
  let newest: number | undefined
  let seen = 0
  const stack = [directory]
  while (stack.length > 0 && seen <= LISTING_LIMIT) {
    for await (const [, handle] of stack.pop()!.entries()) {
      if (++seen > LISTING_LIMIT) break
      if (handle.kind === 'directory') stack.push(handle as FileSystemDirectoryHandle)
      else newest = Math.max(newest ?? 0, (await (handle as FileSystemFileHandle).getFile()).lastModified)
    }
  }
  return newest
}

/** 回收一个没有完成标记的目录：超过 24 小时、且拿得到它的锁（没人在写）才删；拿到锁后再核对一次仍未完成。 */
async function reclaimUnfinished(home: FileSystemDirectoryHandle, name: string, directory: FileSystemDirectoryHandle): Promise<void> {
  const at = await createdAt(directory)
  // 判断不出创建时刻（既没有 created、也没有任何文件）的不回收：宁可留一个空目录，也不误删
  if (at === undefined || Date.now() - at < OPFS_UNFINISHED_TTL_MS) return
  await navigator.locks.request(packLock(name), { ifAvailable: true }, async (lock) => {
    if (!lock) return
    try {
      await directory.getFileHandle('complete')
      return
    } catch (error) {
      if (!notFound(error)) throw error
    }
    await home.removeEntry(name, { recursive: true })
  })
}

/** 完成标记至多 4 KiB（内容只是「1」），产物至多列出 10,000 个，与宿主的包列表上限相同（设计文稿附录 D Q81）。 */
export const COMPLETE_MARKER_MAX = 4 * 1024
export const OPFS_PACK_LIST = 10_000

export async function listOpfsPacks(root?: FileSystemDirectoryHandle): Promise<Array<{ name: string; source: DirectorySource }>> {
  let home: FileSystemDirectoryHandle
  try { home = await (root ?? await storage()).getDirectoryHandle('adv-packs') } catch (error) {
    if (notFound(error)) return []
    throw error
  }
  const packs: Array<{ name: string; source: DirectorySource }> = []
  for await (const [name, handle] of home.entries()) {
    if (handle.kind !== 'directory') continue
    const directory = handle as FileSystemDirectoryHandle
    try {
      const marker = await (await directory.getFileHandle('complete')).getFile()
      // 先核对大小再读：同源被写坏的超大标记不整个读进来
      if (marker.size > COMPLETE_MARKER_MAX || await marker.text() !== '1') continue
      if (packs.length >= OPFS_PACK_LIST) throw new Error(`站点私有存储中的产物超过上限（${OPFS_PACK_LIST.toLocaleString('en-US')}）`)
      packs.push({ name, source: directorySource(await directory.getDirectoryHandle('files')) })
    } catch (error) {
      if (!notFound(error)) throw error
      // 没有完成标记：崩溃或强制关闭留下的未完成目录，超过 24 小时即回收（Q82）
      await reclaimUnfinished(home, name, directory)
    }
  }
  return packs.sort((left, right) => left.name.localeCompare(right.name))
}
