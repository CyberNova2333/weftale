const FORBIDDEN_KEY_SUBSTRINGS = [
  'token',
  'secret',
  'password',
  'authorization',
  'cookie',
  'savedata',
  'email',
  'phone',
];

const LOCAL_PATH_PATTERNS = [
  /\bfile:\/\/[^\s"'<>]*/iu,
  /(?:^|[\s"'(=:])\/(?:home|Users|root|var|etc|opt|mnt)\/[A-Za-z0-9._-]+/u,
  /(?:^|[\s"'(=:])[A-Za-z]:[\\/](?:Users|Windows|Program Files)[\\/][^\\/:*?"<>|\r\n]+/iu,
];

export const TELEMETRY_PAYLOAD_MAX_BYTES = 8192;
const MAX_WALK_DEPTH = 32;

function hasForbiddenKeyName(key) {
  const normalized = String(key).toLowerCase();
  return FORBIDDEN_KEY_SUBSTRINGS.some((word) => normalized.includes(word));
}

function hasLocalPathValue(value) {
  if (typeof value !== 'string') return false;
  return LOCAL_PATH_PATTERNS.some((pattern) => pattern.test(value));
}

function inspectPayloadValue(value, errors, depth = 0) {
  if (depth > MAX_WALK_DEPTH) return;
  if (typeof value === 'string') {
    if (hasLocalPathValue(value)) {
      errors.add('TELEMETRY_LOCAL_PATH_LEAK');
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) {
      inspectPayloadValue(item, errors, depth + 1);
    }
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (hasForbiddenKeyName(key)) {
      errors.add('TELEMETRY_FORBIDDEN_KEY');
    }
    inspectPayloadValue(val, errors, depth + 1);
  }
}

/**
 * 校验轻量遥测事件是否满足隐私键名禁令、本机绝对路径防泄露与 8192 字节上限。
 */
export function evaluateTelemetryEvent(event) {
  const errors = new Set();
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};

  inspectPayloadValue(payload, errors, 0);

  for (const topVal of [event?.appId, event?.name]) {
    if (hasLocalPathValue(topVal)) {
      errors.add('TELEMETRY_LOCAL_PATH_LEAK');
    }
  }

  const payloadBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (payloadBytes > TELEMETRY_PAYLOAD_MAX_BYTES) {
    errors.add('TELEMETRY_PAYLOAD_TOO_LARGE');
  }

  return {
    ok: errors.size === 0,
    payloadBytes,
    errors: [...errors],
  };
}
