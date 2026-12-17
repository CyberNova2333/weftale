/**
 * 客观计算单元四档分类（datapack / resourcepack / plugin / mod）。
 * 严格遵循铁律：仅由内容角色、代码存在性与写边集合（hooks / intercepts / isolateProvides）决定档次，忽略 policy；
 * invokes 预声明允许 plugin 使用（不升档为 mod），但严禁非代码包声明。
 */
export function classifyUnit(manifest) {
  const errors = [];
  const writes = manifest?.writes ?? {};
  const hasWriteEdge =
    (Array.isArray(writes.hooks) && writes.hooks.length > 0) ||
    (Array.isArray(writes.intercepts) && writes.intercepts.length > 0) ||
    (Array.isArray(writes.isolateProvides) && writes.isolateProvides.length > 0);
  const hasInvokes = Array.isArray(writes.invokes) && writes.invokes.length > 0;

  let computedKind;

  if (manifest?.contentRole === 'data' || manifest?.contentRole === 'resource') {
    if (manifest.hasExecutableCode || hasWriteEdge || hasInvokes) {
      errors.push('GUARD_CODE_IN_NON_CODE_PACK');
    }
    computedKind = manifest.contentRole === 'data' ? 'datapack' : 'resourcepack';
  } else {
    if (manifest?.hasExecutableCode !== true) {
      errors.push('GUARD_MISSING_CODE_FOR_CODE_UNIT');
    }
    computedKind = hasWriteEdge ? 'mod' : 'plugin';
  }

  if (manifest?.declaredKind !== computedKind) {
    errors.push('GUARD_CLASSIFICATION_MISMATCH');
  }

  return {
    ok: errors.length === 0,
    computedKind,
    hasWriteEdge,
    errors,
  };
}
