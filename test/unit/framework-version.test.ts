// P2：发行版本读取必须来自现有元数据；不因缺失、漂移或语法歧义猜值。
import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cargoPackageVersion, readFrameworkVersion } from '../../build/framework-version'
import { isFrameworkVersion } from '../../src/shared/framework-version'

const temporary: string[] = []
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }) })
function project(config: unknown, cargo: string): string {
  const path = mkdtempSync(resolve(tmpdir(), 'weftale-version-'))
  temporary.push(path)
  mkdirSync(resolve(path, 'src-tauri'))
  writeFileSync(resolve(path, 'src-tauri/tauri.conf.json'), JSON.stringify(config))
  writeFileSync(resolve(path, 'src-tauri/Cargo.toml'), cargo)
  return path
}

it('当前工作区沿用 Tauri 已有版本，不生成或替代版本号', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const existing = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8')).version
  expect(readFrameworkVersion(root)).toBe(existing)
})

it('读取 package 自身的字面量版本，不混入依赖或其他表', () => {
  const cargo = '# 注释\n[package]\nname = "fixture"\nversion = "1.2.3-alpha.2+build.5" # 发行版本\n[dependencies]\nversion = "8.0.0"\n'
  expect(cargoPackageVersion(cargo)).toBe('1.2.3-alpha.2+build.5')
  expect(readFrameworkVersion(project({ version: '1.2.3-alpha.2+build.5' }, cargo))).toBe('1.2.3-alpha.2+build.5')
})

it.each([
  '[dependencies]\nversion = "1.2.3"',
  '[package]\nname = "fixture"',
  '[package]\nversion.workspace = true',
  '[package]\nversion = "1.2.3"\nversion = "1.2.3"',
  '[package]\nversion = "1.2.3"\n[package]\nname = "fixture"',
  '[package]\nversion = "1.2.3"\n"version" = "9.0.0"',
  '[package]\nversion = "1.02.3"',
  '[package]\nversion = "1.2.3-01"',
  '[package]\nversion = "1.2.3"\ndescription = """多行文本"""',
])('Cargo 版本不可判定时拒绝：%s', cargo => {
  expect(() => cargoPackageVersion(cargo)).toThrow()
})

it.each([{}, { version: null }, { version: 1 }, { version: '1.2' }, { version: '1.2.3\n' }])('Tauri 版本缺失或非法时拒绝', config => {
  expect(() => readFrameworkVersion(project(config, '[package]\nversion = "1.2.3"'))).toThrow()
})

it('Cargo 与 Tauri 的精确版本不一致时拒绝，构建元数据也不能悄悄忽略', () => {
  const root = project({ version: '1.2.3+one' }, '[package]\nversion = "1.2.3+two"')
  expect(() => readFrameworkVersion(root)).toThrow('不一致')
})

it.each(['0.1.0', '1.2.3-alpha.0+build.01', '999999999999999999999.0.0'])('发行版本允许严格 SemVer：%s', version => {
  expect(isFrameworkVersion(version)).toBe(true)
})

it.each(['', 'v1.2.3', '01.2.3', '1.2.3-01', '1.2.3-a..b', '1.2.3+', '1.2.3\n', '1.2.3 ', '1.2.3+中文', '1.2.3+' + 'a'.repeat(256)])('发行版本拒绝非规范或超长值：%s', version => {
  expect(isFrameworkVersion(version)).toBe(false)
})
