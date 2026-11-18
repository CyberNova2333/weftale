// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// text:view（设计文稿 §18 Text，附录 D Q36／Q51，doc-v1.25.1）：把台词画进容器。
// 粗体映射为字重，语义色映射为设计系统同名色变量，\n 为换行；只写纯文本节点、不写 HTML。

import type { TextRun } from '../../shared/ir'

const latest = new WeakMap<Element, number>()
let seq = 0

/** 登记一次渲染；返回的函数判断这次是否仍是该容器最近的一次（先发后至的旧结果不覆盖新结果）。 */
export function claim(container: Element): () => boolean {
  const mine = ++seq
  latest.set(container, mine)
  return () => latest.get(container) === mine
}

export function paint(container: Element, runs: readonly TextRun[]): void {
  const doc = container.ownerDocument
  const frag = doc.createDocumentFragment()
  for (const run of runs) {
    const span = doc.createElement('span')
    if (run.bold) span.style.fontWeight = '700'
    if (run.color) span.style.color = `var(--${run.color})`
    run.text.split('\n').forEach((line, i) => {
      if (i > 0) span.append(doc.createElement('br'))
      if (line) span.append(doc.createTextNode(line))
    })
    frag.append(span)
  }
  container.replaceChildren(frag)
}
