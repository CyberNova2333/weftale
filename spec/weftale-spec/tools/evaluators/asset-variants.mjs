export const VARIANT_RULE_MAX_BYTES = 64 * 1024;
export const VARIANT_MAX_RULES = 64;
export const VARIANT_MAX_NAMES_PER_RULE = 16;

const ALLOWED_AS = new Set(['bytes', 'text', 'json', 'texture', 'stream', 'font']);
const ALLOWED_TIERS = new Set(['unknown', 'low', 'standard']);
const SAFE_VARIANT_NAME_RE = /^[A-Za-z0-9._-]+$/;

function hasOnlyKeys(obj, allowed) {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    !Array.isArray(obj) &&
    Object.keys(obj).every((k) => allowed.includes(k))
  );
}

/** 仅对 ASCII 字母转小写，不额外构造语言回退链（INV-ASSET-004）。 */
export function normalizeVariantLanguage(language) {
  return String(language).replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function isSafeVariantName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 64 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('..') &&
    SAFE_VARIANT_NAME_RE.test(name)
  );
}

/**
 * 校验 <VPath>.variants.json V1 规则文档（INV-ASSET-001..003）。
 */
export function evaluateAssetVariants(doc) {
  const errors = new Set();

  if (!hasOnlyKeys(doc, ['format', 'rules']) || doc.format !== 1 || !Array.isArray(doc.rules)) {
    errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
    return { ok: false, errors: [...errors] };
  }

  const utf8Bytes = Buffer.byteLength(JSON.stringify(doc), 'utf8');
  if (utf8Bytes > VARIANT_RULE_MAX_BYTES) {
    errors.add('ASSET_VARIANTS_BUDGET_EXCEEDED');
  }

  if (doc.rules.length > VARIANT_MAX_RULES) {
    errors.add('ASSET_VARIANTS_RULE_LIMIT_EXCEEDED');
  }

  for (const rule of doc.rules) {
    if (!hasOnlyKeys(rule, ['as', 'when', 'variants'])) {
      errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
      continue;
    }

    if (typeof rule.as !== 'string' || !ALLOWED_AS.has(rule.as)) {
      errors.add('ASSET_VARIANTS_UNSUPPORTED_AS');
    }

    if (Object.hasOwn(rule, 'when')) {
      if (!hasOnlyKeys(rule.when, ['language', 'tier'])) {
        errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
      } else {
        if (
          Object.hasOwn(rule.when, 'language') &&
          (typeof rule.when.language !== 'string' || rule.when.language.length === 0)
        ) {
          errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
        }
        if (
          Object.hasOwn(rule.when, 'tier') &&
          (typeof rule.when.tier !== 'string' || !ALLOWED_TIERS.has(rule.when.tier))
        ) {
          errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
        }
      }
    }

    if (!Array.isArray(rule.variants) || rule.variants.length === 0) {
      errors.add('ASSET_VARIANTS_SCHEMA_INVALID');
    } else {
      if (rule.variants.length > VARIANT_MAX_NAMES_PER_RULE) {
        errors.add('ASSET_VARIANTS_RULE_LIMIT_EXCEEDED');
      }
      for (const variantName of rule.variants) {
        if (!isSafeVariantName(variantName)) {
          errors.add('ASSET_VARIANTS_NAME_UNSAFE');
        }
      }
    }
  }

  return {
    ok: errors.size === 0,
    errors: [...errors],
  };
}

/**
 * 在合法规则文档上按声明顺序计算匹配变体名序列（去重、语言仅 ASCII 小写精确比对）。
 */
export function matchAssetVariants(doc, as, env) {
  const targetLang = normalizeVariantLanguage(env?.language || 'und');
  const targetTier = ALLOWED_TIERS.has(env?.tier) ? env.tier : 'unknown';
  const selected = [];
  const seen = new Set();

  for (const rule of doc.rules) {
    if (rule.as !== as) continue;
    if (
      rule.when?.language !== undefined &&
      normalizeVariantLanguage(rule.when.language) !== targetLang
    ) {
      continue;
    }
    if (rule.when?.tier !== undefined && rule.when.tier !== targetTier) {
      continue;
    }
    for (const v of rule.variants) {
      if (!seen.has(v)) {
        seen.add(v);
        selected.push(v);
      }
    }
  }
  return selected;
}
