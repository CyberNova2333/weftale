// 构建期生成的虚拟模块（见 build/unicode-plugin.ts）。
declare module 'virtual:mr-unicode' {
  /** confusables.txt 的版本（固定 18.0.0）。 */
  export const confusablesVersion: string
  /** 码位 → 原型序列（UTS #39 confusables 映射）。 */
  export const confusables: ReadonlyMap<number, string>
  /** 生成脚本代码表时引擎所用的 Unicode 版本。 */
  export const scriptCodesUnicode: string
  /** 引擎支持的全部 ISO 15924 脚本代码。 */
  export const scriptCodes: readonly string[]
}
