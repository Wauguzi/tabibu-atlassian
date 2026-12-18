'use strict';

const { assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc } = require('firebase/firestore');
const { DOCTOR, setupEnv, cleanupEnv, clearAll, seed, db } = require('./fixtures');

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
});
