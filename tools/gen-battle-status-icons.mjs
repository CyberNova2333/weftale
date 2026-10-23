// 生成内置战斗包的状态图标（附录 D Q99、Q100：不带字，只用形状与颜色区分——增益暖色、减益蓝色、异常紫色、强化状态黄色、生存绿色，
// 各配一个几何图形）。用法：node tools/gen-battle-status-icons.mjs builtin/framework.battle/assets/framework/image/battle/status
// 文件名为 <effect>-<key>.png（effect 取 buff／debuff／ailment／enhance；附加异常与某异常无效再接异常种类，如 enhance-immune-poison），
// 共 19＋16＋14＋41＋10＋12＝112 张；资源包可按同名替换。
// 全由代码画出（圆、多边形、线段的组合，4 倍超采样抗锯齿），不取用外部素材；右下角留给界面的剩余回合角标。
// 增益与减益、异常、强化状态的清单须与 src/core/battle/pack/effects.ts 一致（test/unit/battle-status-icons.test.ts 核对）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const [out] = process.argv.slice(2)
if (!out) throw new Error('须给出输出目录')
mkdirSync(out, { recursive: true })

const BUFFS = ['atk', 'def', 'damage', 'finisher-damage', 'avatar-damage', 'resist', 'gather-mp', 'mp-gain', 'mp-gain-high', 'built-damage', 'pierce-damage', 'build-card-damage', 'atk-fire', 'atk-water', 'atk-wood', 'atk-light', 'atk-dark', 'dying-atk', 'dying-def']
const DEBUFFS = ['atk', 'def', 'damage', 'finisher-damage', 'resist', 'gather-mp', 'mp-gain', 'built-damage', 'pierce-damage', 'pierce-taken', 'built-taken', 'resist-water', 'resist-light', 'resist-dark', 'resist-wood', 'damage-taken']
const AILMENTS = ['poison', 'burn', 'curse', 'charm', 'stun', 'bind', 'fog', 'darkness', 'illusion', 'skill-seal', 'finisher-seal', 'weak', 'no-hp-recovery', 'no-mp-recovery']
const ENHANCES = [
  'damage-up', 'damage-cut', 'damage-up-ailing', 'damage-up-tag', 'cut-gather', 'cut-pierce', 'cut-finisher',
  'cut-fire', 'cut-water', 'cut-wood', 'cut-light', 'cut-dark', 'regen-hp', 'regen-mp', 'weak-hit-mp', 'hit-mp', 'pierce-mp',
  'ignore-def', 'counter', 'chase', 'provoke', 'protect', 'protect-dying', 'protect-ward', 'endure', 'sure-hit', 'counter-block',
  'provoke-ignore', 'ailment-guard', 'crit-guard', 'debuff-guard', 'trio-build-plus', 'variable', 'crit', 'evade', 'ignore-cut',
  'build-keep', 'barrier', 'debuff-reflect', 'survive', 'cooldown-haste',
]
const INFLICTABLE = ['charm', 'stun', 'bind', 'poison', 'burn', 'curse', 'fog', 'darkness', 'illusion', 'skill-seal']
const IMMUNIZABLE = ['charm', 'stun', 'bind', 'poison', 'burn', 'curse', 'fog', 'darkness', 'illusion', 'skill-seal', 'finisher-seal', 'no-hp-recovery']

const SIZE = 48
const SS = 4
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

// —— 形状：坐标归一到 [-1, 1]（y 向下），每个形状是「点在不在里面」的判断 ——
const circle = (cx, cy, r) => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r
const ring = (cx, cy, r, w) => (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - r) <= w / 2
const rect = (x0, y0, x1, y1) => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1
function segment(x0, y0, x1, y1, w) {
  const dx = x1 - x0
  const dy = y1 - y0
  const len = dx * dx + dy * dy
  return (x, y) => {
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len))
    return Math.hypot(x - (x0 + dx * t), y - (y0 + dy * t)) <= w / 2
  }
}
function polygon(points) {
  return (x, y) => {
    let inside = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i]
      const [xj, yj] = points[j]
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
    return inside
  }
}
const star = (n, cx, cy, outer, inner, turn = -Math.PI / 2) => polygon(Array.from({ length: n * 2 }, (_, i) => {
  const r = i % 2 === 0 ? outer : inner
  const a = turn + (i * Math.PI) / n
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]
}))
const union = (...shapes) => (x, y) => shapes.some((s) => s(x, y))
const minus = (shape, ...holes) => (x, y) => shape(x, y) && !holes.some((h) => h(x, y))
const shift = (shape, dx, dy, k = 1) => (x, y) => shape((x - dx) / k, (y - dy) / k)

// 基本图形
const blade = union(segment(-0.42, 0.42, 0.42, -0.42, 0.2), segment(-0.5, 0.12, -0.12, 0.5, 0.14), polygon([[0.3, -0.54], [0.54, -0.54], [0.54, -0.3]]))
const shield = polygon([[-0.48, -0.5], [0.48, -0.5], [0.48, 0.02], [0, 0.56], [-0.48, 0.02]])
const shieldCracked = minus(shield, segment(-0.1, -0.6, 0.14, 0.62, 0.12))
const burst = star(8, 0, 0, 0.56, 0.26)
const star5 = star(5, 0, 0.04, 0.56, 0.24)
const drop = union(circle(0, 0.16, 0.34), polygon([[-0.31, 0.04], [0, -0.58], [0.31, 0.04]]))
const flame = union(circle(0, 0.2, 0.32), polygon([[-0.3, 0.08], [-0.06, -0.62], [0.08, -0.2], [0.22, -0.42], [0.3, 0.08]]))
const heart = union(circle(-0.22, -0.12, 0.26), circle(0.22, -0.12, 0.26), polygon([[-0.47, -0.04], [0.47, -0.04], [0, 0.5]]))
const bars = union(rect(-0.46, -0.44, 0.46, -0.24), rect(-0.46, -0.1, 0.46, 0.1), rect(-0.46, 0.24, 0.46, 0.44))
const arrow = union(rect(-0.5, -0.1, 0.12, 0.1), polygon([[0.06, -0.36], [0.54, 0], [0.06, 0.36]]))
const diamond = polygon([[0, -0.56], [0.46, 0], [0, 0.56], [-0.46, 0]])
const bullseye = union(ring(0, 0, 0.44, 0.14), circle(0, 0, 0.16))
const slash = segment(-0.5, 0.5, 0.5, -0.5, 0.14)
const prohibited = (shape) => union(minus(shape, segment(-0.5, 0.5, 0.5, -0.5, 0.3)), slash)

const GLYPHS = {
  atk: blade,
  def: shield,
  damage: burst,
  'finisher-damage': star5,
  'avatar-damage': union(ring(0, 0, 0.5, 0.1), shift(star5, 0, 0, 0.66)),
  resist: union(ring(0, 0, 0.44, 0.14), rect(-0.08, -0.26, 0.08, 0.26), rect(-0.26, -0.08, 0.26, 0.08)),
  'gather-mp': union(shift(drop, 0.1, 0, 0.9), circle(-0.38, 0.34, 0.12)),
  'mp-gain': union(shift(drop, -0.08, 0, 0.9), rect(0.3, 0.06, 0.38, 0.42), rect(0.16, 0.2, 0.52, 0.28)),
  'mp-gain-high': union(shift(drop, -0.22, 0.06, 0.72), shift(drop, 0.24, -0.06, 0.72)),
  'built-damage': bars,
  'pierce-damage': arrow,
  'build-card-damage': union(diamond, rect(-0.56, 0.42, 0.56, 0.52)),
  'atk-element': shift(blade, 0.08, -0.06, 0.86),
  'dying-atk': union(shift(blade, 0.1, -0.08, 0.8), shift(heart, -0.34, 0.34, 0.36)),
  'dying-def': union(shift(shield, 0.08, -0.06, 0.82), shift(heart, -0.36, 0.36, 0.36)),
  'pierce-taken': union(bullseye, segment(-0.6, 0, -0.18, 0, 0.12)),
  'built-taken': union(ring(0, 0, 0.5, 0.1), shift(bars, 0, 0, 0.58)),
  'resist-element': shift(shieldCracked, 0.08, -0.06, 0.86),
  'damage-taken': union(ring(0, 0, 0.5, 0.1), shift(burst, 0, 0, 0.62)),
  poison: union(circle(-0.16, 0.18, 0.28), circle(0.26, -0.12, 0.18), circle(0.1, -0.44, 0.1)),
  burn: flame,
  curse: union(minus(polygon([[0, -0.54], [0.54, 0.44], [-0.54, 0.44]]), polygon([[0, -0.26], [0.3, 0.3], [-0.3, 0.3]])), circle(0, 0.12, 0.09)),
  charm: heart,
  stun: polygon([[0.14, -0.6], [-0.36, 0.06], [-0.02, 0.06], [-0.16, 0.6], [0.36, -0.08], [0.02, -0.08]]),
  bind: union(ring(-0.2, 0, 0.3, 0.13), ring(0.2, 0, 0.3, 0.13)),
  fog: union(circle(-0.24, 0.06, 0.24), circle(0.06, -0.08, 0.3), circle(0.3, 0.1, 0.2), rect(-0.48, 0.1, 0.5, 0.3)),
  darkness: minus(circle(0, 0, 0.5), circle(0.26, -0.16, 0.42)),
  illusion: union(minus(polygon([[-0.56, 0], [0, -0.34], [0.56, 0], [0, 0.34]]), circle(0, 0, 0.2)), circle(0, 0, 0.1)),
  'skill-seal': union(rect(-0.36, -0.04, 0.36, 0.5), minus(ring(0, -0.12, 0.24, 0.12), rect(-0.4, -0.06, 0.4, 0.4))),
  'finisher-seal': prohibited(star5),
  weak: minus(ring(0, 0, 0.42, 0.18), polygon([[0.04, -0.6], [0.2, -0.6], [-0.04, 0.6], [-0.2, 0.6]])),
  'no-hp-recovery': prohibited(heart),
  'no-mp-recovery': prohibited(drop),
}

// —— 强化状态（Q100）：主图形放大居中，附带的小图形放在右上角（右下角留给回合角标） ——
const small = (shape, dx = 0.34, dy = -0.36, k = 0.42) => shift(shape, dx, dy, k)
const plusMark = (cx, cy, r = 0.16, w = 0.07) => union(rect(cx - w, cy - r, cx + w, cy + r), rect(cx - r, cy - w, cx + r, cy + w))
const upArrow = polygon([[0.2, -0.2], [0.42, -0.56], [0.64, -0.2]])
const chevron = (cx, dir = 1, k = 0.3) => polygon([[cx - k * dir, -k], [cx, -k], [cx + k * dir, 0], [cx, k], [cx - k * dir, k], [cx, 0]])
const ringOf = (r, w) => ring(0, 0, r, w)
const sparkle = star(4, 0, 0, 0.58, 0.16)
const hexagon = (r) => polygon(Array.from({ length: 6 }, (_, i) => [Math.cos((Math.PI / 3) * i + Math.PI / 6) * r, Math.sin((Math.PI / 3) * i + Math.PI / 6) * r]))
const shieldHollow = minus(shield, shift(shield, 0, -0.02, 0.62))
const tag = polygon([[-0.24, -0.2], [0.14, -0.2], [0.3, 0], [0.14, 0.2], [-0.24, 0.2]])
const lock = union(rect(-0.3, -0.02, 0.3, 0.42), minus(ring(0, -0.1, 0.2, 0.1), rect(-0.4, -0.06, 0.4, 0.4)))
const swapArrows = union(rect(-0.46, -0.3, 0.2, -0.14), polygon([[0.14, -0.46], [0.5, -0.22], [0.14, 0.02]]), rect(-0.2, 0.14, 0.46, 0.3), polygon([[-0.14, -0.02], [-0.5, 0.22], [-0.14, 0.46]]))
const provokeMark = union(ringOf(0.24, 0.1), ...[0, 1, 2, 3].map((i) => {
  const a = (Math.PI / 2) * i
  const p = (r, t) => [Math.cos(a + t) * r, Math.sin(a + t) * r]
  return polygon([p(0.36, 0), p(0.6, 0.22), p(0.6, -0.22)])
}))
const pillar = union(rect(-0.14, -0.5, 0.14, 0.3), polygon([[-0.42, 0.52], [0.42, 0.52], [0.24, 0.28], [-0.24, 0.28]]), rect(-0.3, -0.58, 0.3, -0.44))
const ENHANCE_GLYPHS = {
  'damage-up': union(shift(burst, -0.1, 0.1, 0.8), upArrow),
  'damage-cut': minus(shield, rect(-0.3, -0.06, 0.3, 0.08)),
  'damage-up-ailing': union(shift(burst, -0.1, 0.1, 0.78), small(GLYPHS.poison, 0.38, -0.38, 0.4)),
  'damage-up-tag': union(shift(burst, -0.1, 0.1, 0.78), small(tag, 0.4, -0.42, 0.9)),
  'cut-gather': minus(shield, circle(0, -0.08, 0.2)),
  'cut-pierce': minus(shield, shift(arrow, 0, -0.06, 0.48)),
  'cut-finisher': minus(shield, shift(star5, 0, -0.06, 0.46)),
  'cut-element': minus(shift(shield, 0.08, -0.06, 0.86), rect(-0.2, -0.12, 0.36, 0.0)),
  'regen-hp': union(shift(heart, -0.08, 0.08, 0.84), plusMark(0.46, -0.44)),
  'regen-mp': union(shift(drop, -0.08, 0.06, 0.84), ring(0.4, -0.42, 0.14, 0.08)),
  'weak-hit-mp': union(shift(drop, -0.12, 0.08, 0.8), small(bullseye, 0.4, -0.42, 0.42)),
  'hit-mp': union(shift(drop, -0.12, 0.08, 0.8), small(burst, 0.4, -0.42, 0.46)),
  'pierce-mp': union(shift(drop, -0.12, 0.08, 0.8), small(arrow, 0.4, -0.42, 0.46)),
  'ignore-def': union(shieldHollow, segment(-0.62, 0.1, 0.62, 0.1, 0.12), polygon([[0.46, -0.06], [0.7, 0.1], [0.46, 0.26]])),
  counter: swapArrows,
  chase: union(chevron(-0.18), chevron(0.26)),
  provoke: provokeMark,
  protect: union(shift(shield, -0.12, 0.06, 0.8), shift(shieldHollow, 0.2, -0.12, 0.62)),
  'protect-dying': union(shift(shield, -0.08, 0.06, 0.84), small(heart, 0.4, -0.42, 0.42)),
  'protect-ward': union(shift(shield, -0.08, 0.06, 0.84), small(diamond, 0.42, -0.42, 0.4)),
  endure: pillar,
  'sure-hit': union(bullseye, segment(-0.62, 0, -0.34, 0, 0.08), segment(0.34, 0, 0.62, 0, 0.08), segment(0, -0.62, 0, -0.34, 0.08), segment(0, 0.34, 0, 0.62, 0.08)),
  'counter-block': prohibited(swapArrows),
  'provoke-ignore': prohibited(provokeMark),
  'ailment-guard': union(hexagon(0.56), small(circle(0, 0, 0.5), 0, 0, 0.3)),
  'crit-guard': union(shift(shield, -0.08, 0.06, 0.84), small(sparkle, 0.42, -0.42, 0.48)),
  'debuff-guard': union(shift(shield, -0.08, 0.06, 0.84), small(polygon([[-0.4, -0.3], [0.4, -0.3], [0, 0.36]]), 0.42, -0.42, 0.46)),
  'trio-build-plus': union(shift(bars, -0.1, 0.06, 0.8), plusMark(0.46, -0.44)),
  variable: union(circle(0, -0.3, 0.2), circle(-0.28, 0.2, 0.2), circle(0.28, 0.2, 0.2), ringOf(0.56, 0.08)),
  crit: sparkle,
  evade: union(rect(-0.56, -0.34, 0.1, -0.2), rect(-0.4, -0.07, 0.26, 0.07), rect(-0.56, 0.2, 0.1, 0.34), chevron(0.36, 1, 0.24)),
  'ignore-cut': prohibited(shield),
  'build-keep': union(shift(bars, -0.1, 0.08, 0.8), small(lock, 0.42, -0.42, 0.5)),
  barrier: minus(hexagon(0.6), hexagon(0.44)),
  'debuff-reflect': union(rect(-0.08, -0.58, 0.08, 0.58), chevron(-0.36, -1, 0.26), polygon([[0.2, -0.3], [0.56, 0], [0.2, 0.3]])),
  survive: union(ringOf(0.56, 0.08), shift(heart, 0, 0.02, 0.7)),
  'cooldown-haste': union(ring(-0.13, 0, 0.42, 0.1), segment(-0.13, 0, -0.13, -0.25, 0.1), segment(-0.13, 0, 0.08, 0.12, 0.1), chevron(0.34, 1, 0.25), chevron(0.56, 1, 0.25)),
}
for (const a of INFLICTABLE) ENHANCE_GLYPHS[`inflict-${a}`] = union(shift(blade, -0.26, 0.24, 0.6), small(GLYPHS[a], 0.3, -0.3, 0.56))
for (const a of IMMUNIZABLE) ENHANCE_GLYPHS[`immune-${a}`] = union(minus(shift(GLYPHS[a], 0, 0, 0.62), segment(-0.5, 0.5, 0.5, -0.5, 0.22)), ringOf(0.58, 0.1), segment(-0.42, 0.42, 0.42, -0.42, 0.1))
Object.assign(GLYPHS, ENHANCE_GLYPHS)

const CATEGORY = {
  buff: { top: hex('#ff9a4a'), bottom: hex('#d23f2a'), edge: hex('#7a1d12') },
  debuff: { top: hex('#5aa0f5'), bottom: hex('#2350b5'), edge: hex('#10265e') },
  ailment: { top: hex('#b276ea'), bottom: hex('#6a2fb0'), edge: hex('#33145a') },
  enhance: { top: hex('#ffd84a'), bottom: hex('#d99a0b'), edge: hex('#6e4a05') },
  survive: { top: hex('#6fdc8c'), bottom: hex('#239a4f'), edge: hex('#0f4a25') },
}
const ELEMENT = { fire: '#ff5a3c', water: '#3cb4ff', wood: '#4ccc5a', light: '#ffe066', dark: '#3a2a6e' }

const roundSquare = (x, y) => {
  const r = 0.34
  const ax = Math.max(Math.abs(x) - (1 - r), 0)
  const ay = Math.max(Math.abs(y) - (1 - r), 0)
  return ax * ax + ay * ay <= r * r
}
const up = polygon([[-0.86, -0.5], [-0.66, -0.86], [-0.46, -0.5]])
const down = polygon([[-0.86, -0.84], [-0.46, -0.84], [-0.66, -0.48]])

function icon(effect, key) {
  const element = /-(fire|water|wood|light|dark)$/.exec(key)?.[1]
  const glyph = GLYPHS[element ? key.replace(element, 'element') : key]
  if (!glyph) throw new Error(`没有图形：${effect}-${key}`)
  const c = key === 'survive' ? CATEGORY.survive : CATEGORY[effect]
  const corner = effect === 'buff' ? up : effect === 'debuff' ? down : undefined
  const dot = element ? circle(-0.6, 0.6, 0.22) : undefined
  const dotRing = element ? circle(-0.6, 0.6, 0.3) : undefined
  const n = SIZE * SS
  const png = new PNG({ width: SIZE, height: SIZE })
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let acc = [0, 0, 0]
      let alpha = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = ((px * SS + sx + 0.5) / n) * 2 - 1
          const y = ((py * SS + sy + 0.5) / n) * 2 - 1
          if (!roundSquare(x, y)) continue
          let color = mix(c.top, c.bottom, (y + 1) / 2)
          if (!roundSquare(x * 1.06, y * 1.06)) color = c.edge
          else if (dotRing?.(x, y)) color = dot(x, y) ? hex(ELEMENT[element]) : [255, 255, 255]
          else if (glyph(x, y) || corner?.(x, y)) color = [255, 255, 255]
          else if (glyph(x - 0.06, y - 0.06)) color = mix(color, c.edge, 0.55)
          acc = acc.map((v, i) => v + color[i])
          alpha++
        }
      }
      const i = (py * SIZE + px) * 4
      const k = alpha || 1
      png.data[i] = Math.round(acc[0] / k)
      png.data[i + 1] = Math.round(acc[1] / k)
      png.data[i + 2] = Math.round(acc[2] / k)
      png.data[i + 3] = Math.round((alpha / (SS * SS)) * 255)
    }
  }
  return PNG.sync.write(png)
}

let count = 0
const enhanceKeys = [...ENHANCES, ...INFLICTABLE.map((a) => `inflict-${a}`), ...IMMUNIZABLE.map((a) => `immune-${a}`)]
for (const [effect, keys] of [['buff', BUFFS], ['debuff', DEBUFFS], ['ailment', AILMENTS], ['enhance', enhanceKeys]]) {
  for (const key of keys) {
    writeFileSync(join(out, `${effect}-${key}.png`), icon(effect, key))
    count++
  }
}
console.log('已生成状态图标', count, '张')
