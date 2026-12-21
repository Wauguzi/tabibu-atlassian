'use strict';

const { assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc } = require('firebase/firestore');
const { APPROVER, DOCTOR, PATIENT, getEnv, setupEnv, cleanupEnv, clearAll, seed, db } = require('./fixtures');

before(async () => setupEnv());
after(async () => cleanupEnv());
beforeEach(async () => clearAll());

// A pairing record holds the secret that signs events for an Atlassian site: no client, admins
// included, may read or write it, and the same holds for what Atlassian sends back.
describe('the Atlassian bridge', () => {
  it('RT-204 atlassianInstallations is closed to every client', async () => {
    await seed('atlassianInstallations/i1', { webTriggerUrl: 'https://example.com', secret: 'x' });
    await assertFails(getDoc(doc(db('drOdhiambo', DOCTOR), 'atlassianInstallations/i1')));
    await assertFails(getDoc(doc(db('admin', { admin: true }), 'atlassianInstallations/i1')));
    await assertFails(setDoc(doc(db('admin', { admin: true }), 'atlassianInstallations/i2'), { secret: 'y' }));
  });

  it('RT-205 atlassianWriteBacks is closed to every client', async () => {
    await seed('atlassianWriteBacks/w1', { op: 'qa.outcome' });
    await assertFails(getDoc(doc(db('drOdhiambo', DOCTOR), 'atlassianWriteBacks/w1')));
    await assertFails(getDoc(doc(db('admin', { admin: true }), 'atlassianWriteBacks/w1')));
    await assertFails(setDoc(doc(db('admin', { admin: true }), 'atlassianWriteBacks/w2'), { op: 'x' }));
  });

  it('RT-206 an alert checklist signal is approver-read only, and nobody writes', async () => {
    await seed('alertApprovers/approver', { uid: 'approver', fcmTokens: [], language: 'en' });
    await seed('alertChecklistSignals/a1', { at: '2026-12-19T00:45:31.518Z' });
    await assertSucceeds(getDoc(doc(db('approver', APPROVER), 'alertChecklistSignals/a1')));
    await assertFails(getDoc(doc(db('drOdhiambo', DOCTOR), 'alertChecklistSignals/a1')));
    await assertFails(getDoc(doc(db('patient1', PATIENT), 'alertChecklistSignals/a1')));
    await assertFails(getDoc(doc(getEnv().unauthenticatedContext().firestore(), 'alertChecklistSignals/a1')));
    await assertFails(setDoc(doc(db('approver', APPROVER), 'alertChecklistSignals/a1'), { at: '2026-12-19T01:00:00.000Z' }));
    await assertFails(setDoc(doc(db('admin', { admin: true }), 'alertChecklistSignals/a2'), { at: '2026-12-19T01:00:00.000Z' }));
  });
});
