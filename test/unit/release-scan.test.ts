// 发布产物扫描（TBD 3 C4 ①②、§15.8）：标记表与源码常量一致；扫描能在真实调试产物里检出标记。
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MARKERS, findMarkers, scanPaths } from '../../build/scan-release.mjs'

const ROOT = resolve(import.meta.dirname, '../..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

describe('发布产物扫描', () => {
  it('标记表与前端、Rust、构建插件里的常量一致（防漂移）', () => {
    expect(read('src/host/tauri/debug-report.ts')).toContain(`'${MARKERS[0]}'`)
    expect(read('build/rpm-plugin.ts')).toContain(`'${MARKERS[0]}'`)
    expect(read('src-tauri/src/debug.rs')).toContain(`"${MARKERS[1]}"`)
  })
  it('按字节检出标记，干净内容不误报', () => {
    expect(findMarkers(Buffer.from('xx\0__ADV_DEV_ONLY_MOUNT__\0yy'))).toEqual(['__ADV_DEV_ONLY_MOUNT__'])
    expect(findMarkers(Buffer.from('plain release bytes'))).toEqual([])
  })
  it('真实调试产物里能检出标记（证明扫描对 release 有效）', () => {
    const dist = resolve(ROOT, 'dist')
    const exe = resolve(ROOT, 'src-tauri/target/debug/tauri-adv-framework.exe')
    if (existsSync(resolve(dist, 'rpm.json')) && JSON.parse(read('dist/rpm.json')).buildChannel === 'debug') {
      expect(scanPaths([dist]).flatMap((h) => h.markers)).toContain(MARKERS[0])
    }
    if (existsSync(exe)) expect(scanPaths([exe]).flatMap((h) => h.markers)).toContain(MARKERS[1])
  })
})
