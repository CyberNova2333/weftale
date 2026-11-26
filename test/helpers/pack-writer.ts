// SPDX-License-Identifier: AGPL-3.0-only
import { vi } from 'vitest'
import type { DirectorySource } from '../../src/shared/pack-source'
import type { PackWriter } from '../../src/shared/host-types'
import { testHost } from './kernel-harness'

export function outputStore() {
  const published: DirectorySource[] = []
  let interrupt = false
  const abort = vi.fn(async () => {})
  const createPack = vi.fn(async (): Promise<PackWriter> => {
    const files = new Map<string, Uint8Array>()
    return {
      async put(path, bytes) {
        if (interrupt && files.size === 1) throw new Error('写出中断')
        files.set(path, bytes.slice())
      },
      async commit() {
        const source = { list: async () => Array.from(files, ([path, bytes]) => ({ path, size: bytes.length })),
          read: async (path: string) => files.get(path)!.slice() }
        published.push(source)
        return source
      },
      abort,
    }
  })
  return { host: { ...testHost(), createPack }, published, abort, interrupt() { interrupt = true } }
}
