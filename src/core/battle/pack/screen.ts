// 内置战斗包的战斗界面 core:battle（设计文稿附录 D Q73、Q96、Q97）：界面跟着战斗包走，由 Battle 根插件经 ui:screen@1 登记。
// 战场画在舞台的独立场景里（stage:scenes，不动剧情舞台）：背景与双方 3×3 站位的立绘；血条、伤害数字、手牌与按钮是叠在上面的 DOM，
// 走皮肤管线（battle.* 皮肤名）。只读 battle:state、只经 battle:host 提交；结算后显示结果，玩家点「继续」退栈回剧情。
// Esc／Android 返回键在战斗中开关菜单、不退出战斗（外壳不对 core:battle 退栈）。
import type { BattleResult, BattleSnapshot } from '../runtime'
import { finisherKind, gaugesAfter, type Pick as Choice } from './engine'
import { alive, type LogEntry, type PackState, type UnitState } from './state'
import type { CardKind, PierceDirection } from './data'

interface Scene {
  bg(asset: string | null, options?: { ms?: number }): Promise<void>
  cast(cmd: Record<string, unknown>): Promise<void>
  dispose(): void
}
export interface BattleScreenDeps {
  host: { dispatch(action: { kind: 'turn'; actions: readonly Choice[] }): Promise<void>; settle(): Promise<BattleResult> }
  state: { snapshot(): BattleSnapshot }
  /** stage:scenes；取不到时只画 DOM。 */
  scenes(): { create(container: unknown): Scene } | undefined
  /** 演出等待（测试里给 0）；随界面撤下中止。 */
  delay(ms: number, signal: AbortSignal): Promise<void>
  warn(message: string): void
}

type Attrs = Record<string, string | boolean | undefined | ((event: Event) => void)>
function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Attrs = {}, ...children: Array<Node | string | false | undefined>): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (typeof v === 'function') node.addEventListener(k.slice(2), v)
    else if (v === true) node.setAttribute(k, '')
    else node.setAttribute(k, v)
  }
  for (const c of children) if (c !== false && c !== undefined) node.append(c)
  return node
}

const KIND_LABEL: Readonly<Record<CardKind, string>> = { gather: '聚能', pierce: '贯穿', build: '蓄势' }
const DIRECTION_LABEL: Readonly<Record<PierceDirection, string>> = { row: '横', column: '纵', slash: '斜', backslash: '反斜' }
const cardLabel = (kind: CardKind, direction?: PierceDirection) => `${KIND_LABEL[kind]}${direction ? `·${DIRECTION_LABEL[direction]}` : ''}`

/** 站位 → 舞台上的位置（Q97 的 y 与 scale）：我方在左、敌方在右，上方的行更远、更小，每往下一行向中间错开一些成斜向纵深。 */
export function placement(u: Pick<UnitState, 'side' | 'cell'>): { x: number; y: number; scale: number } {
  const row = Math.floor(u.cell / 3)
  const col = u.cell % 3
  const y = 0.5 + row * 0.17
  const scale = 0.62 + row * 0.12
  const x = u.side === 'ally' ? 0.07 + col * 0.1 + row * 0.05 : 0.93 - col * 0.1 - row * 0.05
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000, scale: Math.round(scale * 1000) / 1000 }
}

const percent = (n: number) => `${Math.round(n * 10000) / 100}%`

export function battleScreen(deps: BattleScreenDeps) {
  return {
    screen: 'core:battle',
    render(container: unknown, options: { readonly params: Readonly<Record<string, unknown>>; navigate(name: string, params?: Record<string, unknown>): void; back(): boolean }): () => void {
      const host = container as HTMLElement
      const doc = host.ownerDocument
      const ac = new AbortController()
      const read = (): PackState | undefined => {
        const s = deps.state.snapshot()
        return s.status === 'idle' ? undefined : (s.frame.data as unknown as PackState)
      }
      const status = () => deps.state.snapshot().status

      // 合成器会改写挂载点的定位：给它一个铺满战场的内层，外层负责铺满
      const stageMount = el(doc, 'div', { class: 'mr-battle-stage-mount' })
      const stageBox = el(doc, 'div', { class: 'mr-battle-stage' }, stageMount)
      const hud = el(doc, 'div', { class: 'mr-battle-hud' })
      const banner = el(doc, 'div', { class: 'mr-battle-banner', 'data-skin': 'battle.banner', 'aria-live': 'polite', hidden: true })
      const field = el(doc, 'div', { class: 'mr-battle-field', 'data-skin': 'battle.field' }, stageBox, hud, banner)
      const info = el(doc, 'div', { class: 'mr-battle-info', 'data-skin': 'battle.info', 'aria-live': 'polite' })
      const team = el(doc, 'div', { class: 'mr-battle-team', 'data-skin': 'battle.team' })
      const hand = el(doc, 'div', { class: 'mr-battle-hand', 'data-skin': 'battle.hand', role: 'group', 'aria-label': '手牌' })
      const picked = el(doc, 'div', { class: 'mr-battle-picked', 'data-skin': 'battle.picked', role: 'group', 'aria-label': '已选的三张' })
      const go = el(doc, 'button', { class: 'mr-battle-go', type: 'button', 'data-skin': 'battle.button.go', onclick: () => void submit() }, '出击')
      const menuButton = el(doc, 'button', { class: 'mr-battle-menu-btn', type: 'button', 'data-skin': 'battle.button.menu', onclick: () => toggleMenu() }, '菜单')
      const controls = el(doc, 'div', { class: 'mr-battle-controls' }, picked, go, menuButton)
      const root = el(doc, 'div', { class: 'mr-battle', 'data-skin': 'battle.frame' }, field, info, team, hand, controls)
      host.append(root)

      let picks: Choice[] = []
      let target: string | undefined
      let busy = false
      let menu: HTMLElement | undefined
      /** 正在播放的这一回合里各单位的血量（逐条伤害扣减）。 */
      let shownHp = new Map<string, number>()
      let scene: Scene | undefined

      // —— 舞台：独立场景（Q97） ——
      const castUnit = (u: UnitState) => {
        if (!scene || !u.portrait) return
        const p = placement(u)
        scene.cast({ id: u.id, action: 'show', asset: u.portrait, position: p.x, y: p.y, scale: p.scale, layer: Math.floor(u.cell / 3) }).catch((error: unknown) => deps.warn(`立绘未能上台：${u.portrait}（${String((error as Error)?.message ?? error)}）`))
      }
      const initial = read()
      try {
        scene = deps.scenes()?.create(stageMount)
      } catch (error) {
        deps.warn(`战场舞台未能开启：${String((error as Error)?.message ?? error)}`)
      }
      if (scene && initial) {
        if (initial.background) scene.bg(initial.background).catch((error: unknown) => deps.warn(`战斗背景未能显示：${String((error as Error)?.message ?? error)}`))
        for (const u of initial.units) if (alive(u)) castUnit(u)
      }

      // —— 画面 ——
      const enemiesAlive = (s: PackState) => s.units.filter((u) => u.side === 'enemy' && alive(u))
      const unitName = (s: PackState, id: string) => s.units.find((u) => u.id === id)?.name ?? id
      function drawHud(s: PackState) {
        if (!target || !enemiesAlive(s).some((u) => u.id === target)) target = enemiesAlive(s)[0]?.id
        const plates = s.units.filter((u) => alive(u) || shownHp.has(u.id)).map((u) => {
          const p = placement(u)
          const hp = shownHp.get(u.id) ?? u.hp
          const enemy = u.side === 'enemy'
          const bar = el(doc, 'span', { class: 'mr-battle-hp', 'data-skin': 'battle.unit.hp' }, el(doc, 'span', { class: 'mr-battle-hp-fill', 'data-skin': 'battle.unit.hp.fill', style: `width: ${percent(Math.max(0, hp) / u.maxHp)}` }))
          const body = [
            el(doc, 'span', { class: 'mr-battle-unit-name' }, u.name),
            bar,
            !u.portrait && el(doc, 'span', { class: 'mr-battle-unit-placeholder', 'data-skin': 'battle.unit.placeholder', 'aria-hidden': 'true' }, u.name.slice(0, 1)),
          ]
          const attrs: Attrs = {
            class: `mr-battle-unit ${enemy ? 'enemy' : 'ally'}${enemy && u.id === target ? ' active' : ''}${hp <= 0 ? ' down' : ''}`,
            'data-skin': 'battle.unit', 'data-unit': u.id, style: `left: ${percent(p.x)}; top: ${percent(p.y)}`,
            title: `${u.name}　HP ${Math.max(0, hp)}／${u.maxHp}`,
          }
          return enemy
            ? el(doc, 'button', { ...attrs, type: 'button', 'aria-pressed': String(u.id === target), disabled: busy || !alive(u), onclick: () => { target = u.id; draw() } }, ...body)
            : el(doc, 'div', attrs, ...body)
        })
        hud.replaceChildren(...plates)
      }
      function drawTeam(s: PackState) {
        const gauges = gaugesAfter(s, picks)
        const usedFinisher = new Set(picks.flatMap((p) => ('finisher' in p ? [p.finisher] : 'avatar' in p ? [p.avatar] : [])))
        team.replaceChildren(...s.units.filter((u) => u.side === 'ally').map((u) => {
          const kind = finisherKind({ state: s }, u)
          const mp = Math.floor(u.mp10 / 10)
          const finisher = kind && el(doc, 'button', {
            class: 'mr-battle-finisher', type: 'button', 'data-skin': 'battle.member.finisher',
            disabled: busy || picks.length >= 3 || usedFinisher.has(u.id) || !target,
            onclick: () => { addPick(kind === 'avatar' ? { avatar: u.id, target: target! } : { finisher: u.id, target: target! }) },
          }, kind === 'avatar' ? '化身技' : '秘技')
          return el(doc, 'div', { class: `mr-battle-member${alive(u) ? '' : ' down'}`, 'data-skin': 'battle.member' },
            el(doc, 'span', { class: 'mr-battle-member-name' }, u.name),
            el(doc, 'span', { class: 'mr-battle-member-stat' }, `HP ${u.hp}`),
            el(doc, 'span', { class: 'mr-battle-member-stat' }, `MP ${mp}／${u.mpCap10 / 10}`),
            u.stacks > 0 && el(doc, 'span', { class: 'mr-battle-member-stat' }, `蓄势 ${u.stacks}`),
            el(doc, 'span', { class: 'mr-battle-member-stat', title: '接力槽' }, `接力 ${gauges.get(u.id) ?? 0}／${s.ruleset.relayGauge}`),
            finisher)
        }))
      }
      function drawHand(s: PackState) {
        const used = new Set(picks.flatMap((p) => ('hand' in p ? [p.hand] : [])))
        hand.replaceChildren(...s.hand.map((h, i) => {
          const owner = s.units.find((u) => u.id === h.owner)!
          const card = owner.cards[h.card]!
          return el(doc, 'button', {
            class: `mr-battle-card ${card.kind}${used.has(i) ? ' active' : ''}`, type: 'button', 'data-skin': 'battle.card',
            'aria-pressed': String(used.has(i)), disabled: busy || used.has(i) || picks.length >= 3 || !target,
            onclick: () => addPick({ hand: i, target: target! }),
          }, el(doc, 'span', { class: 'mr-battle-card-kind' }, cardLabel(card.kind, card.direction)), el(doc, 'span', { class: 'mr-battle-card-owner' }, owner.name))
        }))
      }
      function drawPicked(s: PackState) {
        const slots = [0, 1, 2].map((i) => {
          const p = picks[i]
          if (!p) return el(doc, 'span', { class: 'mr-battle-slot empty', 'data-skin': 'battle.picked.slot' }, `第 ${i + 1} 张`)
          let label: string
          let relay: HTMLElement | undefined
          if ('hand' in p) {
            const h = s.hand[p.hand]!
            const owner = s.units.find((u) => u.id === h.owner)!
            const card = owner.cards[h.card]!
            label = `${cardLabel(card.kind, card.direction)}·${owner.name}`
            // 接力：原主的接力槽在选这张之前已满（选中即变，按顺序推算），可交给另一位存活的我方单位
            const before = gaugesAfter(s, picks.slice(0, i))
            if ((before.get(owner.id) ?? 0) >= s.ruleset.relayGauge) {
              const others = s.units.filter((u) => u.side === 'ally' && alive(u) && u.id !== owner.id)
              const next = () => {
                const list = [undefined, ...others.map((u) => u.id)]
                const at = list.indexOf(p.relayTo)
                const to = list[(at + 1) % list.length]
                picks[i] = to === undefined ? { hand: p.hand, target: p.target } : { hand: p.hand, target: p.target, relayTo: to }
                // 后面几张的接力资格随之变化：已不合格的接力撤掉
                for (let j = i + 1; j < picks.length; j++) {
                  const q = picks[j]!
                  if ('hand' in q && q.relayTo && (gaugesAfter(s, picks.slice(0, j)).get(s.hand[q.hand]!.owner) ?? 0) < s.ruleset.relayGauge) picks[j] = { hand: q.hand, target: q.target }
                }
                draw()
              }
              relay = el(doc, 'button', { class: `mr-battle-relay${p.relayTo ? ' active' : ''}`, type: 'button', 'data-skin': 'battle.relay', disabled: busy, 'aria-pressed': String(!!p.relayTo), onclick: next },
                p.relayTo ? `接力 → ${unitName(s, p.relayTo)}` : '接力')
            }
          } else {
            const id = 'finisher' in p ? p.finisher : p.avatar
            label = `${'finisher' in p ? '秘技' : '化身技'}·${unitName(s, id)}`
          }
          return el(doc, 'span', { class: 'mr-battle-slot', 'data-skin': 'battle.picked.slot' },
            el(doc, 'button', { class: 'mr-battle-slot-card', type: 'button', 'data-skin': 'battle.picked.card', disabled: busy, title: '撤回这一张', onclick: () => { picks.splice(i, 1); draw() } }, `${label} → ${unitName(s, p.target)}`),
            relay)
        })
        picked.replaceChildren(...slots)
        go.disabled = busy || picks.length !== 3
      }
      function draw() {
        const s = read()
        if (!s) {
          info.textContent = '战斗尚未开始'
          return
        }
        if (!busy) info.textContent = `第 ${s.turn} 回合　选 3 张出击；点敌方单位改目标${target ? `（当前：${unitName(s, target)}）` : ''}`
        drawHud(s)
        drawTeam(s)
        drawHand(s)
        drawPicked(s)
      }
      function addPick(p: Choice) {
        if (busy || picks.length >= 3) return
        picks.push(p)
        draw()
      }

      // —— 提交与演出 ——
      const say = async (text: string, ms = 600) => {
        banner.textContent = text
        banner.hidden = false
        await deps.delay(ms, ac.signal)
        banner.hidden = true
      }
      async function play(before: PackState, after: PackState) {
        shownHp = new Map(before.units.map((u) => [u.id, u.hp]))
        for (const entry of after.log as LogEntry[]) {
          if (ac.signal.aborted) return
          switch (entry.t) {
            case 'combo': {
              const parts = [entry.solo && '独奏', entry.trio && `${KIND_LABEL[entry.trio]}三连`].filter(Boolean)
              if (parts.length) await say(parts.join('　'))
              break
            }
            case 'relay': await say(`接力：${unitName(after, entry.from)} → ${unitName(after, entry.to)}`, 450); break
            case 'act': {
              const actor = after.units.find((u) => u.id === entry.actor)!
              const p = placement(actor)
              const step = actor.side === 'ally' ? 0.03 : -0.03
              hud.querySelector(`[data-unit="${entry.actor}"]`)?.classList.add('acting')
              if (scene && actor.portrait) await scene.cast({ id: actor.id, action: 'move', position: p.x + step, ms: 120 }).catch(() => {})
              await deps.delay(160, ac.signal)
              if (scene && actor.portrait) await scene.cast({ id: actor.id, action: 'move', position: p.x, ms: 120 }).catch(() => {})
              hud.querySelector(`[data-unit="${entry.actor}"]`)?.classList.remove('acting')
              break
            }
            case 'damage': {
              shownHp.set(entry.target, (shownHp.get(entry.target) ?? 0) - entry.amount)
              drawHud(after)
              const plate = hud.querySelector(`[data-unit="${entry.target}"]`)
              plate?.append(el(doc, 'span', { class: 'mr-battle-popup', 'data-skin': 'battle.popup' }, String(entry.amount)))
              await deps.delay(220, ac.signal)
              break
            }
            case 'down': {
              const u = after.units.find((x) => x.id === entry.unit)
              if (scene && u?.portrait) scene.cast({ id: entry.unit, action: 'hide', transition: 'core:fade', ms: 300 }).catch(() => {})
              await deps.delay(200, ac.signal)
              break
            }
            case 'turn': info.textContent = `第 ${entry.turn} 回合`; break
            default: break
          }
        }
        shownHp = new Map()
      }
      async function submit() {
        const before = read()
        if (busy || picks.length !== 3 || !before) return
        busy = true
        draw()
        try {
          await deps.host.dispatch({ kind: 'turn', actions: picks })
          picks = []
          const after = read()
          if (after) await play(before, after)
        } catch (error) {
          if (ac.signal.aborted) return
          info.textContent = `这一组出不了：${String((error as Error)?.message ?? error)}`
          busy = false
          draw()
          return
        }
        if (ac.signal.aborted) return
        busy = false
        draw()
        if (status() === 'ended') await finish()
      }
      async function finish() {
        let result: BattleResult
        try {
          result = await deps.host.settle()
        } catch (error) {
          info.textContent = `结算失败：${String((error as Error)?.message ?? error)}`
          return
        }
        const win = (result as { outcome?: unknown }).outcome === 'win'
        const cont = el(doc, 'button', { class: 'btn primary', type: 'button', 'data-skin': 'battle.button.continue', onclick: () => options.back() }, '继续')
        root.append(el(doc, 'div', { class: `mr-battle-result ${win ? 'win' : 'lose'}`, 'data-skin': 'battle.result', role: 'dialog', 'aria-label': '战斗结果' },
          el(doc, 'p', { class: 'mr-battle-result-title', 'data-skin': 'battle.result.title' }, win ? '胜利' : '败北'),
          el(doc, 'p', { class: 'mr-battle-result-sub' }, `用了 ${String((result as { turns?: unknown }).turns ?? '?')} 回合`),
          cont))
        for (const b of root.querySelectorAll<HTMLButtonElement>('.mr-battle-controls button, .mr-battle-hand button, .mr-battle-team button, .mr-battle-hud button')) b.disabled = true
        cont.focus()
      }

      // —— 菜单与返回键 ——
      function toggleMenu() {
        if (menu) {
          menu.remove()
          menu = undefined
          return
        }
        const resume = el(doc, 'button', { class: 'btn primary', type: 'button', 'data-skin': 'battle.menu.button', onclick: () => toggleMenu() }, '继续战斗')
        menu = el(doc, 'div', { class: 'mr-battle-menu', 'data-skin': 'battle.menu', role: 'dialog', 'aria-label': '战斗菜单' },
          resume,
          el(doc, 'button', { class: 'btn', type: 'button', 'data-skin': 'battle.menu.button', onclick: () => { toggleMenu(); options.navigate('core:settings') } }, '设置'))
        root.append(menu)
        resume.focus()
      }
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !root.isConnected || root.closest('[hidden]')) return
        event.preventDefault()
        // 结算画面上返回键等于「继续」
        if (root.querySelector('.mr-battle-result')) options.back()
        else toggleMenu()
      }
      doc.addEventListener('keydown', onKey)

      draw()
      // 打开时就已分出胜负（不该发生，保险起见）：直接结算
      if (status() === 'ended') void finish()
      return () => {
        ac.abort()
        doc.removeEventListener('keydown', onKey)
        scene?.dispose()
        root.remove()
      }
    },
  }
}

/** 演出等待：到点或中止即返回。 */
export const waitFor = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (ms <= 0 || signal.aborted) return resolve()
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})
