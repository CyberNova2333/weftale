// 网页端选包（设计文稿附录 D Q27：网页端靠用户选择文件——目录逐文件、ZIP 整个文件）。
// 必须在用户点击事件里同步调用 pick，浏览器才会弹出选择框；包内路径取自选择框给出的相对路径。
import type { PackPicker } from '../../shell/index'
import { directorySource, zipSource } from './pack-source'
import { listOpfsPacks } from './pack-writer'

function choose(configure: (input: HTMLInputElement) => void): Promise<File[] | null> {
  const input = document.createElement('input')
  input.type = 'file'
  configure(input)
  return new Promise((resolve) => {
    input.addEventListener('change', () => resolve(input.files ? [...input.files] : null), { once: true })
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
        const files = await choose((i) => { i.accept = '.zip,application/zip' })
        const file = files?.[0]
        return file ? { label: file.name, ref: { form: 'zip', source: zipSource(file) } } : null
      }
      const files = await choose((i) => { i.webkitdirectory = true })
      if (!files || files.length === 0) return null
      // webkitRelativePath 为「所选目录名/包内路径」；去掉第一段即包内相对路径
      const root = files[0]!.webkitRelativePath.split('/')[0]!
      const entries = files.map((file) => ({ path: file.webkitRelativePath.slice(root.length + 1), file }))
      return { label: root, ref: { form: 'directory', source: directorySource(entries) } }
    },
  }
}
