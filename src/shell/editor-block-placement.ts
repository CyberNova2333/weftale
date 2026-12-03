// SPDX-License-Identifier: AGPL-3.0-only
// 积木放置只保存交互会话；确认插槽之前不写入草稿。
import { h } from '../shared/dom'

interface PlacementOptions<T> {
  stack: HTMLElement
  status: HTMLElement
  valid(item: T): boolean
  count(): number
  title(item: T): string
  initial(item: T): number
  unchanged(item: T, boundary: number): boolean
  place(item: T, boundary: number): number | undefined
}
interface Transfer<T> {
  item: T
  source: HTMLButtonElement
  mode: 'pointer' | 'keyboard' | 'native'
  token: string
  active: boolean
  pointer?: number
  startX: number
  startY: number
  x: number
  y: number
  boundary?: number
  suppressClick(pointer: number): void
}

/** 鼠标、触控和键盘共用一套插槽；原生拖放只接受本工作区发起的会话。 */
export function createBlockPlacement<T>(options: PlacementOptions<T>) {
  const { stack, status } = options
  const mime = 'application/x-weftale-block'
  let transfer: Transfer<T> | undefined
  let ghost: HTMLElement | undefined
  let animation = 0

  function label(boundary: number) {
    return boundary === 0 ? '节点开头' : boundary === options.count() ? '节点末尾' : '第 ' + (boundary + 1) + ' 条之前'
  }
  function mark(boundary?: number) {
    if (!transfer) return
    if (boundary !== undefined && (!Number.isInteger(boundary) || boundary < 0 || boundary > options.count())) boundary = undefined
    transfer.boundary = boundary
    for (const slot of stack.querySelectorAll<HTMLElement>('.editor-slot')) {
      slot.classList.toggle('is-target', boundary === Number(slot.dataset.boundary))
    }
    if (transfer.active) status.textContent = boundary === undefined
      ? '将“' + options.title(transfer.item) + '”拖到脚本中的插槽，移出后松开可取消。'
      : '“' + options.title(transfer.item) + '”将拼接到' + label(boundary) + '。按 Enter 放置，Esc 取消。'
  }
  function cancel(announcement = '', focus = false) {
    const previous = transfer
    transfer = undefined
    cancelAnimationFrame(animation)
    ghost?.remove()
    ghost = undefined
    delete stack.dataset.placing
    for (const slot of stack.querySelectorAll('.editor-slot')) slot.classList.remove('is-target')
    previous?.source.classList.remove('is-picked')
    previous?.source.removeAttribute('aria-pressed')
    if (previous?.pointer !== undefined) {
      try { previous.source.releasePointerCapture(previous.pointer) } catch { /* 合成事件或已失去捕获时无需释放。 */ }
    }
    document.removeEventListener('pointermove', pointerMove)
    document.removeEventListener('pointerup', pointerUp)
    document.removeEventListener('pointercancel', pointerCancel)
    document.removeEventListener('keydown', keyDown)
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('blur', blur)
    status.textContent = announcement
    if (focus && previous?.source.isConnected) previous.source.focus()
  }
  function visible() {
    return !!transfer && transfer.source.isConnected && transfer.source.checkVisibility({ checkVisibilityCSS: true })
      && stack.checkVisibility({ checkVisibilityCSS: true }) && options.valid(transfer.item)
  }
  function activate() {
    if (!transfer || transfer.active) return
    transfer.active = true
    if (transfer.mode === 'pointer' && transfer.pointer !== undefined) transfer.suppressClick(transfer.pointer)
    stack.dataset.placing = transfer.mode
    transfer.source.classList.add('is-picked')
    transfer.source.setAttribute('aria-pressed', 'true')
    if (transfer.mode === 'pointer') {
      ghost = h('div', { class: 'editor-drag-ghost', 'aria-hidden': 'true', 'data-group': transfer.source.dataset.group }, options.title(transfer.item))
      stack.closest('.editor-workbench')?.append(ghost)
      animation = requestAnimationFrame(scroll)
    }
  }
  function begin(source: HTMLButtonElement, item: T, mode: Transfer<T>['mode'], suppressClick: (pointer: number) => void) {
    cancel()
    if (source.disabled || !options.valid(item)) return
    transfer = { source, item, mode, token: crypto.randomUUID(), active: false,
      startX: 0, startY: 0, x: 0, y: 0, suppressClick }
    document.addEventListener('keydown', keyDown)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('blur', blur)
    if (mode !== 'pointer') {
      activate()
      mark(options.initial(item))
    }
  }
  function locate(x: number, y: number, target?: EventTarget | null): number | undefined {
    const element = target instanceof Element ? target : document.elementFromPoint(x, y)
    if (!element || !stack.contains(element)) return
    const slot = element.closest<HTMLElement>('.editor-slot')
    if (slot) return Number(slot.dataset.boundary)
    const card = element.closest<HTMLElement>('.editor-block')
    if (card) return Number(card.dataset.index) + (y >= card.getBoundingClientRect().top + card.getBoundingClientRect().height / 2 ? 1 : 0)
    // 栈的顶部、侧边与底部留白按最近插槽吸附，不能一律误送到节点末尾。
    let nearest: number | undefined
    let distance = Infinity
    for (const candidate of stack.querySelectorAll<HTMLElement>('.editor-slot')) {
      const bounds = candidate.getBoundingClientRect()
      const current = Math.abs(y - (bounds.top + bounds.height / 2))
      if (current < distance) { distance = current; nearest = Number(candidate.dataset.boundary) }
    }
    return nearest
  }
  function finish(boundary = transfer?.boundary) {
    const current = transfer
    if (!current || !current.active || boundary === undefined || !visible()) {
      cancel('已取消放置，草稿未改变。', true)
      return
    }
    const title = options.title(current.item)
    cancel()
    const index = options.place(current.item, boundary)
    if (index === undefined) return
    status.textContent = '已将“' + title + '”拼接为第 ' + (index + 1) + ' 条。'
    stack.querySelectorAll<HTMLElement>('.editor-handle')[index]?.focus()
  }
  function pointerMove(event: PointerEvent) {
    const current = transfer
    if (!current || current.mode !== 'pointer' || event.pointerId !== current.pointer) return
    if (!visible()) { cancel(); return }
    current.x = event.clientX
    current.y = event.clientY
    if (!current.active && Math.hypot(current.x - current.startX, current.y - current.startY) >= 6) activate()
    if (!current.active) return
    event.preventDefault()
    if (ghost) {
      ghost.style.left = Math.min(current.x + 14, Math.max(0, innerWidth - 180)) + 'px'
      ghost.style.top = Math.min(current.y + 12, Math.max(0, innerHeight - 48)) + 'px'
    }
    mark(locate(current.x, current.y))
  }
  function pointerUp(event: PointerEvent) {
    const current = transfer
    if (!current || current.mode !== 'pointer' || event.pointerId !== current.pointer) return
    if (!current.active) { cancel(); return }
    event.preventDefault()
    finish(locate(event.clientX, event.clientY))
  }
  function pointerCancel(event: PointerEvent) {
    if (transfer?.pointer === event.pointerId) cancel('已取消放置，草稿未改变。')
  }
  function scroll() {
    if (!transfer || transfer.mode !== 'pointer' || !transfer.active) return
    if (!visible()) { cancel(); return }
    const bounds = stack.getBoundingClientRect()
    if (transfer.x >= bounds.left && transfer.x <= bounds.right && transfer.y >= bounds.top && transfer.y <= bounds.bottom) {
      const before = stack.scrollTop
      if (transfer.y < bounds.top + 36) stack.scrollTop -= 12
      else if (transfer.y > bounds.bottom - 36) stack.scrollTop += 12
      if (before !== stack.scrollTop) mark(locate(transfer.x, transfer.y))
    }
    animation = requestAnimationFrame(scroll)
  }
  function keyDown(event: KeyboardEvent) {
    if (!transfer) return
    if (!visible()) { cancel(); return }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancel('已取消放置，草稿未改变。', true)
      return
    }
    if (transfer.mode !== 'keyboard') return
    if (event.key === 'Tab') { cancel('已取消放置，草稿未改变。'); return }
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      const step = event.key === 'ArrowUp' ? -1 : 1
      let next = event.key === 'Home' ? 0 : event.key === 'End' ? options.count()
        : Math.max(0, Math.min(options.count(), (transfer.boundary ?? 0) + step))
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        while (next > 0 && next < options.count() && options.unchanged(transfer.item, next)) next += step
      }
      mark(next)
      stack.querySelector<HTMLElement>('.editor-slot.is-target')?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      event.stopPropagation()
      finish()
    }
  }
  function visibility() { if (document.hidden) cancel('已取消放置，草稿未改变。') }
  function blur() { cancel('已取消放置，草稿未改变。') }

  function bind(source: HTMLButtonElement, item: () => T | undefined, click?: (item: T) => void) {
    // 只抑制本次实际拖动产生的指针点击；辅助技术的无指针点击与键盘取消不受影响。
    let suppressedPointer: number | undefined
    const suppressClick = (pointer: number) => { suppressedPointer = pointer }
    source.draggable = true
    source.addEventListener('click', event => {
      if (event instanceof PointerEvent && event.pointerId === suppressedPointer) {
        suppressedPointer = undefined
        event.preventDefault()
        return
      }
      const value = item()
      if (value === undefined || source.disabled || !options.valid(value)) return
      if (click) click(value)
      else begin(source, value, 'keyboard', suppressClick)
    })
    source.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return
      suppressedPointer = undefined
      const value = item()
      if (value === undefined) return
      begin(source, value, 'pointer', suppressClick)
      if (!transfer) return
      transfer.pointer = event.pointerId
      transfer.startX = transfer.x = event.clientX
      transfer.startY = transfer.y = event.clientY
      try { source.setPointerCapture(event.pointerId) } catch { /* 合成事件不具备浏览器指针捕获。 */ }
      document.addEventListener('pointermove', pointerMove, { passive: false })
      document.addEventListener('pointerup', pointerUp)
      document.addEventListener('pointercancel', pointerCancel)
    })
    source.addEventListener('lostpointercapture', event => {
      if (transfer?.mode === 'pointer' && transfer.pointer === event.pointerId) cancel('已取消放置，草稿未改变。')
    })
    source.addEventListener('keydown', event => {
      if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat || transfer) return
      const value = item()
      if (value === undefined) return
      event.preventDefault()
      event.stopPropagation()
      begin(source, value, 'keyboard', suppressClick)
    })
    source.addEventListener('dragstart', event => {
      // 指针捕获提供一致的鼠标与触控路径，避免同时启动浏览器自己的拖放。
      if (transfer?.mode === 'pointer') { event.preventDefault(); return }
      const value = item()
      if (value === undefined || !event.dataTransfer) { event.preventDefault(); return }
      begin(source, value, 'native', suppressClick)
      if (!transfer) { event.preventDefault(); return }
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData(mime, transfer.token)
    })
    source.addEventListener('dragend', () => { if (transfer?.mode === 'native') cancel() })
  }
  stack.addEventListener('dragover', event => {
    if (transfer?.mode !== 'native' || !visible() || !event.dataTransfer?.types.includes(mime)) return
    event.preventDefault()
    mark(locate(event.clientX, event.clientY, event.target))
  })
  stack.addEventListener('dragleave', event => {
    if (transfer?.mode === 'native' && !(event.relatedTarget instanceof Node && stack.contains(event.relatedTarget))) mark()
  })
  stack.addEventListener('drop', event => {
    if (transfer?.mode !== 'native' || !visible() || event.dataTransfer?.getData(mime) !== transfer.token) return
    event.preventDefault()
    finish(locate(event.clientX, event.clientY, event.target))
  })
  function slot(boundary: number) {
    const element = h('button', { type: 'button', class: 'editor-slot', 'data-boundary': boundary,
      'aria-label': '拼接到' + label(boundary), title: '拼接到' + label(boundary) },
    h('span', { 'aria-hidden': 'true' }, '在此拼接'))
    element.addEventListener('click', () => {
      if (transfer?.active && visible()) finish(boundary)
      else status.textContent = '先拖入积木，或在积木上按空格，再选择这里。'
    })
    return element
  }
  return { bind, slot, cancel }
}
