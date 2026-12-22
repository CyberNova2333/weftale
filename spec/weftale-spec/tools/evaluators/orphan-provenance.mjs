const STABLE_ID_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NAMESPACE_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

const LOCAL_PATH_PATTERNS = [
  /\bfile:\/\/[^\s"'<>]*/iu,
  /(?:^|[\s"'(=:])\/(?:home|Users|root|var|etc|opt|mnt)\/[A-Za-z0-9._-]+/u,
  /(?:^|[\s"'(=:])[A-Za-z]:[\\/](?:Users|Windows|Program Files)[\\/][^\\/:*?"<>|\r\n]+/iu,
];

function isNonNegSafeInt(v) {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function hasAbsoluteLocalPath(value) {
  if (typeof value !== 'string') return false;
  return LOCAL_PATH_PATTERNS.some((re) => re.test(value));
}

function isValidBlockId(raw) {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = JSON.parse(raw);
    return (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed.every((item) => typeof item === 'string') &&
      parsed[0].length > 0 &&
      parsed[1].length > 0 &&
      NAMESPACE_RE.test(parsed[2])
    );
  } catch {
    return false;
  }
}

/**
 * 校验 Orphan Provenance Schema v2（对齐 weftale/src/core/save/data.ts copyProvenance）。
 * 依 GC6，任一错误即视为登记损坏，清理器必须 fail-closed 拒绝删档。
 */
export function evaluateOrphanProvenance(record) {
  const errors = new Set();

  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, errors: ['ORPHAN_SCHEMA_INVALID'] };
  }

  const allowedKeys = new Set([
    'schema',
    'unitId',
    'unitName',
    'version',
    'blockId',
    'summary',
    'bytes',
    'firstWrittenAt',
    'lastClaimedAt',
    'cleanable',
  ]);
  for (const k of Object.keys(record)) {
    if (!allowedKeys.has(k)) {
      errors.add('ORPHAN_SCHEMA_INVALID');
    }
  }

  if (
    record.schema !== 2 ||
    typeof record.unitId !== 'string' ||
    !STABLE_ID_RE.test(record.unitId) ||
    typeof record.version !== 'string' ||
    !SEMVER_RE.test(record.version) ||
    typeof record.unitName !== 'string' ||
    record.unitName.trim().length === 0 ||
    record.unitName.length > 128 ||
    typeof record.summary !== 'string' ||
    record.summary.trim().length === 0 ||
    record.summary.length > 256 ||
    !isNonNegSafeInt(record.bytes) ||
    !isNonNegSafeInt(record.firstWrittenAt) ||
    !isNonNegSafeInt(record.lastClaimedAt)
  ) {
    errors.add('ORPHAN_SCHEMA_INVALID');
  }

  if (
    isNonNegSafeInt(record.firstWrittenAt) &&
    isNonNegSafeInt(record.lastClaimedAt) &&
    record.lastClaimedAt < record.firstWrittenAt
  ) {
    errors.add('ORPHAN_TIMESTAMP_REGRESSION');
  }

  if (!isValidBlockId(record.blockId)) {
    errors.add('ORPHAN_BLOCK_ID_INVALID');
  }

  if (hasAbsoluteLocalPath(record.summary) || hasAbsoluteLocalPath(record.unitName)) {
    errors.add('ORPHAN_SUMMARY_PATH_LEAK');
  }

  if (record.cleanable !== 'public' && record.cleanable !== 'closed') {
    errors.add('ORPHAN_CLEANABLE_INVALID');
  }

  return {
    ok: errors.size === 0,
    errors: [...errors],
  };
}
