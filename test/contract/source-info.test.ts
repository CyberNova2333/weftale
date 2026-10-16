// 来源信息只作展示，不改变内容身份；目录与外部归档不能混淆（TBD 17、UA2–UA4）。
import { afterEach, expect, it } from 'vitest'
import { builtinForm, directoryForm, zipForm } from '../../src/core/kernel/packs/reader'
import { inspect } from '../../src/core/kernel/inspect'
import { directorySource, zipSource } from '../../src/host/web/pack-source'
import { bytesAccess } from '../../src/shared/zip'
import type { FileOwner } from '../../src/shared/source-info'
import { baseManifest, makeUnit, type FileMap } from '../helpers/packs'
import { buildZip } from '../helpers/zip-writer'
import { startKernel, type Harness } from '../helpers/kernel-harness'

let h: Harness | undefined
afterEach(async () => { await h?.dispose(); h = undefined })
const data = () => makeUnit({ ...baseManifest, kind: 'datapack', ir: '^1' }, { 'data/sample/entries/demo/item.json': '{"value":{}}' })
const zip = (files: FileMap) => buildZip(Object.entries(files).map(([path, bytes]) => ({ path, data: bytes, method: 0 })))

it.each(['sid', 'uid'] as const)('目录逐文件保留 %s 所有者、未知名称和 UTC 毫秒，批准存储独立保存', async kind => {
  const files = await data()
  const owner: FileOwner = { kind, id: kind === 'sid' ? 'S-1-5-21-1-2-3-1000' : '1000' }
  const source = {
    list: async () => Object.entries(files).map(([path, bytes]) => ({
      path, size: bytes.length, owner, modifiedAt: path === 'pack.json' ? 0 : 1792000000123,
    })),
    read: async (path: string) => files[path]!,
  }
  h = await startKernel()
  expect((await h.control.load({ form: 'directory', source }))[0]!.status).toBe('loaded')
  const request = h.decisions[0]!
  expect(request.sourceInfo).toBeUndefined()
  expect(request.fileTable['pack.json']!.modifiedAt).toBe(0)
  expect(request.fileTable['data/sample/entries/demo/item.json']!.modifiedAt).toBe(1792000000123)
  expect(request.fileTable['pack.json']!.owner).toEqual(owner)
  expect(request.fileTable['pack.json']!.owner).not.toHaveProperty('name')
  const saved = structuredClone(h.store().approvals[baseManifest.id]!.files)
  owner.id = 'source-changed'
  expect(request.fileTable['pack.json']!.owner!.id).not.toBe(owner.id)
  request.fileTable['pack.json']!.owner!.id = 'request-changed'
  expect(h.store().approvals[baseManifest.id]!.files).toEqual(saved)
})

it('ZIP 分发包将外部归档来源传给各子单元，不写进内部文件表', async () => {
  const a = await makeUnit({ ...baseManifest, id: 'source.a', kind: 'datapack', ir: '^1' })
  const b = await makeUnit({ ...baseManifest, id: 'source.b', kind: 'resourcepack', ir: '^1' })
  const files: FileMap = { 'pack.json': new TextEncoder().encode(JSON.stringify({
    ...baseManifest, id: 'source.bundle', kind: 'bundle', units: ['a', 'b'],
  })) }
  for (const [path, bytes] of Object.entries(a)) files[`a/${path}`] = bytes
  for (const [path, bytes] of Object.entries(b)) files[`b/${path}`] = bytes
  const info = { archive: { owner: { kind: 'uid' as const, id: '1000', name: 'example' }, modifiedAt: 1792000000123 } }
  h = await startKernel()
  expect((await h.control.load({ form: 'zip', source: {
    ...bytesAccess(await zip(files)), sourceInfo: async () => info,
  } })).map(outcome => outcome.status)).toEqual(['loaded', 'loaded'])
  for (const request of h.decisions) {
    expect(request.sourceInfo).toEqual(info)
    expect(Object.keys(request.fileTable)).toEqual(['pack.json'])
    expect(request.fileTable['pack.json']).not.toHaveProperty('owner')
    expect(request.fileTable['pack.json']).not.toHaveProperty('modifiedAt')
  }
  info.archive.owner.name = 'changed'
  expect(h.decisions[0]!.sourceInfo!.archive.owner!.name).toBe('example')
  h.decisions[0]!.sourceInfo!.archive.owner!.name = 'request-changed'
  expect(h.decisions[1]!.sourceInfo!.archive.owner!.name).toBe('example')
})

it('浏览器 File 的修改时间按目录或外部 ZIP 传递；不伪造所有者', async () => {
  const files = await data()
  const directory = directorySource(Object.entries(files).map(([path, bytes]) => ({
    path, file: new File([bytes.slice()], path.split('/').at(-1)!, { lastModified: 1792000000123 }),
  })))
  const archived = zipSource(new File([(await zip(files)).slice()], 'test.zip', { lastModified: 1792000000456 }))
  const directoryResult = await inspect(await directoryForm.open(directory))
  const zipResult = await inspect(await zipForm.open(archived))
  if (!directoryResult.ok || directoryResult.kind !== 'unit' || !zipResult.ok || zipResult.kind !== 'unit') throw new Error('夹具检视失败')
  expect(directoryResult.unit.archiveHash).toBe(zipResult.unit.archiveHash)
  expect(directoryResult.unit.fileTable['data/sample/entries/demo/item.json']!.modifiedAt).toBe(1792000000123)
  expect(directoryResult.unit.fileTable['data/sample/entries/demo/item.json']).not.toHaveProperty('owner')
  expect(await zipResult.unit.reader.sourceInfo!()).toEqual({ archive: { modifiedAt: 1792000000456 } })
  expect(zipResult.unit.fileTable['pack.json']).not.toHaveProperty('modifiedAt')
  expect(await directory.read('data/sample/entries/demo/item.json')).toEqual(files['data/sample/entries/demo/item.json'])
})

it('来源元数据变化不改变归档 hash，公开文件表也不能污染读取器的来源快照', async () => {
  const files = await data()
  const plain = await inspect(await builtinForm.open({ files }))
  const directory = await inspect(await directoryForm.open({
    list: async () => Object.entries(files).map(([path, bytes]) => ({ path, size: bytes.length,
      owner: { kind: 'uid', id: '1000', name: 'example' }, modifiedAt: 1234 })),
    read: async (path: string) => files[path]!,
  }))
  if (!plain.ok || plain.kind !== 'unit' || !directory.ok || directory.kind !== 'unit') throw new Error('夹具检视失败')
  expect(directory.unit.archiveHash).toBe(plain.unit.archiveHash)
  expect(plain.unit.fileTable['pack.json']).not.toHaveProperty('owner')
  expect(plain.unit.fileTable['pack.json']).not.toHaveProperty('modifiedAt')
  directory.unit.fileTable['pack.json']!.owner!.name = 'changed'
  const listed = await directory.unit.reader.files()
  expect(listed.find(file => file.path === 'pack.json')!.owner!.name).toBe('example')
  listed[0]!.owner!.name = 'changed-again'
  expect((await directory.unit.reader.files())[0]!.owner!.name).toBe('example')
})

it('网页目录适配拒绝重名与越界路径，不因 Map 覆盖而漏过核验', () => {
  const file = new File(['x'], 'x.txt', { lastModified: 0 })
  expect(() => directorySource([{ path: '../x.txt', file }])).toThrow('路径')
  expect(() => directorySource([{ path: 'data/x.txt', file }, { path: 'data/x.txt', file }])).toThrow('重复')
})
