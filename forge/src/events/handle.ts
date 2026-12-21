import type { AnyEnvelope } from '../contract';
import { JiraError } from '../jira/client';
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
  lockSubject: (subject: string) => Promise<boolean>;
  unlockSubject: (subject: string) => Promise<void>;
  apply: (event: AnyEnvelope) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

/** The one subject whose state an event changes, or undefined when it has none. Serialised per subject. */
function subjectOf(event: AnyEnvelope): string | undefined {
  switch (event.type) {
    case 'case.stageChanged':
    case 'case.prereadCompared':
      return event.payload.caseRef;
    case 'alert.approved':
    case 'alert.countChanged':
    case 'alert.delivered':
    case 'alert.retracted':
      return event.payload.alertRef;
    case 'service.requestCreated':
    case 'service.statusChanged':
      return event.payload.requestRef;
    default:
      return undefined;
  }
}

/**
 * Whether a later delivery may get past this failure: Jira throttling or
 * refusing with a 5xx, a dropped connection, or a timeout. The message is
 * read only to tell those apart; it is never logged.
 */
function retryable(error: unknown): boolean {
  if (error instanceof JiraError) {
    return error.status === 429 || error.status >= 500;
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return true;
    }
    return error instanceof TypeError && /fetch|network|socket/i.test(error.message);
  }
  return false;
}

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

  // One event per subject at a time: a second event for the same subject
  // answers 503 with its claim released, so the sender's retry applies it
  // once this one finishes instead of racing it.
  const subject = subjectOf(event);
  let locked = false;
  if (subject !== undefined) {
    locked = await deps.lockSubject(subject);
    if (!locked) {
      await deps.ledger.release(event.eventId);
      return reply(503);
    }
  }
  try {
    await deps.apply(event);
  } catch (error) {
    await deps.ledger.release(event.eventId);
    deps.log(`event ${event.type} failed: ${error instanceof Error ? error.name : 'unknown'}`);
    return reply(retryable(error) ? 503 : 422);
  } finally {
    // A failed unlock must not undo an applied event; the lock's TTL frees it.
    if (locked && subject !== undefined) {
      await deps.unlockSubject(subject).catch(() => deps.log(`event ${event.type}: unlock failed`));
    }
  }
  await deps.ledger.complete(event.eventId);
  return reply(200);
}
