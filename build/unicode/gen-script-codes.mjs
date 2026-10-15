// 生成 script-codes.json：当前 JS 引擎支持的全部 Unicode 脚本代码（ISO 15924 四字母）。
// 发布者名的混合脚本检测（设计文稿 TBD 19、UTS #39）要逐个脚本用 \p{scx=…} 测试字符，
// JS 没有直接取字符脚本的接口，故在此穷举引擎认得的代码。穷举约需数秒，结果入库，不在每次构建时重跑。
// 用法：node build/unicode/gen-script-codes.mjs
import { writeFileSync } from 'node:fs'

const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const lower = 'abcdefghijklmnopqrstuvwxyz'
const codes = []
for (const c1 of upper) for (const c2 of lower) for (const c3 of lower) for (const c4 of lower) {
  const code = c1 + c2 + c3 + c4
  try {
    new RegExp(`\\p{scx=${code}}`, 'u')
    codes.push(code)
  } catch {
    // 引擎不认得该代码
  }
}
const out = { unicode: process.versions.unicode, generatedBy: `node ${process.version}`, codes }
writeFileSync(new URL('./script-codes.json', import.meta.url), JSON.stringify(out, null, 2) + '\n')
console.log(`${codes.length} 个脚本代码（Unicode ${process.versions.unicode}）`)
