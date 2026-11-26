// SPDX-License-Identifier: AGPL-3.0-only
// 编辑器产出与正式装载共同遵循的命名规则。
export const STABLE_ID = /^[a-z0-9][a-z0-9.-]{2,127}$/
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
/** 保留命名空间：单元不得以其创建条目（TBD 7）。 */
export const RESERVED_NAMESPACES: readonly string[] = ['core', 'sui']
