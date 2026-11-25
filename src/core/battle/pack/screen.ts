// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 内置战斗包的战斗界面 core:battle（设计文稿附录 D Q73、Q96、Q97）：界面跟着战斗包走，由 Battle 根插件经 ui:screen@1 登记。
// 战场画在舞台的独立场景里（stage:scenes，不动剧情舞台）：背景与双方 3×3 站位的立绘；血条、伤害数字、手牌与按钮是叠在上面的 DOM，
// 走皮肤管线（battle.* 皮肤名）。只读 battle:state、只经 battle:host 提交；结算后显示结果，玩家点「继续」退栈回剧情。
// Esc／Android 返回键在战斗中开关菜单、不退出战斗（外壳不对 core:battle 退栈）。
// 增减益、异常与强化状态（Q99、Q100）在名牌上画成不带字的图标（内置资源包的 PNG，资源包可同名替换），角上标剩余回合；
// 点名牌在明细里看全部；屏障叠在血条上。演出播回避、挑衅、保护、反击、追击、暴击、忍耐、生存、回复与复活。
// Q101–Q103 的主动技能在单位栏使用；单体技能先由界面选择任意存活单位，使用不消耗本回合卡组。
// Q109：多格敌方名牌重复点选逐格切换目标格，已选行动显示并提交 targetCell。
// Q111：AUTO 由管线选择整组，界面只提交自动标记；失败停止自动重试，撤下取消等待。
import type { BattleResult, BattleSnapshot } from '../runtime'
import type { RewardGrant } from '../rewards'
import { finisherKind, gaugesAfter, mustPass, AUTO, PASS, type Pick as Choice } from './engine'
import { alive, type LogEntry, type PackState, type UnitState } from './state'
import type { CardKind, PierceDirection } from './data'
import { readInput, standardInputRoute, STORY_INPUT_EVENT } from '../../../shared/input-route'
import { WEAKNESSES, type Stat, type Status } from './effects'
import { controlled, has, statusIcon, turnsLeft } from './status'
import type { SkillAction } from './skills'

interface Scene {
  bg(asset: string | null, options?: { ms?: number }): Promise<void>
  cast(cmd: Record<string, unknown>): Promise<void>
  dispose(): void
}
export interface BattleScreenDeps {
  host: {
    dispatch(action: { kind: 'turn'; actions: readonly (Choice | typeof PASS | typeof AUTO)[] } | { kind: 'immediate'; action: Readonly<Record<string, unknown>> }): Promise<void>
    settle(): Promise<BattleResult>
  }
  state: { snapshot(): BattleSnapshot }
  /** stage:scenes；取不到时只画 DOM。 */
  scenes(): { create(container: unknown): Scene } | undefined
  /** 演出等待（测试里给 0）；随界面撤下中止。 */
  delay(ms: number, signal: AbortSignal): Promise<void>
  warn(message: string): void
  /** 取一张状态图标的显示地址（取不到返回 undefined，改画纯色占位）；dispose 在界面撤下时调用。 */
  icon?(vpath: string): Promise<{ readonly url: string; dispose(): void } | undefined>
  /** 读取结算附带的奖励；已有结果优先，缺失或失败由结算区显示。 */
  reward?(encounter: string, result: BattleResult): RewardGrant | undefined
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

const STAT_LABEL: Readonly<Record<string, string>> = {
  atk: '攻击', def: '防御', damage: '造成伤害', 'finisher-damage': '秘技伤害', 'avatar-damage': '化身技伤害', resist: '异常耐性',
  'gather-mp': '聚能 MP', 'mp-gain': 'MP 获得量', 'mp-gain-high': '高 MP 时 MP 获得量', 'built-damage': '蓄势后伤害', 'pierce-damage': '贯穿伤害',
  'build-card-damage': '蓄势卡伤害', 'atk-fire': '火属性攻击', 'atk-water': '水属性攻击', 'atk-wood': '木属性攻击', 'atk-light': '光属性攻击',
  'atk-dark': '暗属性攻击', 'dying-atk': '濒死时攻击', 'dying-def': '濒死时防御', 'pierce-taken': '受贯穿伤害', 'built-taken': '受蓄势后伤害',
  'resist-water': '水属性耐性', 'resist-light': '光属性耐性', 'resist-dark': '暗属性耐性', 'resist-wood': '木属性耐性', 'damage-taken': '受伤害',
}
const AILMENT_LABEL: Readonly<Record<string, string>> = {
  poison: '毒', burn: '烧伤', curse: '诅咒', charm: '魅惑', stun: '眩晕', bind: '拘束', fog: '雾', darkness: '黑暗', illusion: '幻惑',
  'skill-seal': '技能封印', 'finisher-seal': '秘技封印', weak: '虚弱', 'no-hp-recovery': 'HP 回复禁止', 'no-mp-recovery': 'MP 回复禁止',
}
const ENHANCE_LABEL: Readonly<Record<string, string>> = {
  'damage-up': '伤害上升', 'damage-cut': '伤害削减', 'damage-up-ailing': '敌方异常时伤害上升', 'cut-gather': '聚能伤害削减', 'cut-pierce': '贯穿伤害削减',
  'cut-finisher': '必杀伤害削减', 'cut-fire': '火属性伤害削减', 'cut-water': '水属性伤害削减', 'cut-wood': '木属性伤害削减', 'cut-light': '光属性伤害削减',
  'cut-dark': '暗属性伤害削减', 'regen-hp': '自动回复 HP', 'regen-mp': '自动回复 MP', 'weak-hit-mp': '被弱点攻击时 MP 上升', 'hit-mp': '被攻击时 MP 上升',
  'pierce-mp': '贯穿攻击时 MP 获得', 'ignore-def': '无视防御', counter: '反击', chase: '追击', provoke: '挑衅', protect: '保护', 'protect-dying': '濒死保护',
  'protect-ward': '指定保护', endure: '忍耐', 'sure-hit': '回避无效', 'counter-block': '反击无效', 'provoke-ignore': '无视挑衅', 'ailment-guard': '状态异常无效',
  'crit-guard': '暴击无效', 'debuff-guard': '减益无效', 'trio-build-plus': '蓄势三连加层', variable: '全属性有利', crit: '暴击', evade: '回避',
  'ignore-cut': '无视伤害削减', 'build-keep': '蓄势不消耗', barrier: '屏障', 'debuff-reflect': '减益反射', survive: '生存', 'cooldown-haste': '技能冷却加速',
}
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`
function enhanceLabel(s: Status): string {
  const ailment = s.ailment ? AILMENT_LABEL[s.ailment] ?? s.ailment : ''
  const name = s.key === 'inflict' ? `攻击时附加${ailment}` : s.key === 'immune' ? `${ailment}无效` : s.key === 'damage-up-tag' ? `对「${s.tag}」伤害上升` : ENHANCE_LABEL[s.key] ?? s.key
  const parts: string[] = []
  if (s.chance !== undefined && s.chance < 1) parts.push(`概率 ${pct(s.chance)}`)
  if (s.key === 'counter' || s.key === 'chase') parts.push(`系数 ${s.value}`)
  else if (s.key === 'barrier') parts.push(`剩 ${Math.round(s.value)}`)
  else if (s.key === 'trio-build-plus') parts.push(`+${s.value} 层`)
  else if (['regen-mp', 'weak-hit-mp', 'hit-mp', 'pierce-mp'].includes(s.key)) parts.push(`+${s.value} MP`)
  else if (s.value > 0) parts.push(pct(s.value))
  if (s.key === 'inflict' && s.lasts) parts.push(`附加 ${s.lasts} 回合`)
  if (s.times !== undefined) parts.push(`${Math.round(s.times)} 次`)
  return parts.length ? `${name}（${parts.join('，')}）` : name
}
/** 一条状态的文字说明（只用于提示与明细，图标本身不带字）。 */
export function statusLabel(s: Status): string {
  if (s.effect === 'enhance') return enhanceLabel(s)
  if (s.effect === 'ailment') {
    const name = AILMENT_LABEL[s.key] ?? s.key
    if (s.key === 'weak') return `${name}（每种异常 +${pct(s.value)}）`
    return s.value > 0 ? `${name}（每回合 ${pct(s.value)}）` : name
  }
  const name = STAT_LABEL[s.key] ?? s.key
  if (s.key === 'damage-taken') return `${name}上升 +${s.value}`
  if (WEAKNESSES.includes(s.key as Stat)) return `${name}${s.key.endsWith('-taken') ? '上升' : '下降'} ${pct(s.value)}`
  return `${name}${s.effect === 'buff' ? '上升' : '下降'} ${pct(s.value)}`
}
/** 名牌上最多摆几个图标（同种合成一个），多出的记作「+N」。 */
const PLATE_ICONS = 6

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
      const stageMount = el(doc, 'div', { class: 'adv-battle-stage-mount' })
      const stageBox = el(doc, 'div', { class: 'adv-battle-stage' }, stageMount)
      const hud = el(doc, 'div', { class: 'adv-battle-hud' })
      const banner = el(doc, 'div', { class: 'adv-battle-banner', 'data-skin': 'battle.banner', 'aria-live': 'polite', hidden: true })
      const field = el(doc, 'div', { class: 'adv-battle-field', 'data-skin': 'battle.field' }, stageBox, hud, banner)
      const info = el(doc, 'div', { class: 'adv-battle-info', 'data-skin': 'battle.info', 'aria-live': 'polite' })
      const detail = el(doc, 'div', { class: 'adv-battle-detail', 'data-skin': 'battle.detail', hidden: true })
      const team = el(doc, 'div', { class: 'adv-battle-team', 'data-skin': 'battle.team' })
      const hand = el(doc, 'div', { class: 'adv-battle-hand', 'data-skin': 'battle.hand', role: 'group', 'aria-label': '手牌' })
      const picked = el(doc, 'div', { class: 'adv-battle-picked', 'data-skin': 'battle.picked', role: 'group', 'aria-label': '已选的三张' })
      const go = el(doc, 'button', { class: 'adv-battle-go', type: 'button', 'data-skin': 'battle.button.go', onclick: () => void submit() }, '出击')
      const menuButton = el(doc, 'button', { class: 'adv-battle-menu-btn', type: 'button', 'data-skin': 'battle.button.menu', onclick: () => toggleMenu() }, '菜单')
      const controls = el(doc, 'div', { class: 'adv-battle-controls' }, picked, go, menuButton)
      const root = el(doc, 'div', { class: 'adv-battle', 'data-skin': 'battle.frame' }, field, info, detail, team, hand, controls)
      host.append(root)

      let picks: Choice[] = []
      let target: string | undefined
      let targetCell: number | undefined
      let skillPick: { unit: string; skill: string } | undefined
      let busy = false
      let autoFailed = false
      let menu: HTMLElement | undefined
      let skillPicker: HTMLElement | undefined
      let finished = false
      /** 正在播放的这一回合里各单位的血量（逐条伤害扣减）与状态（逐条更新）。 */
      let shownHp = new Map<string, number>()
      let shownStatuses = new Map<string, readonly Status[]>()
      /** 明细里看的是哪个单位（缺省为当前目标）。 */
      let inspect: string | undefined
      let scene: Scene | undefined
      let lastHud: PackState | undefined
      /** 剩余回合按哪个时刻的回合计数算：演出中先用出卡前的，播到「回合 +1」再换新的。 */
      let clock: PackState | undefined

      // —— 状态图标：按 VPath 取一次、界面撤下时一并释放 ——
      const escapeAttr = (value: string) => typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')
      const icons = new Map<string, { readonly url: string; dispose(): void } | null>()
      const iconUrl = (vpath: string): string | undefined => {
        const hit = icons.get(vpath)
        if (hit !== undefined) return hit?.url
        if (!deps.icon) return undefined
        icons.set(vpath, null)
        deps.icon(vpath).then((got) => {
          if (ac.signal.aborted) return got?.dispose()
          if (!got) {
            icons.delete(vpath)
            return
          }
          icons.set(vpath, got)
          const escaped = escapeAttr(vpath)
          for (const box of hud.querySelectorAll<HTMLElement>(`.adv-battle-status[data-vpath="${escaped}"]`)) {
            if (!box.querySelector('.adv-battle-status-icon')) box.prepend(el(doc, 'img', { class: 'adv-battle-status-icon', src: got.url, alt: '' }))
          }
          for (const row of detail.querySelectorAll<HTMLElement>(`.adv-battle-detail-item[data-vpath="${escaped}"]`)) {
            const placeholder = row.querySelector('.adv-battle-status')
            if (placeholder) placeholder.replaceWith(el(doc, 'img', { class: 'adv-battle-status-icon', src: got.url, alt: '' }))
          }
        }, (error: unknown) => {
          icons.delete(vpath)
          if (!ac.signal.aborted) deps.warn(`状态图标未能显示：${vpath}（${String((error as Error)?.message ?? error)}）`)
        })
        return undefined
      }

      // —— 舞台：独立场景（Q97） ——
      const castUnit = (u: UnitState) => {
        if (!scene || !u.portrait) return
        const p = placement(u)
        scene.cast({ id: u.id, action: 'show', asset: u.portrait, position: p.x, y: p.y, scale: p.scale, layer: Math.floor(u.cell / 3) })
          .catch((error: unknown) => { if (!ac.signal.aborted) deps.warn(`立绘未能上台：${u.portrait}（${String((error as Error)?.message ?? error)}）`) })
      }
      const initial = read()
      try {
        scene = deps.scenes()?.create(stageMount)
      } catch (error) {
        deps.warn(`战场舞台未能开启：${String((error as Error)?.message ?? error)}`)
      }
      if (scene && initial) {
        if (initial.background) scene.bg(initial.background).catch((error: unknown) => { if (!ac.signal.aborted) deps.warn(`战斗背景未能显示：${String((error as Error)?.message ?? error)}`) })
        for (const u of initial.units) if (alive(u)) castUnit(u)
      }

      // —— 画面 ——
      const enemiesAlive = (s: PackState) => s.units.filter((u) => u.side === 'enemy' && alive(u))
      const unitName = (s: PackState, id: string) => s.units.find((u) => u.id === id)?.name ?? id
      const statusesOf = (u: UnitState) => (shownStatuses.get(u.id) ?? u.statuses).filter((x) => !x.activated)
      /** 名牌上的状态图标：同种合成一个，角标取其中最长的剩余回合。 */
      function statusRow(s: PackState, list: readonly Status[]) {
        const groups = new Map<string, Status[]>()
        for (const st of list) {
          const key = statusIcon(st)
          const g = groups.get(key)
          if (g) g.push(st)
          else groups.set(key, [st])
        }
        const items: HTMLElement[] = [...groups.values()].slice(0, PLATE_ICONS).map((all) => {
          const turns = Math.max(...all.map((x) => turnsLeft(clock ?? s, x)))
          const label = `${all.map(statusLabel).join('；')}（剩 ${turns} 回合）`
          const vpath = statusIcon(all[0]!)
          const url = iconUrl(vpath)
          return el(doc, 'span', { class: `adv-battle-status ${all[0]!.effect}`, 'data-skin': 'battle.unit.status', 'data-vpath': vpath, role: 'img', 'aria-label': label, title: label },
            url && el(doc, 'img', { class: 'adv-battle-status-icon', src: url, alt: '' }),
            el(doc, 'span', { class: 'adv-battle-status-turns', 'data-skin': 'battle.unit.status.turns', 'aria-hidden': 'true' }, String(turns)))
        })
        if (groups.size > PLATE_ICONS) items.push(el(doc, 'span', { class: 'adv-battle-status-more', 'aria-hidden': 'true' }, `+${groups.size - PLATE_ICONS}`))
        return el(doc, 'span', { class: 'adv-battle-statuses' }, ...items)
      }
      function drawDetail(s: PackState) {
        const id = inspect && s.units.some((u) => u.id === inspect && alive(u)) ? inspect : target
        const u = s.units.find((x) => x.id === id)
        const list = u ? statusesOf(u) : []
        detail.hidden = !u || list.length === 0
        if (!u || list.length === 0) return detail.replaceChildren()
        detail.replaceChildren(
          el(doc, 'span', { class: 'adv-battle-detail-title' }, `${u.name}的状态`),
          ...list.map((st) => {
            const vpath = statusIcon(st)
            const url = iconUrl(vpath)
            return el(doc, 'span', { class: `adv-battle-detail-item ${st.effect}`, 'data-skin': 'battle.detail.item', 'data-vpath': vpath },
              url ? el(doc, 'img', { class: 'adv-battle-status-icon', src: url, alt: '' }) : el(doc, 'span', { class: `adv-battle-status ${st.effect}`, 'data-skin': 'battle.unit.status', 'aria-hidden': 'true' }),
              `${statusLabel(st)}　剩 ${turnsLeft(clock ?? s, st)} 回合`)
          }))
      }
      function drawHud(s: PackState) {
        lastHud = s
        const opponents = enemiesAlive(s)
        if (!target || !opponents.some((u) => u.id === target)) {
          target = opponents[0]?.id
          targetCell = undefined
        }
        const selected = opponents.find((u) => u.id === target)
        if (selected && (targetCell === undefined || !selected.cells.includes(targetCell))) targetCell = selected.cell
        const plates = s.units.filter((u) => alive(u) || shownHp.has(u.id)).map((u) => {
          const p = placement(u)
          const hp = shownHp.get(u.id) ?? u.hp
          const enemy = u.side === 'enemy'
          const selectedCell = enemy && u.id === target ? targetCell : undefined
          const barrier = statusesOf(u).filter((x) => x.effect === 'enhance' && x.key === 'barrier').reduce((sum, x) => sum + x.value, 0)
          const bar = el(doc, 'span', { class: 'adv-battle-hp', 'data-skin': 'battle.unit.hp' },
            el(doc, 'span', { class: 'adv-battle-hp-fill', 'data-skin': 'battle.unit.hp.fill', style: `width: ${percent(Math.max(0, hp) / u.maxHp)}` }),
            barrier > 0 && el(doc, 'span', { class: 'adv-battle-barrier', 'data-skin': 'battle.unit.barrier', title: `屏障 ${Math.round(barrier)}`, style: `width: ${percent(Math.min(1, barrier / u.maxHp))}` }))
          const list = statusesOf(u)
          const body = [
            el(doc, 'span', { class: 'adv-battle-unit-name' }, `${u.name}${selectedCell !== undefined && u.cells.length > 1 ? `（格 ${selectedCell + 1}）` : ''}`),
            bar,
            list.length > 0 && statusRow(s, list),
            !u.portrait && el(doc, 'span', { class: 'adv-battle-unit-placeholder', 'data-skin': 'battle.unit.placeholder', 'aria-hidden': 'true' }, u.name.slice(0, 1)),
          ]
          const attrs: Attrs = {
            class: `adv-battle-unit ${enemy ? 'enemy' : 'ally'}${enemy && u.id === target ? ' active' : ''}${u.id === inspect ? ' inspected' : ''}${hp <= 0 ? ' down' : ''}`,
            'data-skin': 'battle.unit', 'data-unit': u.id, style: `left: ${percent(p.x)}; top: ${percent(p.y)}`,
            title: `${u.name}　HP ${Math.max(0, hp)}／${u.maxHp}${selectedCell !== undefined && u.cells.length > 1 ? `　目标格 ${selectedCell + 1}；重复点击切换` : ''}`,
          }
          // 多格敌方的名牌重复点击逐格切换；其他单位只改目标或状态明细
          return enemy
            ? el(doc, 'button', { ...attrs, type: 'button', 'aria-pressed': String(u.id === target), disabled: busy || finished || s.allyControl === 'auto' || !alive(u), onclick: () => {
              if (target === u.id) {
                const at = u.cells.indexOf(targetCell ?? u.cell)
                targetCell = u.cells[(at + 1) % u.cells.length]
              } else {
                target = u.id
                targetCell = u.cell
              }
              inspect = u.id
              draw()
            } }, ...body)
            : el(doc, 'button', { ...attrs, type: 'button', disabled: finished || !alive(u), onclick: () => { inspect = u.id; draw() } }, ...body)
        })
        hud.replaceChildren(...plates)
        drawDetail(s)
      }
      function drawTeam(s: PackState) {
        const gauges = gaugesAfter(s, picks)
        const usedFinisher = new Set(picks.flatMap((p) => ('finisher' in p ? [p.finisher] : 'avatar' in p ? [p.avatar] : [])))
        team.replaceChildren(...s.units.filter((u) => u.side === 'ally').map((u) => {
          const kind = finisherKind({ state: s }, u)
          const mp = Math.floor(u.mp10 / 10)
          const finisher = kind && el(doc, 'button', {
            class: 'adv-battle-finisher', type: 'button', 'data-skin': 'battle.member.finisher',
            disabled: busy || finished || s.allyControl === 'auto' || picks.length >= 3 || usedFinisher.has(u.id) || !target,
            onclick: () => { addPick(kind === 'avatar' ? { avatar: u.id, target: target! } : { finisher: u.id, target: target! }) },
          }, kind === 'avatar' ? '化身技' : '秘技')
          const skills = u.skills.map((skill) => el(doc, 'button', {
            class: 'adv-battle-skill', type: 'button', 'data-skin': 'battle.member.skill',
            disabled: busy || finished || s.allyControl === 'auto' || !alive(u) || skill.remaining !== 0 || controlled(u) || has(u, ['skill-seal']),
            title: skill.remaining === 'pending' ? '等待首次回合结算初始化' : skill.remaining > 0 ? `冷却 ${skill.remaining} 回合` : has(u, ['skill-seal']) ? '技能封印中' : controlled(u) ? '被控制，不能使用' : `使用技能「${skill.name ?? skill.id}」`,
            onclick: () => openSkill(u.id, skill.id),
          }, skill.remaining === 'pending' ? `${skill.name ?? skill.id}（待初始化）` : skill.remaining > 0 ? `${skill.name ?? skill.id}（冷却 ${skill.remaining}）` : skill.name ?? skill.id))
          return el(doc, 'div', { class: `adv-battle-member${alive(u) ? '' : ' down'}`, 'data-skin': 'battle.member' },
            el(doc, 'span', { class: 'adv-battle-member-name' }, u.name),
            el(doc, 'span', { class: 'adv-battle-member-stat' }, `HP ${u.hp}`),
            el(doc, 'span', { class: 'adv-battle-member-stat' }, `MP ${mp}／${u.mpCap10 / 10}`),
            u.stacks > 0 && el(doc, 'span', { class: 'adv-battle-member-stat' }, `蓄势 ${u.stacks}`),
            el(doc, 'span', { class: 'adv-battle-member-stat', title: '接力槽' }, `接力 ${gauges.get(u.id) ?? 0}／${s.ruleset.relayGauge}`),
            finisher,
            ...skills)
        }))
      }
      function drawHand(s: PackState) {
        const used = new Set(picks.flatMap((p) => ('hand' in p ? [p.hand] : [])))
        hand.replaceChildren(...s.hand.map((h, i) => {
          const owner = s.units.find((u) => u.id === h.owner)!
          const card = owner.cards[h.card]!
          return el(doc, 'button', {
            class: `adv-battle-card ${card.kind}${used.has(i) ? ' active' : ''}`, type: 'button', 'data-skin': 'battle.card',
            'aria-pressed': String(used.has(i)), disabled: busy || finished || s.allyControl === 'auto' || used.has(i) || picks.length >= 3 || !target,
            onclick: () => addPick({ hand: i, target: target! }),
          }, el(doc, 'span', { class: 'adv-battle-card-kind' }, cardLabel(card.kind, card.direction)), el(doc, 'span', { class: 'adv-battle-card-owner' }, owner.name))
        }))
      }
      function drawPicked(s: PackState) {
        const slots = [0, 1, 2].map((i) => {
          const p = picks[i]
          if (!p) return el(doc, 'span', { class: 'adv-battle-slot empty', 'data-skin': 'battle.picked.slot' }, `第 ${i + 1} 张`)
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
              const others = s.units.filter((u) => u.side === 'ally' && alive(u) && !controlled(u) && u.id !== owner.id)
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
              relay = el(doc, 'button', { class: `adv-battle-relay${p.relayTo ? ' active' : ''}`, type: 'button', 'data-skin': 'battle.relay', disabled: busy || finished, 'aria-pressed': String(!!p.relayTo), onclick: next },
                p.relayTo ? `接力 → ${unitName(s, p.relayTo)}` : '接力')
            }
          } else {
            const id = 'finisher' in p ? p.finisher : p.avatar
            label = `${'finisher' in p ? '秘技' : '化身技'}·${unitName(s, id)}`
          }
          return el(doc, 'span', { class: 'adv-battle-slot', 'data-skin': 'battle.picked.slot' },
            el(doc, 'button', { class: 'adv-battle-slot-card', type: 'button', 'data-skin': 'battle.picked.card', disabled: busy || finished, title: '撤回这一张', onclick: () => { picks.splice(i, 1); draw() } }, `${label} → ${unitName(s, p.target)}${p.targetCell !== undefined ? `（格 ${p.targetCell + 1}）` : ''}`),
            relay)
        })
        picked.replaceChildren(...slots)
        // 我方全员被控制、没有手牌时只能空过这一回合（Q99）
        const pass = mustPass(s)
        go.textContent = pass ? '跳过' : '出击'
        go.disabled = busy || finished || s.allyControl === 'auto' || (pass ? picks.length !== 0 : picks.length !== 3)
      }
      function closeSkillPicker() {
        skillPick = undefined
        skillPicker?.remove()
        skillPicker = undefined
      }
      function drawSkillPicker(s: PackState) {
        if (!skillPick || busy || finished) {
          closeSkillPicker()
          return
        }
        const actor = s.units.find((u) => u.id === skillPick!.unit && alive(u))
        const skill = actor?.skills.find((x) => x.id === skillPick!.skill)
        if (!actor || !skill || skill.target !== 'target') {
          closeSkillPicker()
          return
        }
        const candidates = s.units.filter(alive)
        skillPicker?.remove()
        const skillName = skill.name ?? skill.id
        skillPicker = el(doc, 'div', { class: 'adv-battle-skill-picker', 'data-skin': 'battle.skill.targets', role: 'dialog', 'aria-label': `选择${skillName}的目标` },
          el(doc, 'span', { class: 'adv-battle-skill-picker-title', 'data-skin': 'battle.skill.targets.title' }, `选择「${skillName}」的目标`),
          el(doc, 'div', { class: 'adv-battle-skill-picker-list' }, ...candidates.map((u) => el(doc, 'button', {
            class: `adv-battle-skill-target ${u.side}`, type: 'button', 'data-skin': 'battle.skill.target', 'data-unit': u.id,
            onclick: () => { closeSkillPicker(); void submitSkill({ unit: actor.id, skill: skill.id, target: u.id }) },
          }, u.name))),
          el(doc, 'button', { class: 'adv-battle-skill-cancel', type: 'button', 'data-skin': 'battle.skill.target.cancel', onclick: closeSkillPicker }, '取消'))
        root.append(skillPicker)
      }
      function draw() {
        const s = read()
        if (!s) {
          info.textContent = '战斗尚未开始'
          return
        }
        if (!busy) {
          const selected = target ? s.units.find((u) => u.id === target) : undefined
          const cell = selected && selected.cells.length > 1 && targetCell !== undefined ? `／格 ${targetCell + 1}` : ''
          info.textContent = s.allyControl === 'auto'
            ? `第 ${s.turn} 回合　AUTO 将自动选择整组出卡`
            : mustPass(s) ? `第 ${s.turn} 回合　我方全员无法行动，只能跳过这一回合`
              : `第 ${s.turn} 回合　选 3 张出击；点敌方单位改目标${target ? `（当前：${unitName(s, target)}${cell}）` : ''}`
        }
        drawHud(s)
        drawTeam(s)
        drawHand(s)
        drawPicked(s)
        drawSkillPicker(s)
        if (s.allyControl === 'auto' && status() === 'active' && !busy && !finished && !autoFailed) void submit(true)
      }
      function openSkill(unit: string, skill: string) {
        const s = read()
        const actor = s?.units.find((u) => u.id === unit)
        const active = actor?.skills.find((x) => x.id === skill)
        if (!s || !actor || !active || busy || finished || !alive(actor) || active.remaining !== 0 || controlled(actor) || has(actor, ['skill-seal'])) return
        if (active.target === 'target') {
          skillPick = { unit, skill }
          draw()
        } else {
          void submitSkill({ unit, skill })
        }
      }
      function addPick(p: Choice) {
        if (busy || finished || picks.length >= 3) return
        const unit = read()?.units.find((u) => u.id === p.target)
        picks.push(unit && unit.cells.length > 1 && targetCell !== undefined ? { ...p, targetCell } : p)
        draw()
      }

      // —— 提交与演出 ——
      const say = async (text: string, ms = 600) => {
        banner.textContent = text
        banner.hidden = false
        await deps.delay(ms, ac.signal)
        banner.hidden = true
      }
      const popup = (unit: string, text: string, kind?: string) => {
        hud.querySelector(`[data-unit="${escapeAttr(unit)}"]`)?.append(el(doc, 'span', { class: `adv-battle-popup${kind ? ` ${kind}` : ''}`, 'data-skin': 'battle.popup' }, text))
      }
      async function play(before: PackState, after: PackState) {
        shownHp = new Map(before.units.map((u) => [u.id, u.hp]))
        shownStatuses = new Map(before.units.map((u) => [u.id, u.statuses]))
        clock = before
        for (const entry of after.log as LogEntry[]) {
          if (ac.signal.aborted) return
          switch (entry.t) {
            case 'combo': {
              const parts = [entry.solo && '独奏', entry.trio && `${KIND_LABEL[entry.trio]}三连`].filter(Boolean)
              if (parts.length) await say(parts.join('　'))
              break
            }
            case 'relay': await say(`接力：${unitName(after, entry.from)} → ${unitName(after, entry.to)}`, 450); break
            case 'skill': {
              const skill = after.units.find((u) => u.id === entry.unit)?.skills.find((x) => x.id === entry.skill)
              await say(`${unitName(after, entry.unit)} 使用「${skill?.name ?? entry.skill}」`, 380)
              break
            }
            case 'haste': popup(entry.unit, `冷却加速 ×${entry.amount}`, 'haste'); await deps.delay(160, ac.signal); break
            case 'passive': {
              const passive = after.units.find((u) => u.id === entry.unit)?.passives.find((x) => x.id === entry.passive)
              popup(entry.unit, passive?.name ?? entry.passive, 'passive')
              await deps.delay(160, ac.signal)
              break
            }
            case 'act': {
              if (entry.kind === 'counter' || entry.kind === 'chase') await say(`${unitName(after, entry.actor)} ${entry.kind === 'counter' ? '反击' : '追击'}`, 380)
              const actor = after.units.find((u) => u.id === entry.actor)!
              const p = placement(actor)
              const step = actor.side === 'ally' ? 0.03 : -0.03
              hud.querySelector(`[data-unit="${escapeAttr(entry.actor)}"]`)?.classList.add('acting')
              if (scene && actor.portrait) await scene.cast({ id: actor.id, action: 'move', position: p.x + step, ms: 120 }).catch(() => {})
              await deps.delay(160, ac.signal)
              if (scene && actor.portrait) await scene.cast({ id: actor.id, action: 'move', position: p.x, ms: 120 }).catch(() => {})
              hud.querySelector(`[data-unit="${escapeAttr(entry.actor)}"]`)?.classList.remove('acting')
              break
            }
            case 'damage': {
              shownHp.set(entry.target, (shownHp.get(entry.target) ?? 0) - entry.amount)
              drawHud(after)
              popup(entry.target, entry.crit ? `暴击 ${entry.amount}` : String(entry.amount), entry.crit ? 'crit' : entry.source)
              if (entry.absorbed) popup(entry.target, `屏障 −${entry.absorbed}`, 'barrier')
              await deps.delay(220, ac.signal)
              break
            }
            case 'evade': popup(entry.target, '回避', 'miss'); await deps.delay(160, ac.signal); break
            case 'provoke': await say(`${unitName(after, entry.unit)} 挑衅`, 380); break
            case 'protect': await say(`${unitName(after, entry.protector)} 保护了 ${unitName(after, entry.protected)}`, 450); break
            case 'endure':
            case 'survive':
              shownHp.set(entry.unit, 1)
              drawHud(after)
              popup(entry.unit, entry.t === 'endure' ? '忍耐' : '生存', 'resist')
              await deps.delay(220, ac.signal)
              break
            case 'heal':
              shownHp.set(entry.unit, (shownHp.get(entry.unit) ?? 0) + entry.amount)
              drawHud(after)
              popup(entry.unit, `+${entry.amount}`, 'heal')
              await deps.delay(180, ac.signal)
              break
            case 'revive': {
              shownHp.set(entry.unit, entry.hp)
              const u = after.units.find((x) => x.id === entry.unit)
              if (u) castUnit(u)
              drawHud(after)
              await say(`${unitName(after, entry.unit)} 复活`, 450)
              break
            }
            case 'miss': popup(entry.target, '未命中', 'miss'); await deps.delay(160, ac.signal); break
            case 'resist': popup(entry.unit, entry.by === 'immune' || entry.by === 'guard' ? '无效' : entry.by === 'reflect' ? '反射' : '抵抗', 'resist'); await deps.delay(120, ac.signal); break
            case 'status': {
              shownStatuses.set(entry.unit, entry.statuses)
              drawHud(after)
              await deps.delay(120, ac.signal)
              break
            }
            case 'skip': await say(`${unitName(after, entry.unit)} 无法行动`, 450); break
            case 'down': {
              const u = after.units.find((x) => x.id === entry.unit)
              if (scene && u?.portrait) scene.cast({ id: entry.unit, action: 'hide', transition: 'core:fade', ms: 300 }).catch(() => {})
              await deps.delay(200, ac.signal)
              break
            }
            case 'turn': clock = after; info.textContent = `第 ${entry.turn} 回合`; break
            default: break
          }
        }
        shownHp = new Map()
        shownStatuses = new Map()
        clock = undefined
      }
      async function submit(auto = false) {
        const before = read()
        if (busy || finished || !before || ac.signal.aborted) return
        const pass = mustPass(before)
        if (!auto && picks.length !== (pass ? 0 : 3)) return
        busy = true
        draw()
        try {
          await deps.host.dispatch({ kind: 'turn', actions: auto ? [AUTO] : pass ? [PASS] : picks })
          picks = []
          const after = read()
          if (after) await play(before, after)
        } catch (error) {
          if (ac.signal.aborted) return
          busy = false
          if (auto) autoFailed = true
          draw()
          info.textContent = `这一组出不了：${String((error as Error)?.message ?? error)}`
          return
        }
        if (ac.signal.aborted) return
        if (status() === 'ended') {
          finished = true
          draw()
          await finish()
          if (ac.signal.aborted) return
          busy = false
          return
        }
        busy = false
        draw()
      }
      async function submitSkill(action: SkillAction) {
        const before = read()
        if (busy || finished || !before || ac.signal.aborted) return
        busy = true
        draw()
        try {
          await deps.host.dispatch({ kind: 'immediate', action: { ...action } })
          const after = read()
          // 手牌即使碰巧相同，也是新一手，旧的选卡下标与接力选择都必须撤销。
          if (after?.log.some((entry) => entry.t === 'redraw')) picks = []
          if (after) await play(before, after)
        } catch (error) {
          if (ac.signal.aborted) return
          busy = false
          draw()
          info.textContent = `技能用不了：${String((error as Error)?.message ?? error)}`
          return
        }
        if (ac.signal.aborted) return
        if (status() === 'ended') {
          finished = true
          draw()
          await finish()
          if (ac.signal.aborted) return
          busy = false
          return
        }
        busy = false
        draw()
      }
      async function finish() {
        finished = true
        let result: BattleResult | undefined
        let reward: RewardGrant | undefined
        let rewardError: string | undefined
        try {
          result = await deps.host.settle()
          if (ac.signal.aborted) return
          const rewardSource = typeof options.params.encounter === 'string' ? options.params.encounter : typeof options.params.sequence === 'string' ? options.params.sequence : undefined
          if (result.reward !== undefined) reward = result.reward
          else if (rewardSource !== undefined && deps.reward) {
            try { reward = deps.reward(rewardSource, result) }
            catch (error) { rewardError = `奖励处理失败：${String((error as Error)?.message ?? error)}` }
          }
        } catch (error) {
          if (ac.signal.aborted) return
          info.textContent = `结算失败：${String((error as Error)?.message ?? error)}`
          return
        }
        if (ac.signal.aborted) return
        const outcome = result.outcome
        const win = outcome === 'win'
        const complete = outcome === 'complete'
        const rewardLine = reward && reward.items.length > 0 ? el(doc, 'p', { class: 'adv-battle-reward' },
          `${reward.granted ? '本次获得' : '奖励已领取'}：${reward.items.map((item) => `${item.flag} × ${item.count}`).join('、')}`) : undefined
        const cont = el(doc, 'button', { class: 'btn primary', type: 'button', 'data-skin': 'battle.button.continue', onclick: () => options.back() }, '继续')
        root.append(el(doc, 'div', { class: `adv-battle-result ${win ? 'win' : complete ? 'complete' : 'lose'}`, 'data-skin': 'battle.result', role: 'dialog', 'aria-label': '战斗结果' },
          el(doc, 'p', { class: 'adv-battle-result-title', 'data-skin': 'battle.result.title' }, win ? '胜利' : complete ? '完成' : '败北'),
          el(doc, 'p', { class: 'adv-battle-result-sub' }, `用了 ${String(result.turns ?? '?')} 回合`),
          rewardLine,
          rewardError === undefined ? undefined : el(doc, 'p', { class: 'adv-battle-reward-error', role: 'alert' }, rewardError),
          cont))
        for (const b of root.querySelectorAll<HTMLButtonElement>('.adv-battle-controls button, .adv-battle-hand button, .adv-battle-team button, .adv-battle-hud button')) b.disabled = true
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
        menu = el(doc, 'div', { class: 'adv-battle-menu', 'data-skin': 'battle.menu', role: 'dialog', 'aria-label': '战斗菜单' },
          resume,
          el(doc, 'button', { class: 'btn', type: 'button', 'data-skin': 'battle.menu.button', onclick: () => { toggleMenu(); options.navigate('core:settings') } }, '设置'))
        root.append(menu)
        resume.focus()
      }
      const onKey = (event: Event) => {
        if (event.defaultPrevented || !root.isConnected || root.closest('[hidden]')) return
        if (readInput(standardInputRoute, 'control', event)?.type !== 'back') return
        event.preventDefault()
        if (skillPicker) {
          closeSkillPicker()
          return
        }
        // 结算画面上返回键等于「继续」
        if (root.querySelector('.adv-battle-result')) options.back()
        else toggleMenu()
      }
      doc.addEventListener('keydown', onKey)
      doc.addEventListener(STORY_INPUT_EVENT, onKey)

      draw()
      // 打开时就已分出胜负（不该发生，保险起见）：直接结算
      if (status() === 'ended') void finish()
      return () => {
        ac.abort()
        for (const got of icons.values()) got?.dispose()
        icons.clear()
        doc.removeEventListener('keydown', onKey)
        doc.removeEventListener(STORY_INPUT_EVENT, onKey)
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
