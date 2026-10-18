// 拖入的翻译输入（设计文稿附录 D Q53、Q77、Q79；复核审计报告 P2-48）：目录另行计数，海量空目录明确报超限。
// 用结构相同的假条目驱动，两端各跑一遍。
import { describe, expect, it } from 'vitest'
import { readDropped } from '../../src/shell/dropped-input'
import { DIRECTORY_LIMIT, DIRECTORY_LIMIT_MESSAGE, ListingLimitError, type DirectorySource } from '../../src/shared/pack-source'

type Fake = { name: string; isDirectory: boolean; children?: Fake[]; bytes?: Uint8Array }

function entry(node: Fake): unknown {
  if (!node.isDirectory) {
    const bytes = node.bytes ?? new Uint8Array()
    const file = { name: node.name, size: bytes.length, lastModified: 0, arrayBuffer: async () => bytes.slice().buffer, slice: () => new Blob([bytes.slice()]) }
    return { name: node.name, isDirectory: false, file: (resolve: (f: unknown) => void) => resolve(file) }
  }
  return {
    name: node.name, isDirectory: true,
    createReader: () => {
      let at = 0
      // 与浏览器一样分批交出，每批至多 100 项
      return { readEntries: (resolve: (batch: unknown[]) => void) => queueMicrotask(() => {
        const batch = (node.children ?? []).slice(at, at + 100).map(entry)
        at += batch.length
        resolve(batch)
      }) }
    },
  }
}
const drop = (root: Fake) => ({ items: [{ kind: 'file', webkitGetAsEntry: () => entry(root), getAsFile: () => null }] }) as unknown as DataTransfer

describe('拖入目录', () => {
  it('普通目录照常列出，路径按包内相对路径', async () => {
    const picked = await readDropped(drop({ name: 'input', isDirectory: true, children: [
      { name: 'story.json', isDirectory: false, bytes: new Uint8Array([1]) },
      { name: 'media', isDirectory: true, children: [{ name: 'a.bin', isDirectory: false, bytes: new Uint8Array([2, 3]) }] },
    ] }))
    expect(picked.kind).toBe('directory')
    const files = await (picked.source as DirectorySource).list()
    expect(files.map((f) => [f.path, f.size]).sort()).toEqual([['media/a.bin', 2], ['story.json', 1]])
  })
  it('子目录超过 100,000 个即明确报超限，不把空目录走完（Q79）', async () => {
    const children: Fake[] = Array.from({ length: DIRECTORY_LIMIT + 1 }, (_, i) => ({ name: `d${i}`, isDirectory: true, children: [] }))
    const refused = await readDropped(drop({ name: 'input', isDirectory: true, children })).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(ListingLimitError)
    expect((refused as Error).message).toBe(DIRECTORY_LIMIT_MESSAGE)
  })
})
