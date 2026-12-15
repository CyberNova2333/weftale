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
  /(?:^|[\s"'(=:])\/(?:home|Users|root)\/[A-Za-z0-9._-]+/u,
  /(?:^|[\s"'(=:])[A-Za-z]:\\Users\\[^\\/:*?"<>|\r\n]+/iu,
];

export const TELEMETRY_PAYLOAD_MAX_BYTES = 8192;

function hasForbiddenKeyName(key) {
  const normalized = String(key).toLowerCase();
  return FORBIDDEN_KEY_SUBSTRINGS.some((word) => normalized.includes(word));
}

function hasLocalPathValue(value) {
  if (typeof value !== 'string') return false;
  return LOCAL_PATH_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * 校验轻量遥测事件是否满足隐私键名禁令、本机绝对路径防泄露与 8192 字节上限。
 */
export function evaluateTelemetryEvent(event) {
  const errors = new Set();
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};

  for (const [key, val] of Object.entries(payload)) {
    if (hasForbiddenKeyName(key)) {
      errors.add('TELEMETRY_FORBIDDEN_KEY');
    }
    if (hasLocalPathValue(val)) {
      errors.add('TELEMETRY_LOCAL_PATH_LEAK');
    }
  }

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
