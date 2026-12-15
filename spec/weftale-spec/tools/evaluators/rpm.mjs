import crypto from 'node:crypto';

const CONTRACT_RE = /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/;
const IMPL_SLOT_RE = /^[a-z][a-z0-9]*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*@[1-9][0-9]*$/;
const TAGGED_HASH_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * 按 RFC 8785 (JCS) 确定性序列化 JSON 值：对象键按 UTF-16 码元升序排列，忽略 undefined 属性。
 */
export function canonicalizeJcs(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('JCS 不支持 NaN 或 Infinity');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalizeJcs(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const pairs = keys.map((k) => {
      if (value[k] === undefined) {
        throw new TypeError(`JCS 不支持 undefined 字段: ${k}`);
      }
      return `${JSON.stringify(k)}:${canonicalizeJcs(value[k])}`;
    });
    return `{${pairs.join(',')}}`;
  }
  throw new TypeError(`JCS 不支持的值类型: ${typeof value}`);
}

export function computeRpmManifestHash(rpmBody) {
  const {
    buildId,
    buildChannel,
    rootPlugins,
    services,
    slots,
    registries,
    builtinPacks,
  } = rpmBody;
  const canonical = canonicalizeJcs({
    buildId,
    buildChannel,
    rootPlugins,
    services,
    slots,
    registries,
    builtinPacks,
  });
  return `sha256:${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}

/**
 * 校验 RPM（Root Plugin Manifest）的语义不变量（INV-RPM-001..005）。
 */
export function evaluateRpm(rpm) {
  const errors = new Set();

  for (const root of rpm?.rootPlugins ?? []) {
    const m = CONTRACT_RE.exec(String(root?.contract ?? ''));
    if (!m || m[1] !== root?.id) {
      errors.add('RPM_ROOT_CONTRACT_ID_MISMATCH');
    }
  }

  for (const svc of rpm?.services ?? []) {
    if (svc?.invokePolicy === 'ask-on-use') {
      errors.add('RPM_SERVICE_INVOKE_FORBIDS_ASK_ON_USE');
    }
    for (const method of svc?.methods ?? []) {
      if (method?.policy === 'ask-on-use' && method?.async !== true) {
        errors.add('RPM_ASK_ON_USE_REQUIRES_ASYNC');
      }
    }
  }

  for (const slot of rpm?.slots ?? []) {
    const hasDeprecatedFlag = slot?.deprecated === true;
    const hasDeprecatedMeta =
      slot?.replacedBy !== undefined || slot?.deprecatedSince !== undefined;

    if (hasDeprecatedFlag && slot?.kind !== 'registry') {
      errors.add('RPM_DEPRECATED_SLOT_INVALID');
    }
    if (hasDeprecatedMeta && !hasDeprecatedFlag) {
      errors.add('RPM_DEPRECATED_SLOT_INVALID');
    }
    if (
      slot?.replacedBy !== undefined &&
      (!IMPL_SLOT_RE.test(String(slot.replacedBy)) || slot.replacedBy === slot.id)
    ) {
      errors.add('RPM_DEPRECATED_SLOT_INVALID');
    }
    if (
      slot?.deprecatedSince !== undefined &&
      !CONTRACT_RE.test(String(slot.deprecatedSince))
    ) {
      errors.add('RPM_DEPRECATED_SLOT_INVALID');
    }
  }

  try {
    const expectedHash = computeRpmManifestHash(rpm ?? {});
    if (
      typeof rpm?.manifestHash !== 'string' ||
      !TAGGED_HASH_RE.test(rpm.manifestHash) ||
      rpm.manifestHash !== expectedHash
    ) {
      errors.add('RPM_MANIFEST_HASH_MISMATCH');
    }
  } catch {
    errors.add('RPM_MANIFEST_HASH_MISMATCH');
  }

  return {
    ok: errors.size === 0,
    errors: [...errors],
  };
}
