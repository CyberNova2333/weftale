// 网页发布构建（设计文稿附录 D Q83）：release 渠道，须给出外壳源与信任页源，输出到 dist/。
// 用法：npm run build:web -- --shell-origin=https://… --trust-origin=https://…
// （也可用环境变量 MR_WEB_SHELL_ORIGIN、MR_WEB_TRUST_ORIGIN）。没给或不合格即拒绝构建。
import { build } from 'vite'

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
process.env.MR_BUILD_HOST = 'web'
process.env.MR_WEB_SHELL_ORIGIN = arg('shell-origin') ?? process.env.MR_WEB_SHELL_ORIGIN ?? ''
process.env.MR_WEB_TRUST_ORIGIN = arg('trust-origin') ?? process.env.MR_WEB_TRUST_ORIGIN ?? ''
await build({ mode: 'release', configLoader: 'bundle' })
