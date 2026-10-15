// 开发服务器：外壳与信任页各占一个端口，形成两个独立源（设计文稿 TBD 16 I1）。
// 用法：npm run dev（debug 渠道；开发服务器即 debug 渠道产物，A5）
import { createServer } from 'vite'

const shell = await createServer({ mode: 'debug', server: { port: 5173, strictPort: true } })
const trust = await createServer({ mode: 'debug', server: { port: 5174, strictPort: true } })
await shell.listen()
await trust.listen()
console.log('外壳：http://localhost:5173/   信任页源：http://localhost:5174/')
