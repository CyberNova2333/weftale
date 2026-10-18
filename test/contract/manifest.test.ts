// 单元清单解析（装载管线 ① 解析清单、② 版本求解）：两端各跑一遍。
import { describe, expect, it } from 'vitest'
import { isSafeRelativePath, parseManifest } from '../../src/core/kernel/manifest'

const H = `sha256:${'0'.repeat(64)}`
const base = { format: 1, id: 'demo.unit', version: '1.0.0', name: '演示', publisher: 'Tester' }

describe('清单解析', () => {
  it('空数据包与代码单元', () => {
    expect(parseManifest({ ...base, kind: 'datapack', ir: '^1', files: {} }).ok).toBe(true)
    const r = parseManifest({ ...base, kind: 'plugin', files: { 'code/index.js': H }, entry: 'code/index.js', budget: {}, registers: [{ slot: 'kernel:pack-reader@1', name: 'tar' }] })
    expect(r.ok && r.manifest.kind).toBe('plugin')
  })
  it('格式版本不支持 → LOADER_VERSION_UNSATISFIED', () => {
    const r = parseManifest({ ...base, format: 2, kind: 'datapack', ir: '^1', files: {} })
    expect(!r.ok && r.code).toBe('LOADER_VERSION_UNSATISFIED')
  })
  it('形状不合法 → LOADER_MANIFEST_INVALID', () => {
    const bad = [
      null, [], { ...base, kind: 'datapack', files: {} },                       // 缺 ir
      { ...base, id: 'X', kind: 'datapack', ir: '^1', files: {} },               // 稳定 ID 不合法
      { ...base, version: '1.0', kind: 'datapack', ir: '^1', files: {} },        // 非 semver
      { ...base, kind: 'plugin', files: {}, budget: {} },                        // 缺 entry
      { ...base, kind: 'plugin', files: {}, entry: 'code/a.js' },                // 缺 budget
      { ...base, kind: 'datapack', ir: '^1', files: { '../x': H } },             // 路径穿越
      { ...base, kind: 'datapack', ir: '^1', files: { 'other/x': H } },          // 未知顶层目录
      { ...base, kind: 'plugin', files: {}, entry: 'code/a.js', budget: { bogus: 1 } },
      { ...base, kind: 'plugin', files: {}, entry: 'code/a.js', budget: {}, caps: [{ name: 'fs-read' }] },
      { ...base, kind: 'plugin', files: {}, entry: 'code/a.js', budget: {}, persistence: 'sometimes' }, // persistence 取值不合法
    ]
    for (const v of bad) {
      const r = parseManifest(v)
      expect(r.ok ? 'ok' : r.code).toBe('LOADER_MANIFEST_INVALID')
    }
  })
  it('代码单元只许单文件入口（附录 D Q76）：code/ 下多出文件、或入口不在文件表里都拒绝', () => {
    const unit = { ...base, kind: 'plugin', entry: 'code/index.js', budget: {} }
    expect(parseManifest({ ...unit, files: { 'code/index.js': H, 'data/x.json': H } }).ok).toBe(true)
    for (const files of [{ 'code/index.js': H, 'code/helper.js': H }, { 'code/other.js': H }, {}]) {
      const r = parseManifest({ ...unit, files })
      expect(r.ok ? 'ok' : r.code).toBe('LOADER_MANIFEST_INVALID')
    }
  })
  it('分发包', () => {
    const r = parseManifest({ ...base, kind: 'bundle', units: ['units/a', 'units/b'] })
    expect(r.ok && r.manifest.kind).toBe('bundle')
    expect(parseManifest({ ...base, kind: 'bundle', units: ['a', 'a'] }).ok).toBe(false)
  })
  it('旗标命名空间显式声明，拒绝格式错误与重复项，并独立保存声明', () => {
    const flagNamespaces = ['demo', 'demo.extra']
    const result = parseManifest({ ...base, kind: 'datapack', ir: '^1', files: {}, flagNamespaces })
    expect(result.ok && result.manifest.kind !== 'bundle' && result.manifest.flagNamespaces).toEqual(flagNamespaces)
    flagNamespaces.push('later')
    expect(result.ok && result.manifest.kind !== 'bundle' && result.manifest.flagNamespaces).toEqual(['demo', 'demo.extra'])
    for (const namespaces of ['demo', [1], ['demo:flag'], ['demo', 'demo'], ['']]) {
      expect(parseManifest({ ...base, kind: 'datapack', ir: '^1', files: {}, flagNamespaces: namespaces }).ok).toBe(false)
    }
  })
  it('相对路径校验', () => {
    for (const p of ['a/b', 'code/x.js']) expect(isSafeRelativePath(p)).toBe(true)
    for (const p of ['', '/a', 'a/../b', 'a//b', 'a\\b', './a']) expect(isSafeRelativePath(p)).toBe(false)
  })
  it('包内路径至多 256 段（TBD 7 修订，附录 D Q80）', () => {
    const deep = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`).join('/')
    expect(isSafeRelativePath(deep(256))).toBe(true)
    expect(isSafeRelativePath(deep(257))).toBe(false)
  })
})
