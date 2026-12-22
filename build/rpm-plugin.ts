// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// RPM 生成构建插件（设计文稿 §14、TBD 1／4，doc-v1.5.1）。
//
// - 扫描 src/core/*/contract.ts（纯字面量 defineContract），按 §21 校验命名，违例即构建失败；
// - 每个根插件入口 src/core/<id>/index.ts 作为独立入口，固定输出为 core/<id>.js（RPM 不新增 entry 字段）；
// - entryHash = core/<id>.js 字节的 SHA-256；manifestHash = SHA-256(JCS(RPM 去掉 manifestHash))；
// - boot 内嵌的 MANIFEST_HASH 先以等长占位符编译，生成 RPM 后回填（boot 不属于任何根插件，故无循环）；
// - buildId = YYYY.MM.DD-<git 短哈希>，有未提交改动追加 -dirty，release 遇 -dirty 即失败；
// - release 产物中检出 dev 挂载标记即构建失败；release 缺根公钥即报「发布未就绪」（TBD 18 J4）；
// - 开发服务器视为 debug 渠道产物：每次请求按开发服务器实际下发的入口模块文本重算 RPM（A5）；
// - 构建目标（附录 D Q49／Q54）：runtime 入口 index.html，根插件集合不含 Author；editor 入口 editor.html，含 Author。
import { readdirSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findMarkers } from './scan-release.mjs'
import { runnerImport, type Plugin, type ViteDevServer } from 'vite'
import { validateContractDecl, validateDeprecatedSlotTargets, type ContractDecl } from '../src/shared/contract-decl.ts'
import { canonicalize } from '../src/shared/jcs.ts'
import { createRpmBody, hashedRpmFields, type BuildChannel, type Rpm, type RpmBody, type RpmBuiltinPack } from '../src/shared/rpm.ts'
import { readSigningConfig } from './signing-list.ts'
import { builtinPackJson, readBuiltinPacks, type BuiltinPack } from './builtin-packs.ts'
import { IR_V1_SCHEMA } from '../src/shared/ir.ts'
import { FRAMEWORK_VERSION_FILES, readFrameworkVersion } from './framework-version.ts'
import {
  OPTIONAL_OFFICIAL_PLUGINS,
  type DistributionProfile,
  type ResolvedBuildProfile,
} from './distribution-profile.ts'

export { MARKERS } from './scan-release.mjs'
export const DEV_MARKER = '__ADV_DEV_ONLY_MOUNT__'
export const HASH_PLACEHOLDER = 'sha256:' + 'ADVMANIFESTHASHPLACEHOLDER'.padEnd(64, '0').toLowerCase()
const VIRTUAL_ID = 'virtual:adv-build'
const RESOLVED_ID = '\0' + VIRTUAL_ID

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CORE_DIR = resolve(ROOT, 'src/core')
const BUILTIN_DIR = resolve(ROOT, 'builtin')
const builtinEntries = (packs: BuiltinPack[]) => packs.map((p) => ({ id: p.id, archiveHash: p.archiveHash }))

function isOptionalPluginPruned(id: string, target: BuildTarget, profile?: DistributionProfile): boolean {
  if (!profile || target !== 'runtime') return false
  if (id === 'online' && !profile.capabilities.online) return true
  if (id === 'translate' && !profile.capabilities.translation) return true
  return (OPTIONAL_OFFICIAL_PLUGINS as readonly string[]).includes(id)
    && profile.officialPlugins[id as (typeof OPTIONAL_OFFICIAL_PLUGINS)[number]] === false
}

/** 按分布配置裁剪内置数据／皮肤包，确保未启用的能力包不进入 RPM 与构建产物。 */
export function filterBuiltinPacks(packs: BuiltinPack[], profile?: DistributionProfile): BuiltinPack[] {
  if (!profile) return packs
  return packs.filter((p) => {
    if (p.id === 'framework.battle' && !profile.officialPlugins.battle) return false
    if (p.id === 'framework.skins' && !profile.capabilities.skins) return false
    return true
  })
}

/** 构建目标（Q49／Q54）：游戏运行时不含编辑器，编辑器内嵌运行时。 */
export type BuildTarget = 'runtime' | 'editor'
/** 只进 editor 目标的根插件。 */
export const EDITOR_ONLY_ROOTS: readonly string[] = ['author']

const sha256 = (data: string | Uint8Array) => 'sha256:' + createHash('sha256').update(data).digest('hex')

export async function loadContracts(target: BuildTarget = 'runtime', profile?: DistributionProfile): Promise<ContractDecl[]> {
  const ids = readdirSync(CORE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    .filter((id) => target === 'editor' || !EDITOR_ONLY_ROOTS.includes(id))
    .filter((id) => !isOptionalPluginPruned(id, target, profile))
    .sort()
  const out: ContractDecl[] = []
  const errors: string[] = []
  for (const id of ids) {
    const file = resolve(CORE_DIR, id, 'contract.ts')
    if (!existsSync(file)) { errors.push(`根插件 ${id} 缺少 contract.ts`); continue }
    if (!existsSync(resolve(CORE_DIR, id, 'index.ts'))) { errors.push(`根插件 ${id} 缺少 index.ts`); continue }
    const { module } = await runnerImport<{ default: ContractDecl }>(file, { configFile: false, logLevel: 'silent' })
    const decl = module.default
    if (!decl || decl.id !== id) { errors.push(`${id}/contract.ts 的 id 与目录名不符`); continue }
    for (const e of validateContractDecl(decl)) errors.push(`${id}：${e}`)
    out.push(decl)
  }
  for (const e of validateDeprecatedSlotTargets(out)) errors.push(e)
  if (!out.some((c) => c.id === 'kernel')) errors.push('缺少 Kernel 根插件')
  if (errors.length) throw new Error(`契约校验失败：\n${errors.join('\n')}`)
  return out
}

export function rpmBody(contracts: ContractDecl[], channel: BuildChannel, buildId: string, entryHashes: Record<string, string>, builtinPacks: RpmBuiltinPack[] = []): RpmBody {
  return createRpmBody(contracts, channel, buildId, entryHashes, builtinPacks)
}

export function finishRpm(body: RpmBody): Rpm {
  return { ...body, manifestHash: sha256(canonicalize(hashedRpmFields(body))) as `sha256:${string}` }
}

function buildId(channel: BuildChannel): string {
  const overrideDate = process.env.ADV_BUILD_DATE
  let date: string
  if (overrideDate !== undefined) {
    if (!/^\d{4}\.\d{2}\.\d{2}$/.test(overrideDate)) {
      throw new Error(`ADV_BUILD_DATE 必须为 YYYY.MM.DD 格式，当前为：${overrideDate}`)
    }
    date = overrideDate
  } else {
    const d = new Date()
    date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
  }
  const git = (args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  const rev = overrideDate !== undefined ? git(['rev-parse', 'HEAD']).slice(0, 8) : git(['rev-parse', '--short', 'HEAD'])
  const dirty = git(['status', '--porcelain']) !== ''
  if (dirty && channel === 'release') throw new Error('release 构建要求工作区无未提交改动（buildId 不得带 -dirty）')
  return `${date}-${rev}${dirty ? '-dirty' : ''}`
}

export function rpmPlugin(channel: BuildChannel, target: BuildTarget = 'runtime', resolvedProfile?: ResolvedBuildProfile): Plugin {
  let contracts: ContractDecl[] = []
  let id = ''
  let server: ViteDevServer | undefined
  let signing: Awaited<ReturnType<typeof readSigningConfig>> = {}

  async function devRpm(): Promise<Rpm> {
    const hashes: Record<string, string> = {}
    // A5：取开发服务器「实际下发」的入口模块文本（含其追加的内联 sourcemap 等），与 boot 读到的字节一致
    const base = server!.resolvedUrls?.local[0]
    if (!base) throw new Error('开发服务器尚未监听，无法生成 RPM')
    for (const c of contracts) {
      const res = await fetch(new URL(`/src/core/${c.id}/index.ts`, base))
      if (!res.ok) throw new Error(`开发服务器取不到根插件入口：${c.id}`)
      hashes[c.id] = sha256(new Uint8Array(await res.arrayBuffer()))
    }
    const packs = filterBuiltinPacks(readBuiltinPacks(BUILTIN_DIR), resolvedProfile?.profile)
    return finishRpm(rpmBody(contracts, 'debug', id, hashes, builtinEntries(packs)))
  }

  return {
    name: 'adv-rpm',
    async config(_, env) {
      readFrameworkVersion(ROOT)
      contracts = await loadContracts(target, resolvedProfile?.profile)
      id = buildId(channel)
      signing = await readSigningConfig(resolve(ROOT, 'keys'), channel)
      if (env.command === 'build') {
        const input: Record<string, string> = {
          ...(target === 'editor' ? { editor: resolve(ROOT, 'editor.html') } : { index: resolve(ROOT, 'index.html') }),
          trust: resolve(ROOT, 'trust.html'),
        }
        for (const c of contracts) input[`core/${c.id}`] = resolve(CORE_DIR, c.id, 'index.ts')
        return {
          define: { __ADV_BUILD_CHANNEL__: JSON.stringify(channel) },
          build: {
            ...(target === 'editor' ? { outDir: 'dist-editor' } : {}),
            rolldownOptions: {
              input,
              // 根插件入口必须原样保留导出（apply、name、inject、contract），且入口块只含本入口自己的导出
              preserveEntrySignatures: 'strict',
              output: {
                entryFileNames: (chunk) => (chunk.name.startsWith('core/') ? `${chunk.name}.js` : 'assets/[name]-[hash].js'),
                codeSplitting: {
                  groups: [
                    // 保住 Vite preload helper 独立小块，避免 Pixi 渲染组按依赖递归将其吸并进首屏预加载
                    { name: 'preload-helper', test: /preload-helper/, priority: 20 },
                    { name: 'pixi-rendering', test: /[\\/]node_modules[\\/]pixi\.js[\\/]lib[\\/]rendering[\\/]/, priority: 10 },
                    { name: 'pixi-scene', test: /[\\/]node_modules[\\/]pixi\.js[\\/]lib[\\/]scene[\\/]/, priority: 5 },
                    { name: 'pixi-core', test: /[\\/]node_modules[\\/]pixi\.js[\\/]/, priority: 1 },
                  ],
                },
              },
            },
          },
        }
      }
      return { define: { __ADV_BUILD_CHANNEL__: JSON.stringify('debug') } }
    },
    resolveId(source) {
      return source === VIRTUAL_ID ? RESOLVED_ID : undefined
    },
    async load(moduleId) {
      if (moduleId !== RESOLVED_ID) return undefined
      // 构建时先放占位符，generateBundle 回填；开发服务器即时按当前源码算
      const hash = server ? (await devRpm()).manifestHash : HASH_PLACEHOLDER
      return `export const MANIFEST_HASH = ${JSON.stringify(hash)}\nexport const BUILD_ID = ${JSON.stringify(id)}\nexport const frameworkVersion = ${JSON.stringify(readFrameworkVersion(ROOT))}\n`
        + `export const SIGNING_ROOT_KEY = ${JSON.stringify(signing.rootKey)}\nexport const PREVIOUS_SIGNING_ROOT_KEY = ${JSON.stringify(signing.previousRootKey)}\nexport const EMBEDDED_SIGNING_LIST = ${JSON.stringify(signing.embedded)}\n`
        + `export const EMBEDDED_REGISTRY_ROOT = ${JSON.stringify(signing.registryRoot)}\n`
    },
    configureServer(s) {
      server = s
      // 内置包：开发服务器按当前 builtin/ 目录即时生成（与产物同一形状）
      s.middlewares.use('/builtin/', (req, res, next) => {
        const id = decodeURIComponent((req.url ?? '').replace(/^\//, '').replace(/\.json$/, ''))
        const pack = filterBuiltinPacks(readBuiltinPacks(BUILTIN_DIR), resolvedProfile?.profile).find((p) => p.id === id)
        if (!pack) return next()
        res.setHeader('content-type', 'application/json')
        res.end(builtinPackJson(pack))
      })
      s.middlewares.use('/rpm.json', (_req, res) => {
        devRpm().then((rpm) => {
          res.setHeader('content-type', 'application/json')
          res.end(JSON.stringify(rpm))
        }, (e) => {
          res.statusCode = 500
          res.end(String(e))
        })
      })
      // 根插件源码变更 → 重新生成 RPM：让 boot 的常量模块失效，整页重载
      s.watcher.add([BUILTIN_DIR, ...FRAMEWORK_VERSION_FILES.map(file => resolve(ROOT, file))])
      s.watcher.on('change', (file) => {
        const f = file.replaceAll('\\', '/')
        const versionChanged = FRAMEWORK_VERSION_FILES.some(file => resolve(ROOT, file).replaceAll('\\', '/') === f)
        if (!f.includes('/src/core/') && !f.includes('/builtin/') && !versionChanged) return
        const mod = s.moduleGraph.getModuleById(RESOLVED_ID)
        if (mod) s.moduleGraph.invalidateModule(mod)
        s.ws.send({ type: 'full-reload' })
      })
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const chunkModules = (file: { readonly type: string; readonly modules?: Readonly<Record<string, unknown>> }) =>
          file.type === 'chunk' ? Object.keys(file.modules ?? {}).map((m) => m.replaceAll('\\', '/')) : []
        const assertNoModule = (pattern: string, message: string) => {
          for (const file of Object.values(bundle)) {
            if (file.type !== 'chunk') continue
            if (chunkModules(file).some((m) => m.includes(pattern))) {
              this.error(`${message}（位于 ${file.fileName}，匹配 ${pattern}）`)
            }
          }
        }
        if (target === 'runtime') {
          if (bundle['core/author.js']) {
            this.error('INV-DIST-009：runtime 产物中不得包含编辑器根插件 core/author.js')
          }
          assertNoModule('/src/core/author/', 'INV-DIST-009：runtime 产物模块图仍包含编辑器代码')
        }
        const profile = resolvedProfile?.profile
        if (profile && target === 'runtime') {
          for (const optId of OPTIONAL_OFFICIAL_PLUGINS) {
            if (!profile.officialPlugins[optId]) {
              if (bundle[`core/${optId}.js`]) {
                this.error(`分布配置裁剪失败：产物仍包含已禁用的官方插件 core/${optId}.js`)
              }
              assertNoModule(`/src/core/${optId}/`, `分布配置裁剪失败：产物模块图仍包含已禁用的官方插件 ${optId}`)
            }
          }
          if (profile.capabilities.extensionShop.mode === 'disabled') {
            for (const file of Object.values(bundle)) {
              if (file.type === 'chunk' && file.code.includes('weftale-registry-coordinator')) {
                this.error(`分布配置裁剪失败：extensionShop 已禁用，但 ${file.fileName} 仍包含扩展商店协调器代码`)
              }
            }
            assertNoModule('/src/boot/registry-coordinator', '分布配置裁剪失败：extensionShop 已禁用，模块图仍包含扩展商店协调器')
            assertNoModule('/src/trust/registry-vault', '分布配置裁剪失败：extensionShop 已禁用，模块图仍包含扩展商店保险库')
          }
          if (!profile.capabilities.online) {
            for (const file of Object.values(bundle)) {
              if (file.type === 'chunk' && (file.code.includes('online-hub-dialog') || file.code.includes('online-hub-modal'))) {
                this.error(`分布配置裁剪失败：online 已禁用，但 ${file.fileName} 仍包含联机中心界面代码`)
              }
            }
            assertNoModule('/src/core/online/', '分布配置裁剪失败：online 已禁用，模块图仍包含联机根插件代码')
            assertNoModule('/src/shell/online-hub', '分布配置裁剪失败：online 已禁用，模块图仍包含联机中心界面模块')
          }
          if (!profile.capabilities.translation) {
            if (bundle['core/translate.js']) {
              this.error('分布配置裁剪失败：translation 已禁用，产物仍包含 core/translate.js')
            }
            assertNoModule('/src/core/translate/', '分布配置裁剪失败：translation 已禁用，模块图仍包含翻译根插件代码')
          }
        }
        const hashes: Record<string, string> = {}
        for (const c of contracts) {
          const chunk = bundle[`core/${c.id}.js`]
          if (!chunk || chunk.type !== 'chunk') this.error(`产物中缺少根插件入口 core/${c.id}.js`)
          if (chunk.code.includes(HASH_PLACEHOLDER)) this.error(`根插件 ${c.id} 的入口里出现了 boot 常量，会造成哈希循环`)
          hashes[c.id] = sha256(chunk.code)
        }
        const packs = filterBuiltinPacks(readBuiltinPacks(BUILTIN_DIR), profile)
        const rpm = finishRpm(rpmBody(contracts, channel, id, hashes, builtinEntries(packs)))
        for (const pack of packs) this.emitFile({ type: 'asset', fileName: `builtin/${pack.id}.json`, source: builtinPackJson(pack) })
        let filled = 0
        for (const file of Object.values(bundle)) {
          if (file.type === 'chunk' && file.code.includes(HASH_PLACEHOLDER)) {
            file.code = file.code.replaceAll(HASH_PLACEHOLDER, rpm.manifestHash)
            filled++
          }
        }
        if (filled === 0) this.error('产物中找不到 boot 的 MANIFEST_HASH 占位符')
        this.emitFile({ type: 'asset', fileName: 'rpm.json', source: JSON.stringify(rpm, null, 2) + '\n' })
        // 内部剧本 IR 的 schema 随产物提供（TBD 11 A13）
        this.emitFile({ type: 'asset', fileName: 'ir-1.schema.json', source: JSON.stringify(IR_V1_SCHEMA, null, 2) + '\n' })
        if (resolvedProfile?.explicit) {
          this.emitFile({
            type: 'asset',
            fileName: 'distribution-report.json',
            source: JSON.stringify({
              appId: resolvedProfile.profile.appId,
              schemaVersion: resolvedProfile.profile.schemaVersion,
              buildMode: resolvedProfile.profile.buildMode,
              shellMode: resolvedProfile.profile.shellMode,
              ok: resolvedProfile.evaluation.ok,
              activeModules: resolvedProfile.evaluation.activeModules,
              prunedModules: resolvedProfile.evaluation.prunedModules,
              capabilities: {
                mods: resolvedProfile.profile.capabilities.mods,
                extensionShop: resolvedProfile.profile.capabilities.extensionShop.mode,
                skins: resolvedProfile.profile.capabilities.skins,
                translation: resolvedProfile.profile.capabilities.translation,
                online: resolvedProfile.profile.capabilities.online,
                cloudSave: resolvedProfile.profile.capabilities.cloudSave,
                telemetry: resolvedProfile.profile.capabilities.telemetry.enabled,
                devTools: resolvedProfile.profile.capabilities.devTools,
              },
              signing: resolvedProfile.profile.signing,
            }, null, 2) + '\n',
          })
        }
        if (channel === 'release') {
          for (const file of Object.values(bundle)) {
            const bytes = file.type === 'chunk' ? new TextEncoder().encode(file.code) : typeof file.source === 'string' ? new TextEncoder().encode(file.source) : file.source
            const found = findMarkers(bytes)
            if (found.length) this.error(`release 产物中检出调试标记 ${found.join('、')}：${file.fileName}`)
          }
        }
      },
    },
  }
}
