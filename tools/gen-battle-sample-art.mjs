// 生成内置示例战斗的原创图形（附录 D Q96：内置示例只用原创的合成单位与图形）：战斗背景与几名单位的立绘。
// 用法：node tools/gen-battle-sample-art.mjs builtin/framework.battle/assets/framework/image/battle（类型段须为 image，舞台据此选渲染器）
// 图形全由代码画出（渐变、圆、圆角矩形），不取用任何外部素材；重跑会覆盖同名文件。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const [out] = process.argv.slice(2)
if (!out) throw new Error('须给出输出目录')
mkdirSync(join(out, 'units'), { recursive: true })

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))

function image(width, height, paint) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y)
      const i = (y * width + x) * 4
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = a
    }
  }
  return PNG.sync.write(png)
}

/** 夜空渐变、远处的山影与近处的地面。 */
function background() {
  const top = hex('#0e1630')
  const bottom = hex('#2b3b66')
  const ground = hex('#1a2238')
  return image(1280, 720, (x, y) => {
    const ridge = 430 + Math.sin(x / 140) * 26 + Math.sin(x / 47) * 9
    if (y > 520) return [...mix(ground, hex('#10162a'), (y - 520) / 200), 255]
    if (y > ridge) return [...mix(hex('#1f2a4a'), ground, (y - ridge) / 120), 255]
    const star = ((x * 73 + y * 151) % 997) === 0 ? 80 : 0
    return [...mix(top, bottom, y / 520).map((v) => Math.min(255, v + star)), 255]
  })
}

/** 单位：头部圆形与圆角身体的剪影，带描边与柔和的光泽。 */
function unit(color, accent, { width = 160, height = 220, blob = false } = {}) {
  const base = hex(color)
  const light = hex(accent)
  const edge = mix(base, [0, 0, 0], 0.55)
  const cx = width / 2
  const inside = (x, y) => {
    if (blob) {
      const dx = (x - cx) / (width * 0.46)
      const dy = (y - height * 0.62) / (height * 0.36)
      return dx * dx + dy * dy <= 1 + Math.sin(x / 9) * 0.04
    }
    const head = Math.hypot(x - cx, y - height * 0.2) <= width * 0.2
    const bodyTop = height * 0.36
    const r = width * 0.18
    const left = cx - width * 0.32
    const right = cx + width * 0.32
    let body = y >= bodyTop && y <= height - 2 && x >= left && x <= right
    if (body && y < bodyTop + r) {
      if (x < left + r) body = Math.hypot(x - (left + r), y - (bodyTop + r)) <= r
      if (x > right - r) body = Math.hypot(x - (right - r), y - (bodyTop + r)) <= r
    }
    return head || body
  }
  return image(width, height, (x, y) => {
    if (!inside(x, y)) return [0, 0, 0, 0]
    const border = !inside(x - 3, y) || !inside(x + 3, y) || !inside(x, y - 3) || !inside(x, y + 3)
    if (border) return [...edge, 255]
    const shine = Math.max(0, 1 - Math.hypot(x - width * 0.38, y - height * 0.3) / (width * 0.5))
    return [...mix(base, light, shine * 0.7), 255]
  })
}

writeFileSync(join(out, 'background.png'), background())
const units = {
  dawn: unit('#e8b04a', '#fff3c4'),
  ember: unit('#d9573f', '#ffc2a8'),
  brook: unit('#3f7fd9', '#bfe0ff'),
  moss: unit('#4f9a4a', '#cdf2b8'),
  wisp: unit('#7a5cc8', '#e2d4ff', { blob: true, width: 180, height: 180 }),
  golem: unit('#8a8f99', '#e6e9ef', { blob: true, width: 200, height: 200 }),
}
for (const [name, png] of Object.entries(units)) writeFileSync(join(out, 'units', `${name}.png`), png)
console.log('已生成背景 1 张、单位', Object.keys(units).length, '张')
