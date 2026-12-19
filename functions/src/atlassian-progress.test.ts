import assert from 'node:assert/strict';

import { emulatorDeps, resetEmulators } from './emulator.test-support';
import { refOf } from './atlassian-events';
import { atlassianChecklistProgressHandler, CHECKLIST_STEP_KEYS, type ProgressDeps } from './atlassian-progress';
import { INSTALLATIONS } from './atlassian-publish';
import { WRITE_BACKS } from './atlassian-remote';
import type { Caller } from './common';

const KEY = 'k'.repeat(32);
const ALERT_UID = 'cholera_47_2026-W51';
const REF = refOf(KEY, 'alert', ALERT_UID);

const approver: Caller = { uid: 'approver-1', email: 'a@example.org', emailVerified: true, role: 'doctor', isAdmin: true };

function deps(refKey = KEY): ProgressDeps {
  return { db: emulatorDeps().db, refKey };
}

async function seed(): Promise<void> {
  const { db } = emulatorDeps();
  await db.collection('alertApprovers').doc(approver.uid).set({ uid: approver.uid });
  await db.collection('alerts').doc(ALERT_UID).set({ status: 'Approved' });
  await db.collection(INSTALLATIONS).doc('demo').set({ active: true, cloudId: 'c1' });
}

async function writeBack(site: string, over: Record<string, unknown> = {}): Promise<void> {
  await emulatorDeps().db.collection(WRITE_BACKS).doc(`${REF}__${site}`).set({
    op: 'checklist.progress',
    site,
    ref: REF,
    receivedAt: '2026-12-19T00:45:34.887Z',
    doneCount: 1,
    total: 11,
    at: '2026-12-19T00:45:31.518Z',
    steps: { 'verify-confirm': { done: true, at: '2026-12-19T00:45:31.518Z' } },
    ...over,
  });
}

const ask = (caller: Caller | null = approver, data: unknown = { alertUid: ALERT_UID }, d = deps()) =>
  atlassianChecklistProgressHandler(d, caller, data);

describe('atlassianChecklistProgress', () => {
  beforeEach(async () => {
    await resetEmulators();
    await seed();
  });

  it('returns the counts and ticks for the alert, and nothing else', async () => {
    await writeBack('demo');
    const out = await ask();
    assert.deepEqual(out, {
      found: true,
      total: 11,
      doneCount: 1,
      at: '2026-12-19T00:45:31.518Z',
      steps: { 'verify-confirm': { done: true, at: '2026-12-19T00:45:31.518Z' } },
    });
  });

  it('says not found when Jira has written nothing back yet', async () => {
    assert.deepEqual(await ask(), { found: false });
  });

  it('refuses a caller who is not an alert approver', async () => {
    await writeBack('demo');
    await assert.rejects(ask(null), /unauthenticated/);
    await assert.rejects(ask({ ...approver, isAdmin: false }), /notApprover/);
    await assert.rejects(ask({ ...approver, uid: 'someone-else' }), /notApprover/);
  });

  it('refuses a bad or unknown alert id', async () => {
    await assert.rejects(ask(approver, { alertUid: '../alerts/x' }), /invalidAlert/);
    await assert.rejects(ask(approver, {}), /invalidAlert/);
    await assert.rejects(ask(approver, { alertUid: 'no_such_alert' }), /invalidAlert/);
  });

  it('drops unknown step keys, extra fields and malformed ticks', async () => {
    await writeBack('demo', {
      site: 'demo',
      steps: {
        'verify-confirm': { done: true, at: '2026-12-19T00:45:31.518Z', note: 'x' },
        'notify-next-level': { done: 'yes', at: '2026-12-19T00:45:31.518Z' },
        'line-list': { done: false, at: 'not-a-time' },
        'book-the-venue': { done: true, at: '2026-12-19T00:45:31.518Z' },
      },
    });
    const out = await ask();
    assert.ok(out.found);
    assert.deepEqual(Object.keys(out), ['found', 'total', 'doneCount', 'at', 'steps']);
    assert.deepEqual(out.steps, { 'verify-confirm': { done: true, at: '2026-12-19T00:45:31.518Z' } });
  });

  it('caps the counts at the eleven steps', async () => {
    await writeBack('demo', { total: 100, doneCount: 250 });
    const out = await ask();
    assert.ok(out.found);
    assert.equal(out.total, CHECKLIST_STEP_KEYS.length);
    assert.equal(out.doneCount, CHECKLIST_STEP_KEYS.length);
  });

  it('reads only active sites, and the newest of them', async () => {
    const { db } = emulatorDeps();
    await db.collection(INSTALLATIONS).doc('old').set({ active: false, cloudId: 'c2' });
    await db.collection(INSTALLATIONS).doc('second').set({ active: true, cloudId: 'c3' });
    await writeBack('old', { doneCount: 9, at: '2026-12-20T00:00:00.000Z' });
    await writeBack('demo', { doneCount: 1, at: '2026-12-19T00:00:00.000Z' });
    await writeBack('second', { doneCount: 3, at: '2026-12-19T06:00:00.000Z' });
    const out = await ask();
    assert.ok(out.found);
    assert.equal(out.doneCount, 3);
  });

  it('reads nothing for another alert', async () => {
    await emulatorDeps().db.collection('alerts').doc('measles_47_2026-W51').set({ status: 'Approved' });
    await writeBack('demo');
    assert.deepEqual(await ask(approver, { alertUid: 'measles_47_2026-W51' }), { found: false });
  });

  it('says not found, with no read, when the ref key is not set', async () => {
    await writeBack('demo');
    assert.deepEqual(await ask(approver, { alertUid: ALERT_UID }, deps('')), { found: false });
  });
});
