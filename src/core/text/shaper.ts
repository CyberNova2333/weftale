// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// text:shaper@1 的内置条目 builtin（设计文稿附录 D Q55 G1、Q56、Q67，doc-v1.56.0）：浏览器排版 + 逐字显示。
// 先把全文排好、再逐字取消隐藏，后面的字不会在显示过程中挪位；按字素簇逐个显示，不拆开代理对与组合字符。
// cps 为每秒字数，0 即立即显示；signal 中止即显示全文并兑现。

import type { TextRun } from '../../shared/ir'
import { graphemes } from './graphemes'

export interface Shaper {
  reveal(container: Element, runs: readonly TextRun[], options: { cps: number; signal?: AbortSignal }): Promise<void>
}

const frame = (callback: (now: number) => void): (() => void) => {
  const g = globalThis as { requestAnimationFrame?: (cb: (now: number) => void) => number; cancelAnimationFrame?: (id: number) => void }
  if (typeof g.requestAnimationFrame === 'function') {
    const id = g.requestAnimationFrame(callback)
    return () => g.cancelAnimationFrame?.(id)
  }
  const id = setTimeout(() => callback(performance.now()), 16)
  return () => clearTimeout(id)
}

/** 把容器里的文字节点拆成逐字的 span（隐藏），返回按顺序排列的 span。 */
function split(container: Element): HTMLElement[] {
  const doc = container.ownerDocument
  const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined
  const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */)
  const nodes: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
  const out: HTMLElement[] = []
  for (const node of nodes) {
    const text = node.data
    const pieces = segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : graphemes(text)
    const frag = doc.createDocumentFragment()
    for (const piece of pieces) {
      const span = doc.createElement('span')
      span.textContent = piece
      span.style.visibility = 'hidden'
      frag.append(span)
      out.push(span)
    }
    node.replaceWith(frag)
  }
  return out
}

export const builtinShaper: Shaper = {
  reveal(container, _runs, { cps, signal }) {
    if (!(cps > 0) || signal?.aborted) return Promise.resolve()
    const chars = split(container)
    if (chars.length === 0) return Promise.resolve()
    return new Promise((resolve) => {
      let shown = 0
      let cancel = () => {}
      const start = performance.now()
      const show = (count: number) => {
        for (; shown < count && shown < chars.length; shown++) chars[shown]!.style.visibility = ''
      }
      const finish = () => {
        cancel()
        signal?.removeEventListener('abort', finish)
        show(chars.length)
        resolve()
      }
      const tick = (now: number) => {
        show(Math.floor(((now - start) * cps) / 1000) + 1)
        if (shown >= chars.length) return finish()
        cancel = frame(tick)
      }
      signal?.addEventListener('abort', finish, { once: true })
      tick(start)
    })
  },
}
