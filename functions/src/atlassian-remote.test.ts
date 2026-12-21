import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

import { refOf } from './atlassian-events';
import { emulatorDeps, resetEmulators } from './emulator.test-support';
import { INSTALLATIONS } from './atlassian-publish';
import {
  CHECKLIST_SIGNALS,
  FIT_ISSUER,
  FORGE_APP_ID,
  handleRemote,
  KeySet,
  parseWriteBack,
  signalApprovers,
  WRITE_BACKS,
  type RemoteDeps,
} from './atlassian-remote';

const CLOUD = 'd0d52620-3203-4cfa-8db5-f2587155f0dd';
const NOW = new Date('2026-12-18T12:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const ALERT = 'alert_0123456789abcdef';
const CASE = 'case_0123456789abcdef';

const atlassianKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...atlassianKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] };

function b64(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}

function fit(over: Record<string, unknown> = {}, key = atlassianKey.privateKey, kid = 'k1'): string {
  const claims = {
    iss: FIT_ISSUER,
    aud: FORGE_APP_ID,
    iat: NOW_S - 5,
    nbf: NOW_S - 5,
    exp: NOW_S + 55,
    app: { id: FORGE_APP_ID, installationId: 'ari:cloud:ecosystem::installation/x' },
    context: { cloudId: CLOUD },
    ...over,
  };
  const head = `${b64({ alg: 'RS256', kid, typ: 'JWT' })}.${b64(claims)}`;
  return `${head}.${sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}

const tick = (over: Record<string, unknown> = {}) => ({
  op: 'checklist.progress',
  alertRef: ALERT,
  stepKey: 'verify-confirm',
  done: true,
  doneCount: 1,
  total: 8,
  at: '2026-12-18T11:00:00.000Z',
  ...over,
});

function deps(refKey = ''): { deps: RemoteDeps; logs: string[] } {
  const logs: string[] = [];
  return { deps: { db: emulatorDeps().db, now: () => NOW, log: (l) => logs.push(l), refKey }, logs };
}

const keys = () => new KeySet(async () => jwks);

async function call(body: unknown, token = fit(), method = 'POST', custom?: { deps: RemoteDeps; logs: string[] }) {
  const { deps: d, logs } = custom ?? deps();
  const out = await handleRemote(
    { method, authorization: `Bearer ${token}`, rawBody: Buffer.from(JSON.stringify(body)) },
    keys(),
    d,
  );
  return { ...out, logs };
}

const REF_KEY = 'test-ref-key';

async function seedAlert(uid: string, status: string): Promise<void> {
  await emulatorDeps().db.collection('alerts').doc(uid).set({
    status,
    decidedAt: '2026-12-19T00:00:00.000Z',
  });
}

async function signals(): Promise<Record<string, unknown>[]> {
  const snap = await emulatorDeps().db.collection(CHECKLIST_SIGNALS).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function pair(active = true) {
  await emulatorDeps().db.collection(INSTALLATIONS).doc('demo').set({
    active,
    cloudId: CLOUD,
    webTriggerUrl: 'https://x.atlassian-dev.net/y',
    secret: 's'.repeat(43),
  });
}

async function writeBacks(): Promise<Record<string, unknown>[]> {
  const snap = await emulatorDeps().db.collection(WRITE_BACKS).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

describe('atlassian-remote', () => {
  beforeEach(async () => {
    await resetEmulators();
    await pair();
  });

  it('stores a checklist tick from a paired site with a valid token', async () => {
    const out = await call(tick());
    assert.equal(out.status, 200);
    const [doc] = await writeBacks();
    assert.equal(doc.id, `${ALERT}__demo`);
    assert.deepEqual(
      { doneCount: doc.doneCount, total: doc.total, steps: doc.steps },
      { doneCount: 1, total: 8, steps: { 'verify-confirm': { done: true, at: '2026-12-18T11:00:00.000Z' } } },
    );
  });

  it('refuses, and stores nothing, for any token that is not a live Forge token for this app', async () => {
    const bad: [string, string][] = [
      ['stranger key', fit({}, strangerKey.privateKey)],
      ['unknown kid', fit({}, atlassianKey.privateKey, 'k9')],
      ['other issuer', fit({ iss: 'someone' })],
      ['other audience', fit({ aud: 'ari:cloud:ecosystem::app/other' })],
      ['other app id', fit({ app: { id: 'ari:cloud:ecosystem::app/other' } })],
      ['expired', fit({ exp: NOW_S - 120 })],
      ['not yet valid', fit({ nbf: NOW_S + 120 })],
      ['isolated cloud', fit({ icLabel: 'orange' })],
      ['no cloud id', fit({ context: {} })],
      ['unpaired site', fit({ context: { cloudId: '11111111-2222-3333-4444-555555555555' } })],
      ['garbage', 'a.b.c'],
    ];
    for (const [name, token] of bad) {
      const out = await call(tick(), token);
      assert.equal(out.status, 401, name);
      assert.deepEqual(out.body, {}, name);
    }
    const tampered = fit().split('.');
    tampered[1] = b64({ ...JSON.parse(Buffer.from(tampered[1], 'base64url').toString()), context: { cloudId: CLOUD, x: 1 } });
    assert.equal((await call(tick(), tampered.join('.'))).status, 401, 'tampered claims');
    assert.deepEqual(await writeBacks(), []);
  });

  it('refuses a site that has been unpaired', async () => {
    await pair(false);
    assert.equal((await call(tick())).status, 401);
  });

  it('refuses a missing header, a GET and an oversized body', async () => {
    const { deps: d } = deps();
    const none = await handleRemote({ method: 'POST', authorization: undefined, rawBody: Buffer.from('{}') }, keys(), d);
    assert.equal(none.status, 401);
    assert.equal((await call(tick(), fit(), 'GET')).status, 405);
    const big = await handleRemote(
      { method: 'POST', authorization: `Bearer ${fit()}`, rawBody: Buffer.alloc(17 * 1024, 'a') },
      keys(),
      d,
    );
    assert.equal(big.status, 413);
  });

  it('refuses a body outside the contract, logging no content', async () => {
    const out = await call(tick({ comment: 'Patient called back' }));
    assert.equal(out.status, 400);
    assert.ok(out.logs.every((l) => !l.includes('Patient')));
    assert.deepEqual(await writeBacks(), []);
  });

  it('never lets an older tick undo a newer one', async () => {
    await call(tick({ done: true, doneCount: 2, at: '2026-12-18T11:05:00.000Z' }));
    await call(tick({ done: false, doneCount: 1, at: '2026-12-18T11:00:00.000Z' }));
    const [doc] = await writeBacks();
    assert.equal(doc.doneCount, 2);
    assert.deepEqual(doc.steps, { 'verify-confirm': { done: true, at: '2026-12-18T11:05:00.000Z' } });
  });

  it('keeps each step, and the counts from the newest tick', async () => {
    await call(tick({ at: '2026-12-18T11:00:00.000Z' }));
    await call(tick({ stepKey: 'line-list', doneCount: 2, at: '2026-12-18T11:02:00.000Z' }));
    const [doc] = await writeBacks();
    assert.equal(doc.doneCount, 2);
    assert.deepEqual(Object.keys(doc.steps as object).sort(), ['line-list', 'verify-confirm']);
  });

  it('stores the newest QA outcome', async () => {
    await call({ op: 'qa.outcome', caseRef: CASE, outcome: 'PrereadMissed', at: '2026-12-18T11:05:00.000Z' });
    await call({ op: 'qa.outcome', caseRef: CASE, outcome: 'NoActionNeeded', at: '2026-12-18T11:00:00.000Z' });
    const [doc] = await writeBacks();
    assert.equal(doc.id, `${CASE}__demo`);
    assert.equal(doc.outcome, 'PrereadMissed');
  });

  it('answers a service reply 202 and stores nothing', async () => {
    const out = await call({ op: 'service.reply', requestRef: 'req_0123456789abcdef', at: '2026-12-18T11:00:00.000Z' });
    assert.equal(out.status, 202);
    assert.deepEqual(await writeBacks(), []);
  });

  it('signals only the matching approved alert, with only the receive time', async () => {
    await seedAlert('a1', 'Approved');
    const out = await call(tick({ alertRef: refOf(REF_KEY, 'alert', 'a1') }), fit(), 'POST', deps(REF_KEY));
    assert.equal(out.status, 200);
    const docs = await signals();
    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.id, 'a1');
    assert.deepEqual(Object.keys(docs[0] ?? {}).sort(), ['at', 'id']);
    assert.equal(docs[0]?.at, NOW.toISOString());
  });

  it('signals no rejected alert with the same ref', async () => {
    await seedAlert('a1', 'Rejected');
    const out = await call(tick({ alertRef: refOf(REF_KEY, 'alert', 'a1') }), fit(), 'POST', deps(REF_KEY));
    assert.equal(out.status, 200);
    assert.deepEqual(await signals(), []);
  });

  it('signals nothing for an unknown ref', async () => {
    await seedAlert('a1', 'Approved');
    const out = await call(tick({ alertRef: refOf(REF_KEY, 'alert', 'demo-only') }), fit(), 'POST', deps(REF_KEY));
    assert.equal(out.status, 200);
    assert.deepEqual(await signals(), []);
  });

  it('signals nothing without a ref key, but still stores the tick', async () => {
    await seedAlert('a1', 'Approved');
    const out = await call(tick({ alertRef: refOf(REF_KEY, 'alert', 'a1') }));
    assert.equal(out.status, 200);
    assert.deepEqual(await signals(), []);
    assert.equal((await writeBacks()).length, 1);
  });

  it('still returns 200 with the tick stored when the signal write throws', async () => {
    await seedAlert('a1', 'Approved');
    const real = emulatorDeps().db;
    const throwing = new Proxy(real, {
      get(target, prop) {
        if (prop === 'collection') {
          return (name: string) =>
            name === CHECKLIST_SIGNALS
              ? { doc: () => ({ set: async () => { throw new Error('signal write failed'); } }) }
              : target.collection(name);
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const custom = deps(REF_KEY);
    custom.deps = { ...custom.deps, db: throwing as unknown as RemoteDeps['db'] };
    const out = await call(tick({ alertRef: refOf(REF_KEY, 'alert', 'a1') }), fit(), 'POST', custom);
    assert.equal(out.status, 200);
    assert.equal((await writeBacks()).length, 1);
    assert.deepEqual(out.logs, ['checklist signal failed']);
  });

  it('refuses a tick whose at is more than five minutes in the future', async () => {
    const out = await call(tick({ at: '2099-01-01T00:00:00.000Z' }));
    assert.equal(out.status, 400);
    assert.deepEqual(await writeBacks(), []);
    assert.ok(out.logs.some((l) => l.includes('demo') && l.includes('too far in future')));
  });

  it('refuses a tick for a step key that is not a known checklist step', async () => {
    const out = await call(tick({ stepKey: 'notify-the-county' }));
    assert.equal(out.status, 400);
    assert.deepEqual(await writeBacks(), []);
  });

  it('signals a delivered alert too', async () => {
    await seedAlert('a1', 'Delivered');
    const out = await call(
      tick({ alertRef: refOf(REF_KEY, 'alert', 'a1'), done: false }),
      fit(),
      'POST',
      deps(REF_KEY),
    );
    assert.equal(out.status, 200);
    const docs = await signals();
    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.id, 'a1');
    assert.deepEqual(Object.keys(docs[0] ?? {}).sort(), ['at', 'id']);
  });

  it('keeps the signal at the newest receive time when ticks signal out of order', async () => {
    await seedAlert('a1', 'Approved');
    const { deps: d } = deps(REF_KEY);
    const wb = {
      op: 'checklist.progress' as const,
      alertRef: refOf(REF_KEY, 'alert', 'a1'),
      stepKey: 'verify-confirm',
      done: true,
      doneCount: 1,
      total: 11,
      at: NOW.toISOString(),
    };
    const earlier = '2026-12-18T12:00:00.000Z';
    const later = '2026-12-18T12:05:00.000Z';
    await Promise.all([signalApprovers(d, wb, earlier), signalApprovers(d, wb, later)]);
    await signalApprovers(d, wb, earlier);
    const docs = await signals();
    assert.equal(docs.length, 1);
    assert.equal(docs[0]?.at, later);
  });

  it('answers 503 when the signing keys cannot be fetched, fetching at most once a minute', async () => {
    let loads = 0;
    const failing = new KeySet(async () => {
      loads += 1;
      throw new Error('jwks down');
    });
    const { deps: d, logs } = deps();
    const req = {
      method: 'POST',
      authorization: `Bearer ${fit()}`,
      rawBody: Buffer.from(JSON.stringify(tick())),
    };
    assert.equal((await handleRemote(req, failing, d)).status, 503);
    assert.equal((await handleRemote(req, failing, d)).status, 503);
    assert.equal(loads, 1);
    assert.ok(logs.includes('atlassian key fetch failed'));
    await assert.rejects(failing.key('k1', NOW.getTime() + 61_000));
    assert.equal(loads, 2);
  });

  it('never signals for a QA outcome', async () => {
    await seedAlert('a1', 'Approved');
    const out = await call(
      { op: 'qa.outcome', caseRef: CASE, outcome: 'PrereadMissed', at: '2026-12-18T11:05:00.000Z' },
      fit(),
      'POST',
      deps(REF_KEY),
    );
    assert.equal(out.status, 200);
    assert.deepEqual(await signals(), []);
  });
});

describe('parseWriteBack', () => {
  it('accepts exactly the contract shapes', () => {
    assert.ok(parseWriteBack(tick()));
    const bad: unknown[] = [
      null,
      [],
      { op: 'case.close', caseRef: CASE },
      tick({ alertRef: 'alert_XYZ' }),
      tick({ stepKey: 'Notify County' }),
      tick({ stepKey: 'notify-the-county' }),
      tick({ doneCount: 9 }),
      tick({ total: 0, doneCount: 0 }),
      tick({ doneCount: 1.5 }),
      tick({ at: 'yesterday' }),
      tick({ done: 'yes' }),
      { op: 'qa.outcome', caseRef: CASE, outcome: 'Reopen', at: '2026-12-18T11:00:00.000Z' },
      { op: 'qa.outcome', caseRef: ALERT, outcome: 'PrereadMissed', at: '2026-12-18T11:00:00.000Z' },
      { op: 'service.reply', requestRef: 'req_0123456789abcdef', at: '2026-12-18T11:00:00.000Z', text: 'hi' },
    ];
    for (const b of bad) assert.equal(parseWriteBack(b), null, JSON.stringify(b));
  });
});
