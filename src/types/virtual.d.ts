// 构建期生成的虚拟模块（见 build/unicode-plugin.ts）。
declare module 'virtual:adv-unicode' {
  /** confusables.txt 的版本（固定 18.0.0）。 */
  export const confusablesVersion: string
  /** 码位 → 原型序列（UTS #39 confusables 映射）。 */
  export const confusables: ReadonlyMap<number, string>
  /** 生成脚本代码表时引擎所用的 Unicode 版本。 */
  export const scriptCodesUnicode: string
  /** 引擎支持的全部 ISO 15924 脚本代码。 */
  export const scriptCodes: readonly string[]
}

// 构建期生成：boot 内嵌的产物常量（见 build/rpm-plugin.ts、设计文稿 TBD 1）。
declare module 'virtual:adv-build' {
  /** 本产物 RPM 的 manifestHash；构建时以占位符编译、生成 RPM 后回填。 */
  export const MANIFEST_HASH: `sha256:${string}`
  export const BUILD_ID: string
  /** Tauri/Cargo 一致的框架发行版本；仅由 boot 读取，不接受扩展或安装消息覆盖。 */
  export const frameworkVersion: string
  export const PREVIOUS_SIGNING_ROOT_KEY: string | undefined
  export const SIGNING_ROOT_KEY: string | undefined
  export const EMBEDDED_SIGNING_LIST: unknown
  export const EMBEDDED_REGISTRY_ROOT: unknown
}

// 构建期编译的 acgcore wasm32 产物（见 build/acgcore-plugin.ts、附录 D Q52）：只在隔离环境中实例化。
declare module 'virtual:acgcore-wasm' {
  const base64: string
  export default base64
}
