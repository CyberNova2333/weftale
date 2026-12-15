/**
 * Guard Admission Phase A 三态判定器（对应 weftale/src/core/kernel/guard.ts 与 src/shared/codes.ts）。
 * 严格遵循 G4 (fail-closed) 与 G7 (allow / reject / pending) 语义：
 * 只要存在任一确定性拒绝条件，立即裁决 reject，绝不放任进入待用户裁决 UI。
 */
export function evaluateGuardAdmission(input) {
  const rejectErrors = new Set();
  const pendingCodes = new Set();

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, verdict: 'reject', errors: ['GUARD_SCHEMA_INVALID'], pendingCodes: [] };
  }

  const channel = input.buildChannel;
  const boot = input.boot ?? {};
  const unit = input.unit ?? {};
  const sig = input.signature ?? {};
  const pub = input.publisherName ?? {};

  const isCodeUnit =
    unit.hasCode === true ||
    unit.kind === 'plugin' ||
    unit.kind === 'mod' ||
    unit.kind === 'codec';

  // 0. 启动完整性自检
  if (boot.rpmHashMatches === false) {
    rejectErrors.add('GUARD_RPM_HASH_MISMATCH');
  }
  if (boot.rootEntryMatches === false) {
    rejectErrors.add('GUARD_ROOT_ENTRY_MISMATCH');
  }

  // 1. 确定性拒判（fail-closed 与静态架构红线）
  if (unit.indeterminate === true) {
    rejectErrors.add('GUARD_INDETERMINATE');
  }
  if (unit.hasSecureUiAssets === true) {
    rejectErrors.add('GUARD_SECURE_UI_OVERRIDE');
  }
  if ((unit.kind === 'datapack' || unit.kind === 'resourcepack') && unit.touchesDecodePath === true) {
    rejectErrors.add('GUARD_DECODE_PATH_FORBIDDEN');
  }
  if (unit.contractCompatible === false) {
    rejectErrors.add('GUARD_CONTRACT_INCOMPATIBLE');
  }
  if (unit.irSupported === false) {
    rejectErrors.add('GUARD_IR_UNSUPPORTED');
  }
  if (unit.slotDeclared === false) {
    rejectErrors.add('GUARD_SLOT_UNDECLARED');
  }
  if (unit.targetPolicy === 'closed') {
    rejectErrors.add('GUARD_POLICY_CLOSED');
  }
  if (unit.capAvailable === false) {
    rejectErrors.add('GUARD_CAP_UNAVAILABLE');
  }
  if (unit.budgetOk === false) {
    rejectErrors.add('GUARD_BUDGET_EXCEEDED');
  }
  if (unit.kind === 'codec' && unit.isolated !== true) {
    rejectErrors.add('GUARD_ISOLATION_REQUIRED');
  }
  if (isCodeUnit && unit.declaresPersistence !== true) {
    rejectErrors.add('GUARD_PERSISTENCE_UNDECLARED');
  }
  if (unit.slotReplaceTaken === true) {
    rejectErrors.add('GUARD_SLOT_REPLACE_TAKEN');
  }
  if (unit.slotNameTaken === true) {
    rejectErrors.add('GUARD_SLOT_NAME_TAKEN');
  }

  // 2. 四态签名确定性拒判
  if (sig.state === 'invalid') {
    rejectErrors.add('GUARD_SIGNATURE_INVALID');
  }
  if (channel === 'release' && isCodeUnit && sig.state === 'unsigned') {
    rejectErrors.add('GUARD_UNSIGNED_IN_RELEASE');
  }
  if (sig.state === 'valid' && sig.revoked === true) {
    rejectErrors.add('GUARD_PUBLISHER_REVOKED');
  }

  // 3. 发布者显示名防欺骗（NM1–NM3）
  if (pub.hasForbiddenChar === true) {
    rejectErrors.add('GUARD_NAME_FORBIDDEN_CHAR');
  }
  if (pub.confusable === true) {
    rejectErrors.add('GUARD_NAME_CONFUSABLE');
  }
  if (pub.charsetValid === false) {
    rejectErrors.add('GUARD_NAME_CHARSET');
  }

  if (rejectErrors.size > 0) {
    return {
      ok: false,
      verdict: 'reject',
      errors: [...rejectErrors],
      pendingCodes: [],
    };
  }

  // 4. 无确定性拒绝时，评估是否须挂起等待用户裁决（G7/G8）
  if (sig.state === 'valid') {
    if (sig.listed === false) {
      pendingCodes.add('GUARD_PUBLISHER_UNLISTED');
    }
    if (sig.keyConflict === true) {
      pendingCodes.add('GUARD_PUBLISHER_KEY_CONFLICT');
    }
  } else if (sig.state === 'unsigned') {
    if (sig.unsignedApproved !== true) {
      pendingCodes.add('GUARD_UNSIGNED_UNAPPROVED');
    }
  }

  if (unit.requiresConsent === true) {
    pendingCodes.add('GUARD_CONSENT_REQUIRED');
  }

  if (pendingCodes.size > 0) {
    return {
      ok: false,
      verdict: 'pending',
      errors: [...pendingCodes],
      pendingCodes: [...pendingCodes],
    };
  }

  return {
    ok: true,
    verdict: 'allow',
    errors: [],
    pendingCodes: [],
  };
}
