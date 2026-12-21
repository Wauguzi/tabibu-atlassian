/**
 * The one door from Atlassian back into Firebase. Forge calls it through the `tabibu` remote with
 * a Forge Invocation Token; a request from anyone else, or from a site that is not paired, gets
 * 401. It stores counts and outcomes only, and never changes a case, a report or an alert.
 */
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

import type { Firestore } from 'firebase-admin/firestore';

import { refOf } from './atlassian-events';
import { CHECKLIST_STEP_KEYS } from './checklist-steps';
import { buildQuery, queryById } from './queries';

export const WRITE_BACKS = 'atlassianWriteBacks';
export const CHECKLIST_SIGNALS = 'alertChecklistSignals';
/** From the developer console, never from the token: the FIT's audience must be this app. */
export const FORGE_APP_ID = 'ari:cloud:ecosystem::app/2a1a9617-664e-46ee-b72c-4f85d913aaa8';
export const FIT_ISSUER = 'forge/invocation-token';
export const JWKS_URL = 'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json';
const MAX_BODY_BYTES = 16 * 1024;
const SKEW_S = 30;
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_REFRESH_MIN_MS = 60 * 1000;

export type WriteBack =
  | { op: 'checklist.progress'; alertRef: string; stepKey: string; done: boolean; doneCount: number; total: number; at: string }
  | { op: 'qa.outcome'; caseRef: string; outcome: 'PrereadMissed' | 'PrereadOverCalled' | 'NoActionNeeded'; at: string }
  | { op: 'service.reply'; requestRef: string; at: string };

export interface RemoteRequest {
  method: string;
  authorization: string | undefined;
  rawBody: Buffer | undefined;
}

export interface RemoteResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface RemoteDeps {
  db: Firestore;
  now: () => Date;
  log: (line: string) => void;
  refKey: string;
}

interface Fit {
  cloudId: string;
}

// ---- The token -------------------------------------------------------------------------------

function decodeJson(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Caches Atlassian's signing keys; an unknown key id fetches them again, at most once a minute. */
export class KeySet {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastFetchFailed = false;

  constructor(private readonly load: () => Promise<unknown>) {}

  async key(kid: string, nowMs: number): Promise<KeyObject | undefined> {
    const stale = nowMs - this.fetchedAt > JWKS_TTL_MS;
    const missing = !this.keys.has(kid) && nowMs - this.fetchedAt > JWKS_REFRESH_MIN_MS;
    if (stale || missing) await this.refresh(nowMs);
    const found = this.keys.get(kid);
    // An outage is not a bad token: the caller answers 503 so Forge retries.
    if (!found && this.lastFetchFailed) throw new Error('signing keys unavailable');
    return found;
  }

  private async refresh(nowMs: number): Promise<void> {
    // Stamped before the fetch, so a failed fetch still backs off: during
    // an outage the keys are fetched at most once a minute, not per request.
    this.fetchedAt = nowMs;
    let doc: unknown;
    try {
      doc = await this.load();
    } catch {
      this.lastFetchFailed = true;
      return;
    }
    this.lastFetchFailed = false;
    const next = new Map<string, KeyObject>();
    const list = isRecord(doc) && Array.isArray(doc.keys) ? doc.keys : [];
    for (const jwk of list) {
      if (!isRecord(jwk) || jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      if (jwk.alg !== undefined && jwk.alg !== 'RS256') continue;
      try {
        next.set(jwk.kid, createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' }));
      } catch {
        continue;
      }
    }
    this.keys = next;
  }
}

/** RS256 against Atlassian's keys; issuer, audience, app id and lifetime all checked. */
export async function verifyFit(token: string, keys: KeySet, now: Date): Promise<Fit | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const header = decodeJson(h);
  if (!isRecord(header) || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  const key = await keys.key(header.kid, now.getTime());
  if (!key) return null;
  let signed = false;
  try {
    signed = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  } catch {
    signed = false;
  }
  if (!signed) return null;

  const nowS = Math.floor(now.getTime() / 1000);
  const claims = decodeJson(p);
  if (!isRecord(claims)) return null;
  if (claims.iss !== FIT_ISSUER) return null;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(FORGE_APP_ID)) return null;
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < nowS) return null;
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf - SKEW_S > nowS)) return null;
  // Isolated Cloud signs with other keys; this app is not offered there.
  if (claims.icLabel !== undefined) return null;
  const app = claims.app;
  if (!isRecord(app) || app.id !== FORGE_APP_ID) return null;
  const context = claims.context;
  if (!isRecord(context) || typeof context.cloudId !== 'string' || !/^[0-9a-f-]{36}$/.test(context.cloudId)) return null;
  return { cloudId: context.cloudId };
}

// ---- The body --------------------------------------------------------------------------------

const ALERT_REF = /^alert_[0-9a-f]{16}$/;
const CASE_REF = /^case_[0-9a-f]{16}$/;
const REQ_REF = /^req_[0-9a-f]{16}$/;
/** A tick's `at` may run ahead of this clock by at most this much. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
type Outcome = Extract<WriteBack, { op: 'qa.outcome' }>['outcome'];
const OUTCOMES: readonly string[] = ['PrereadMissed', 'PrereadOverCalled', 'NoActionNeeded'] satisfies Outcome[];

function isOutcome(v: unknown): v is Outcome {
  return typeof v === 'string' && OUTCOMES.includes(v);
}

function isIso(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
}

function exactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const have = Object.keys(o).sort();
  return have.length === keys.length && [...keys].sort().every((k, i) => k === have[i]);
}

function isCount(v: unknown, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
}

/** Exactly the contract's three shapes; anything else, including an extra field, is refused. */
export function parseWriteBack(raw: unknown): WriteBack | null {
  if (!isRecord(raw)) return null;
  switch (raw.op) {
    case 'checklist.progress':
      if (!exactKeys(raw, ['op', 'alertRef', 'stepKey', 'done', 'doneCount', 'total', 'at'])) return null;
      if (typeof raw.alertRef !== 'string' || !ALERT_REF.test(raw.alertRef)) return null;
      if (typeof raw.stepKey !== 'string' || !(CHECKLIST_STEP_KEYS as readonly string[]).includes(raw.stepKey)) return null;
      if (typeof raw.done !== 'boolean' || !isIso(raw.at)) return null;
      if (!isCount(raw.total, 100) || raw.total < 1 || !isCount(raw.doneCount, raw.total)) return null;
      return {
        op: raw.op, alertRef: raw.alertRef, stepKey: raw.stepKey, done: raw.done,
        doneCount: raw.doneCount, total: raw.total, at: raw.at,
      };
    case 'qa.outcome':
      if (!exactKeys(raw, ['op', 'caseRef', 'outcome', 'at'])) return null;
      if (typeof raw.caseRef !== 'string' || !CASE_REF.test(raw.caseRef)) return null;
      if (!isOutcome(raw.outcome) || !isIso(raw.at)) return null;
      return { op: raw.op, caseRef: raw.caseRef, outcome: raw.outcome, at: raw.at };
    case 'service.reply':
      if (!exactKeys(raw, ['op', 'requestRef', 'at'])) return null;
      if (typeof raw.requestRef !== 'string' || !REQ_REF.test(raw.requestRef) || !isIso(raw.at)) return null;
      return { op: raw.op, requestRef: raw.requestRef, at: raw.at };
    default:
      return null;
  }
}

// ---- Storing ---------------------------------------------------------------------------------

async function pairedSite(db: Firestore, cloudId: string): Promise<string | undefined> {
  const snap = await buildQuery(db, queryById('atlassianInstallations.byCloudId'), [cloudId]).get();
  return snap.docs.find((d) => d.get('active') === true)?.id;
}

/** Newest `at` wins, per step for ticks, so a late retry never undoes a later click. */
async function store(db: Firestore, site: string, wb: WriteBack, receivedAt: string): Promise<void> {
  if (wb.op === 'service.reply') return;
  const ref = wb.op === 'checklist.progress' ? wb.alertRef : wb.caseRef;
  const doc = db.collection(WRITE_BACKS).doc(`${ref}__${site}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(doc);
    const prevAt = String(snap.get('at') ?? '');
    const newer = prevAt === '' || Date.parse(wb.at) >= Date.parse(prevAt);
    if (wb.op === 'qa.outcome') {
      if (!newer) return;
      tx.set(doc, { op: wb.op, site, ref, outcome: wb.outcome, at: wb.at, receivedAt });
      return;
    }
    const steps = (snap.get('steps') ?? {}) as Record<string, { done: boolean; at: string }>;
    const prevStep = steps[wb.stepKey];
    if (prevStep && Date.parse(wb.at) < Date.parse(prevStep.at)) return;
    const update: Record<string, unknown> = {
      op: wb.op, site, ref, receivedAt,
      [`steps.${wb.stepKey}`]: { done: wb.done, at: wb.at },
    };
    if (newer) Object.assign(update, { doneCount: wb.doneCount, total: wb.total, at: wb.at });
    if (snap.exists) tx.update(doc, update);
    else tx.set(doc, {
      op: wb.op, site, ref, receivedAt, doneCount: wb.doneCount, total: wb.total, at: wb.at,
      steps: { [wb.stepKey]: { done: wb.done, at: wb.at } },
    });
  });
}

/**
 * Points the owning alert's approvers at the tick just stored: one field with the
 * server's receive time in `alertChecklistSignals/{alertUid}`, never the alert
 * itself (writing it would fire delivery and the mirror, and could loop). Demo
 * incidents have refs no alert owns, so they match nothing. A failure here is
 * the caller's to log; the stored write-back stands either way.
 */
export async function signalApprovers(
  deps: RemoteDeps,
  wb: Extract<WriteBack, { op: 'checklist.progress' }>,
  receivedAt: string,
): Promise<void> {
  if (deps.refKey === '') return;
  const snap = await buildQuery(deps.db, queryById('alerts.byDecidedAtDesc'), []).limit(50).get();
  for (const doc of snap.docs) {
    const status = doc.get('status');
    if (status !== 'Approved' && status !== 'Delivered') continue;
    if (refOf(deps.refKey, 'alert', doc.id) !== wb.alertRef) continue;
    const signalRef = deps.db.collection(CHECKLIST_SIGNALS).doc(doc.id);
    // Monotone: concurrent ticks store out of order, so the signal only
    // ever moves forward to the newest receive time.
    await deps.db.runTransaction(async (tx) => {
      const snap = await tx.get(signalRef);
      const prev: unknown = snap.get('at');
      if (typeof prev === 'string' && Date.parse(prev) > Date.parse(receivedAt)) return;
      tx.set(signalRef, { at: receivedAt });
    });
    return;
  }
}

export async function handleRemote(req: RemoteRequest, keys: KeySet, deps: RemoteDeps): Promise<RemoteResponse> {
  if (req.method !== 'POST') return { status: 405, body: {} };
  const raw = req.rawBody ?? Buffer.alloc(0);
  if (raw.length > MAX_BODY_BYTES) return { status: 413, body: {} };
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.authorization ?? '');
  let fit: Fit | null;
  try {
    fit = match ? await verifyFit(match[1], keys, deps.now()) : null;
  } catch {
    deps.log('atlassian key fetch failed');
    return { status: 503, body: {} };
  }
  if (!fit) return { status: 401, body: {} };
  const site = await pairedSite(deps.db, fit.cloudId);
  if (!site) return { status: 401, body: {} };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    parsed = undefined;
  }
  const wb = parseWriteBack(parsed);
  if (!wb) {
    deps.log(`atlassian ${site} sent an unreadable write-back`);
    return { status: 400, body: {} };
  }
  const now = deps.now();
  if (Date.parse(wb.at) > now.getTime() + MAX_CLOCK_SKEW_MS) {
    deps.log(`atlassian ${site} write-back at too far in future`);
    return { status: 400, body: {} };
  }
  if (wb.op === 'service.reply') return { status: 202, body: { stored: false } };
  const receivedAt = now.toISOString();
  await store(deps.db, site, wb, receivedAt);
  if (wb.op === 'checklist.progress') {
    try {
      await signalApprovers(deps, wb, receivedAt);
    } catch {
      // The write-back is stored; a failed signal must not change the 200.
      deps.log('checklist signal failed');
    }
  }
  return { status: 200, body: { ok: true } };
}
