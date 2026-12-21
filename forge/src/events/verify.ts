import { createHmac, timingSafeEqual } from 'node:crypto';

export const WINDOW_MS = 300_000;
export const MAX_BODY_BYTES = 64 * 1024;
const SIGNATURE_PREFIX = 'v1=';

export type Headers = Record<string, string[] | string | undefined>;

/** Web trigger header names arrive in any case; take the first value. */
export function header(headers: Headers, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== wanted) continue;
    return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

export function sign(secret: string, timestamp: string, body: string): string {
  return SIGNATURE_PREFIX + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/**
 * True only for a fresh timestamp and a matching signature over that timestamp and the raw body.
 * Every failure looks the same to the caller.
 */
export function verified(input: {
  secret: string | undefined;
  headers: Headers;
  body: string;
  now: number;
}): boolean {
  const { secret, headers, body, now } = input;
  if (!secret) return false;
  const timestamp = header(headers, 'x-tabibu-timestamp');
  const signature = header(headers, 'x-tabibu-signature');
  if (!timestamp || !signature || !/^\d{13}$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp)) > WINDOW_MS) return false;
  const expected = Buffer.from(sign(secret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
