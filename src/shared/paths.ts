// 包内相对路径规则（设计文稿 TBD 7：拒绝路径穿越与绝对路径）。

/** POSIX 相对路径：无 `..`／`.`、无空段、无反斜杠、无 NUL、不以 / 开头。 */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}
