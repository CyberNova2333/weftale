// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
// 构建期把 Unicode 数据转成查表（设计文稿 TBD 19：confusables 固定 18.0.0，构建期转成查表随产物发布）。
// 以虚拟模块 `virtual:adv-unicode` 交给 src/shared/names.ts；数据文件的 sha256 固定在此，不符即构建失败。
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { Plugin } from 'vite'

const VIRTUAL_ID = 'virtual:adv-unicode'
const RESOLVED_ID = '\0' + VIRTUAL_ID

const CONFUSABLES_FILE = new URL('./unicode/confusables-18.0.0.txt', import.meta.url)
const CONFUSABLES_SHA256 = '6ed3ee967c9dfdf6677d563c9985182fbc50a2efb7d6059cd57b2e2ce18f5b92'
const SCRIPT_CODES_FILE = new URL('./unicode/script-codes.json', import.meta.url)

export function parseConfusables(text: string): Array<[number, string]> {
  const entries: Array<[number, string]> = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const [source, target] = line.split(';').map((s) => s.trim())
    if (!source || !target || /\s/.test(source)) throw new Error(`confusables 行格式不正确：${raw}`)
    const mapped = String.fromCodePoint(...target.split(/\s+/).map((h) => parseInt(h, 16)))
    entries.push([parseInt(source, 16), mapped])
  }
  return entries
}

export function unicodeData(): Plugin {
  return {
    name: 'adv-unicode-data',
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined
      const bytes = readFileSync(CONFUSABLES_FILE)
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== CONFUSABLES_SHA256) throw new Error(`confusables 数据文件校验失败：${digest}`)
      const text = bytes.toString('utf8')
      const version = /^# Version: (\S+)/m.exec(text)?.[1]
      if (version !== '18.0.0') throw new Error(`confusables 版本不符：${version}`)
      const entries = parseConfusables(text)
      const scripts = JSON.parse(readFileSync(SCRIPT_CODES_FILE, 'utf8')) as { unicode: string; codes: string[] }
      return [
        `export const confusablesVersion = ${JSON.stringify(version)}`,
        `export const confusables = new Map(${JSON.stringify(entries)})`,
        `export const scriptCodesUnicode = ${JSON.stringify(scripts.unicode)}`,
        `export const scriptCodes = ${JSON.stringify(scripts.codes)}`,
      ].join('\n')
    },
  }
}
