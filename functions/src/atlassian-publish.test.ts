import assert from 'node:assert/strict';

import { EventRefused } from './atlassian-events';
import { emulatorDeps, resetEmulators } from './emulator.test-support';
import {
  INSTALLATIONS,
  onCaseWrittenForAtlassian,
  onPublicAlertWrittenForAtlassian,
  RetryableDelivery,
  runPublish,
  signature,
  type PublishDeps,
} from './atlassian-publish';

const HISTOLOGY = '9f7bb98a-1df9-4730-88b6-2226ffced0a0';
const SECRET = 's'.repeat(43);
const NOW = new Date('2026-12-18T12:00:00.000Z');

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function publishDeps(status = 200, over: Partial<PublishDeps> = {}) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const deps: PublishDeps = {
    db: emulatorDeps().db,
    refKey: 'test-ref-key',
    synthetic: true,
    fetch: async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      return { status };
    },
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
  return { deps, sent, logs };
}

const caseAfter = (stage: string, seq: number) => ({
  uid: 'case1',
  patientName: 'Amina Otieno',
  clinicalNotes: 'lump',
  doctorFacilityName: 'Mbagathi District Hospital',
  pathologistName: 'Dr. Wanjiru Kamau',
  priority: 'Routine',
  tests: [{ labTestId: HISTOLOGY }],
  currentStage: stage,
  stageEnteredAt: '2026-12-18T11:00:00.000Z',
  stageSeq: seq,
  prereadRunUid: 'run1',
});

async function seedCase(stages: string[]) {
  const { db } = emulatorDeps();
  const ref = db.collection('cases').doc('case1');
  await ref.set(caseAfter(stages.at(-1) ?? 'PathologistRequested', stages.length));
  for (const [i, toStage] of stages.entries()) {
    await ref.collection('log').doc(String(i + 1).padStart(4, '0')).set({
      seq: i + 1,
      toStage,
      createdAt: new Date(Date.parse('2026-12-17T08:00:00.000Z') + i * 3_600_000).toISOString(),
    });
  }
}

async function pair(id = 'site1') {
  await emulatorDeps().db.collection(INSTALLATIONS).doc(id).set({
    active: true,
    webTriggerUrl: `https://${id}.example/x`,
    secret: SECRET,
  });
}

describe('atlassian-publish', () => {
  beforeEach(async () => {
    await resetEmulators();
  });

  it('sends nothing while no site is paired', async () => {
    await seedCase(['OrderCreated', 'PathologistRequested']);
    const { deps, sent } = publishDeps();
    await onCaseWrittenForAtlassian(deps, 'case1', undefined, caseAfter('PathologistRequested', 2));
    assert.equal(sent.length, 0);
  });

  it('sends nothing without the reference key, even when paired', async () => {
    await pair();
    await seedCase(['OrderCreated', 'PathologistRequested']);
    const { deps, sent } = publishDeps(200, { refKey: '' });
    await onCaseWrittenForAtlassian(deps, 'case1', undefined, caseAfter('PathologistRequested', 2));
    assert.equal(sent.length, 0);
  });

  it('signs each stage change for every paired site, with no patient field', async () => {
    await pair('site1');
    await pair('site2');
    await seedCase(['OrderCreated', 'PathologistRequested', 'PathologistAccepted']);
    const { deps, sent } = publishDeps();
    await onCaseWrittenForAtlassian(deps, 'case1', caseAfter('PathologistRequested', 2), caseAfter('PathologistAccepted', 3));
    assert.deepEqual(sent.map((s) => s.url), ['https://site1.example/x', 'https://site2.example/x']);
    for (const s of sent) {
      const ts = s.headers['x-tabibu-timestamp'];
      assert.equal(ts, String(NOW.getTime()));
      assert.equal(s.headers['x-tabibu-signature'], signature(SECRET, ts, s.body));
      assert.ok(!s.body.includes('Amina') && !s.body.includes('lump') && !s.body.includes('case1'));
      assert.equal(JSON.parse(s.body).type, 'case.stageChanged');
    }
  });

  it('ignores a write that did not change the stage', async () => {
    await pair();
    const { deps, sent } = publishDeps();
    await onCaseWrittenForAtlassian(deps, 'case1', caseAfter('PathologistAccepted', 3), caseAfter('PathologistAccepted', 3));
    assert.equal(sent.length, 0);
  });

  it('retries a 503 or a dropped connection, and logs a 4xx without retrying', async () => {
    await pair();
    await seedCase(['OrderCreated', 'PathologistRequested']);
    const after = caseAfter('PathologistRequested', 2);
    await assert.rejects(onCaseWrittenForAtlassian(publishDeps(503).deps, 'case1', undefined, after), RetryableDelivery);
    const dropped = publishDeps(200, { fetch: async () => Promise.reject(new Error('reset')) });
    await assert.rejects(onCaseWrittenForAtlassian(dropped.deps, 'case1', undefined, after), RetryableDelivery);
    const refused = publishDeps(401);
    await onCaseWrittenForAtlassian(refused.deps, 'case1', undefined, after);
    assert.deepEqual(refused.logs, ['atlassian site1 refused case.stageChanged: 401']);
  });

  it('logs a 500 as refused without retrying: Forge answers 503 only when a retry can help', async () => {
    await pair();
    await seedCase(['OrderCreated', 'PathologistRequested']);
    const refused = publishDeps(500);
    await onCaseWrittenForAtlassian(refused.deps, 'case1', undefined, caseAfter('PathologistRequested', 2));
    assert.deepEqual(refused.logs, ['atlassian site1 refused case.stageChanged: 500']);
  });

  it('drops an event older than six hours and sends nothing', async () => {
    await pair();
    await seedCase(['OrderCreated', 'PathologistRequested']);
    const after = caseAfter('PathologistRequested', 2);
    const { deps, sent, logs } = publishDeps();
    const old = new Date(NOW.getTime() - 7 * 3_600_000).toISOString();
    await runPublish(deps, old, 'case', () => onCaseWrittenForAtlassian(deps, 'case1', undefined, after));
    assert.equal(sent.length, 0);
    assert.deepEqual(logs, ['atlassian case dropped: age 420m']);
  });

  it('swallows an EventRefused so the trigger does not retry it, logging its name only', async () => {
    const { deps, logs } = publishDeps();
    await runPublish(deps, NOW.toISOString(), 'case', async () => {
      throw new EventRefused('field outside the allowlist: clinicalNotes');
    });
    assert.deepEqual(logs, ['atlassian case failed: EventRefused']);
  });

  it('rethrows a plain failure so the trigger retries it', async () => {
    const { deps, logs } = publishDeps();
    await assert.rejects(
      runPublish(deps, NOW.toISOString(), 'case', async () => {
        throw new Error('firestore unavailable');
      }),
      /firestore unavailable/,
    );
    assert.deepEqual(logs, []);
  });

  it('resolves an event older than six hours without running', async () => {
    const { deps } = publishDeps();
    let ran = false;
    const old = new Date(NOW.getTime() - 7 * 3_600_000).toISOString();
    await runPublish(deps, old, 'case', async () => {
      ran = true;
    });
    assert.equal(ran, false);
  });

  it('still throws a retryable delivery through the guard', async () => {
    const { deps } = publishDeps();
    await assert.rejects(
      runPublish(deps, NOW.toISOString(), 'case', async () => {
        throw new RetryableDelivery('site down');
      }),
      RetryableDelivery,
    );
  });

  it('compares the pre-read on the first signing only', async () => {
    await pair();
    const stages = ['OrderCreated', 'PathologistRequested', 'PathologistAccepted', 'ReportSigned'];
    await seedCase(stages);
    const { db } = emulatorDeps();
    await db.doc('cases/case1/prereadScores/run1').set({ confidenceBand: 'Low', impressionVerdict: 'Disagree', comment: 'secret note' });
    const first = publishDeps();
    await onCaseWrittenForAtlassian(first.deps, 'case1', caseAfter('ReportInProgress', 3), caseAfter('ReportSigned', 4));
    const compared = first.sent.map((s) => JSON.parse(s.body)).find((e) => e.type === 'case.prereadCompared');
    assert.deepEqual(compared.payload.band, 'Low');
    assert.equal(compared.payload.agrees, false);
    assert.ok(first.sent.every((s) => !s.body.includes('secret note')));

    await db.doc('cases/case1/log/0005').set({ seq: 5, toStage: 'DiscussionRequested', createdAt: '2026-12-18T09:00:00.000Z' });
    await db.doc('cases/case1/log/0006').set({ seq: 6, toStage: 'ReportSigned', createdAt: '2026-12-18T10:00:00.000Z' });
    const again = publishDeps();
    await onCaseWrittenForAtlassian(again.deps, 'case1', caseAfter('DiscussionRequested', 5), caseAfter('ReportSigned', 6));
    assert.ok(again.sent.every((s) => JSON.parse(s.body).type !== 'case.prereadCompared'));
  });

  it('sends the approval and the clinicians phase when an alert is issued, then the patients phase', async () => {
    await pair();
    const { db } = emulatorDeps();
    const publicAlert = {
      diseaseId: 'ebola_virus_disease',
      diseaseNameEn: 'Ebola virus disease',
      countyId: 47,
      countyName: 'Nairobi',
      epiWeek: '2026-W51',
      issuedAt: '2026-12-18T10:00:00.000Z',
      patientsReleased: false,
      synthetic: true,
    };
    await db.doc('publicAlerts/a1/doctor/brief').set({
      clinicianText: { en: { headline: 'H', body: 'B' }, sw: { headline: 'K', body: 'M' } },
      confirmedCount: 1,
      sources: [{ title: 'WHO', url: 'https://www.who.int/' }],
    });
    await db.doc('alerts/a1').set({ audience: 'CliniciansThenPatients', approverUid: 'secret-approver' });
    const issued = publishDeps();
    await onPublicAlertWrittenForAtlassian(issued.deps, 'a1', undefined, publicAlert);
    assert.deepEqual(issued.sent.map((s) => JSON.parse(s.body).type), ['alert.approved', 'alert.delivered']);
    assert.ok(issued.sent.every((s) => !s.body.includes('secret-approver') && !s.body.includes('"a1"')));

    const released = publishDeps();
    await onPublicAlertWrittenForAtlassian(released.deps, 'a1', publicAlert, { ...publicAlert, patientsReleased: true, patientsReleasedAt: '2026-12-18T10:05:00.000Z' });
    // Approval first, every time: the released event alone must carry the
    // approved and Clinicians events ahead of Patients, in that order.
    assert.deepEqual(
      released.sent.map((s) => {
        const event = JSON.parse(s.body) as { type: string; payload: { phase?: string } };
        return event.payload.phase === undefined ? event.type : `${event.type}(${event.payload.phase})`;
      }),
      ['alert.approved', 'alert.delivered(Clinicians)', 'alert.delivered(Patients)'],
    );
  });

  it('bounds the stage history to the event seq, and still sends the first signing once', async () => {
    await pair();
    await seedCase([
      'OrderCreated',
      'PathologistRequested',
      'PathologistAccepted',
      'ReportSigned',
      'DiscussionRequested',
      'ReportSigned',
    ]);
    const { db } = emulatorDeps();
    await db.doc('cases/case1/prereadScores/run1').set({ confidenceBand: 'Low', impressionVerdict: 'Disagree' });
    const { deps, sent } = publishDeps();
    await onCaseWrittenForAtlassian(deps, 'case1', caseAfter('PathologistAccepted', 3), caseAfter('ReportSigned', 4));
    const events = sent.map((s) => JSON.parse(s.body) as { type: string; payload: { history?: { stage: string }[] } });
    const stage = events.find((e) => e.type === 'case.stageChanged');
    assert.deepEqual(
      stage?.payload.history?.map((h) => h.stage),
      ['PathologistRequested', 'PathologistAccepted', 'ReportSigned'],
    );
    assert.ok(events.some((e) => e.type === 'case.prereadCompared'));
  });
});
