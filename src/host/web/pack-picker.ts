// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS.zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS.en.md).
// 网页端选包（设计文稿附录 D Q27：网页端靠用户选择文件——目录逐文件、ZIP 整个文件）。
// 必须在用户点击事件里同步调用 pick，浏览器才会弹出选择框；包内路径取自选择框给出的相对路径。
import type { PackPicker } from '../../shell/index'
import { directorySource, zipSource } from './pack-source'
import { listOpfsPacks } from './pack-writer'
import { LISTING_LIMIT } from '../../shared/pack-source'

function choose(configure: (input: HTMLInputElement) => void, maxFiles = LISTING_LIMIT + 1): Promise<File[] | null> {
  const input = document.createElement('input')
  input.type = 'file'
  configure(input)
  return new Promise((resolve) => {
    input.addEventListener('change', () => {
      const selected = input.files
      if (!selected) return resolve(null)
      const files: File[] = []
      for (let i = 0; i < selected.length && i < maxFiles; i++) {
        const file = selected.item(i)
        if (file) files.push(file)
      }
      resolve(files)
    }, { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

export function webPackPicker(): PackPicker {
  return {
    async list() {
      return (await listOpfsPacks()).map(({ name, source }) => ({
        label: `${name}（目录）`, open: async () => ({ form: 'directory', source }),
      }))
    },
    async pick(form) {
      if (form === 'zip') {
        const files = await choose((i) => { i.accept = '.zip,application/zip' }, 1)
        const file = files?.[0]
        return file ? { label: file.name, ref: { form: 'zip', source: zipSource(file) } } : null
      }
      const files = await choose((i) => { i.webkitdirectory = true })
      if (!files || files.length === 0) return null
      // webkitRelativePath 为「所选目录名/包内路径」；去掉第一段即包内相对路径
      const root = files[0]!.webkitRelativePath.split('/')[0]!
      // 文件数到 LISTING_LIMIT + 1 即不再处理（附录 D Q77），交给下游明确报超限
      const entries = files.slice(0, LISTING_LIMIT + 1).map((file) => ({ path: file.webkitRelativePath.slice(root.length + 1), file }))
      return { label: root, ref: { form: 'directory', source: directorySource(entries) } }
    },
  }
}
