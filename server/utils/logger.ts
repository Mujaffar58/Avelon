const REDACTED_KEYS = new Set([
  'password',
  'passcode',
  'mpin',
  'otp',
  'token',
  'idtoken',
  'authorization',
  'cookie',
  'secret',
  'signature',
  'aadhaar',
  'aadhaarnumber',
  'rawaadhaar',
  'pan',
  'pannumber',
  'dataurl',
  'filebase64',
  'ciphertext',
  'razorpay_signature',
  'keysecret',
  'resettoken',
  'resendapikey',
  'apikey',
]);

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[depth-limit]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 500) return `[string:${value.length}B]`;
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 15).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redact(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>) {
    console.log(
      JSON.stringify({
        level: 'info',
        ts: new Date().toISOString(),
        msg: message,
        ...(meta ? { meta: redact(meta) } : {}),
      })
    );
  },
  warn(message: string, meta?: Record<string, unknown>) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        ts: new Date().toISOString(),
        msg: message,
        ...(meta ? { meta: redact(meta) } : {}),
      })
    );
  },
  error(message: string, meta?: Record<string, unknown>) {
    console.error(
      JSON.stringify({
        level: 'error',
        ts: new Date().toISOString(),
        msg: message,
        ...(meta ? { meta: redact(meta) } : {}),
      })
    );
  },
};
