// 包内相对路径规则（设计文稿 TBD 7：拒绝路径穿越与绝对路径）。

/** POSIX 相对路径：无 `..`／`.`、无空段、无反斜杠、无 NUL、不以 / 开头。 */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/** 安全关键 UI 的保留命名空间（doc-v1.15.0、SUI1–SUI3）：任何单元不得提供其下文件。 */
export const SECURE_UI_PREFIX = 'assets/sui/'

/** 按不区分大小写比较：大小写不敏感的文件系统上 `assets/SUI/` 与保留目录是同一处。 */
export function isSecureUiPath(path: string): boolean {
  return path.toLowerCase().startsWith(SECURE_UI_PREFIX)
}
