import type { AnyEnvelope } from '../contract';
import type { EventLedger } from '../store/kvs';
import { parseEnvelope } from './parse';
import { MAX_BODY_BYTES, verified, type Headers } from './verify';

export interface WebTriggerRequest {
  headers?: Headers;
  body?: string;
}

export interface WebTriggerResponse {
  statusCode: number;
  headers: Record<string, string[]>;
  body: string;
}

export interface HandleDeps {
  secret: () => Promise<string | undefined>;
  ledger: EventLedger;
  apply: (event: AnyEnvelope) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

/** Jira or the network refused for a reason a later delivery may get past. */
export class RetryableError extends Error {}

const reply = (statusCode: number, body: Record<string, unknown> = {}): WebTriggerResponse => ({
  statusCode,
  headers: { 'content-type': ['application/json'] },
  body: JSON.stringify(body),
});

/**
 * Verify, then parse, then apply once. The body is never parsed before the signature passes, and
 * nothing from it is logged.
 */
export async function handleEvent(req: WebTriggerRequest, deps: HandleDeps): Promise<WebTriggerResponse> {
  const body = req.body ?? '';
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return reply(413);
  const ok = verified({ secret: await deps.secret(), headers: req.headers ?? {}, body, now: deps.now() });
  if (!ok) return reply(401);

  const parsed = parseEnvelope(body);
  if (!parsed.ok) {
    deps.log(`event refused: ${parsed.problem}`);
    return reply(400);
  }
  const { event } = parsed;

  const claim = await deps.ledger.claim(event.eventId);
  if (claim === 'done') return reply(200, { duplicate: true });
  if (claim === 'busy') return reply(503);

  try {
    await deps.apply(event);
  } catch (error) {
    await deps.ledger.release(event.eventId);
    deps.log(`event ${event.type} failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return reply(error instanceof RetryableError ? 503 : 500);
  }
  await deps.ledger.complete(event.eventId);
  return reply(200);
}
