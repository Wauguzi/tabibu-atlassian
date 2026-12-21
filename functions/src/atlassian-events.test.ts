// cspell:ignore Achieng Odhiambo Wanjiru Kamau Mbagathi Angalia homa kutokwa damu
import assert from 'node:assert/strict';

import {
  alertApproved,
  alertCountChanged,
  alertDelivered,
  alertRetracted,
  caseStageChanged,
  checked,
  EventRefused,
  pathsOf,
  PAYLOAD_PATHS,
  prereadCompared,
  refOf,
  type Envelope,
} from './atlassian-events';

const KEY = 'test-ref-key';
const HISTOLOGY = '9f7bb98a-1df9-4730-88b6-2226ffced0a0';

// Every identifier and every clinical field a case or an alert carries, each set to a value that
// would be easy to spot in the JSON.
const SECRETS = {
  caseUid: 'CASE-UID-SECRET',
  orderNumber: 'ODR-SECRET-001',
  labAccessionNo: 'ACC-SECRET-77',
  patientId: 'PATIENT-ID-SECRET',
  patientUid: 'PATIENT-UID-SECRET',
  patientName: 'Amina Otieno',
  patientSex: 'Female-SECRET',
  patientAgeYears: 4242,
  doctorUid: 'DOCTOR-UID-SECRET',
  doctorName: 'Achieng Odhiambo',
  pathologistUid: 'PATH-UID-SECRET',
  clinicalNotes: 'Painless lump in the left breast for three months',
  sampleNotes: 'Core biopsy, two cores, formalin',
  appointmentUid: 'APPT-SECRET',
  facility: 'Mbagathi District Hospital',
  approverName: 'Approver Person',
  alertUid: 'ALERT-UID-SECRET',
  phone: '+254700000000',
  email: 'patient@example.com',
  dateOfBirth: '1990-01-01',
  nationalId: '12345678',
};

const caseDoc = {
  uid: SECRETS.caseUid,
  orderNumber: SECRETS.orderNumber,
  labAccessionNo: SECRETS.labAccessionNo,
  patientId: SECRETS.patientId,
  patientUid: SECRETS.patientUid,
  patientName: SECRETS.patientName,
  patientSex: SECRETS.patientSex,
  patientAgeYears: SECRETS.patientAgeYears,
  patientPhone: SECRETS.phone,
  patientEmail: SECRETS.email,
  patientDateOfBirth: SECRETS.dateOfBirth,
  patientNationalId: SECRETS.nationalId,
  doctorUid: SECRETS.doctorUid,
  doctorName: SECRETS.doctorName,
  doctorFacilityName: SECRETS.facility,
  appointmentUid: SECRETS.appointmentUid,
  clinicalNotes: SECRETS.clinicalNotes,
  sampleNotes: SECRETS.sampleNotes,
  pathologistUid: SECRETS.pathologistUid,
  pathologistName: 'Dr. Wanjiru Kamau',
  priority: 'Urgent',
  tests: [{ labTestId: HISTOLOGY, name: 'Name written on the order', priceKes: 9000 }],
  currentStage: 'PathologistAccepted',
  stageEnteredAt: '2026-12-10T09:00:00.000Z',
  stageSeq: 3,
};
const caseLog = [
  { seq: 2, toStage: 'PathologistRequested', createdAt: '2026-12-09T08:00:00.000Z', createdByUid: SECRETS.doctorUid, actionReason: SECRETS.clinicalNotes },
  { seq: 1, toStage: 'OrderCreated', createdAt: '2026-12-09T07:59:00.000Z', createdByUid: SECRETS.doctorUid },
  { seq: 3, toStage: 'PathologistAccepted', createdAt: '2026-12-10T09:00:00.000Z', createdByUid: SECRETS.pathologistUid },
];
const publicAlert = {
  uid: SECRETS.alertUid,
  diseaseId: 'ebola_virus_disease',
  diseaseNameEn: 'Ebola virus disease',
  countyId: 47,
  countyName: 'Nairobi',
  epiWeek: '2026-W50',
  issuedAt: '2026-12-11T10:00:00.000Z',
  approverName: SECRETS.approverName,
  approverUid: SECRETS.doctorUid,
  patientText: { en: { headline: 'Patient notice', body: SECRETS.patientName } },
  synthetic: true,
};
const brief = {
  alertUid: SECRETS.alertUid,
  clinicianText: {
    en: { headline: 'Ebola virus disease in Nairobi', body: 'Watch for fever with bleeding.' },
    sw: { headline: 'Ebola Nairobi', body: 'Angalia homa na kutokwa na damu.' },
  },
  confirmedCount: 2,
  rule: 'Immediate',
  sources: [
    { sourceId: 'who-ebola', title: 'Ebola disease', url: 'https://www.who.int/news-room/fact-sheets/detail/ebola-disease', publisher: 'WHO' },
    { sourceId: 'bad', title: 'Not https', url: 'http://example.com' },
  ],
  linkedCaseUids: [SECRETS.caseUid],
};

function allEvents(): Envelope[] {
  const stage = caseStageChanged({ key: KEY, caseUid: SECRETS.caseUid, doc: caseDoc, log: caseLog, synthetic: true });
  assert.ok(stage);
  const base = { key: KEY, alertUid: SECRETS.alertUid, countyId: 47, synthetic: true, at: '2026-12-12T10:00:00.000Z' };
  return [
    stage,
    prereadCompared({ key: KEY, caseUid: SECRETS.caseUid, facilityName: SECRETS.facility, band: 'Low', agrees: false, signedAt: '2026-12-12T08:00:00.000Z', synthetic: true }),
    alertApproved({ key: KEY, alertUid: SECRETS.alertUid, publicAlert, brief, audience: 'CliniciansThenPatients' }),
    alertCountChanged({ ...base, count: 3 }),
    alertDelivered({ ...base, phase: 'Patients' }),
    alertRetracted(base),
  ];
}

describe('atlassian-events', () => {
  it('lets no identifier or clinical field into any event', () => {
    for (const event of allEvents()) {
      const json = JSON.stringify(event);
      for (const [name, value] of Object.entries(SECRETS)) {
        assert.ok(!json.includes(String(value)), `${event.type} carries ${name}`);
      }
      assert.ok(!json.includes('Name written on the order'), `${event.type} carries the order's test name`);
    }
  });

  it('refuses a field outside the allowlist, at the top and in the payload', () => {
    const [stage] = allEvents();
    assert.throws(() => checked({ ...stage, patientName: 'x' } as unknown as Envelope), EventRefused);
    assert.throws(() => checked({ ...stage, patientName: 'x' } as unknown as Envelope), /allowlist: patientName/);
    assert.throws(
      () => checked({ ...stage, payload: { ...stage.payload, notes: 'x' } }),
      /allowlist: notes/,
    );
    assert.throws(
      () => checked({ ...stage, payload: { ...stage.payload, test: { id: 'a', name: 'b', type: 'c', notes: 'x' } } }),
      /allowlist: test\.notes/,
    );
    assert.throws(
      () => checked({ ...stage, payload: { ...stage.payload, history: [{ stage: 'a', at: 'b', by: 'x' }] } }),
      /allowlist: history\[\]\.by/,
    );
  });

  // The bridge report section 3 table, written out in full paths. Adding a
  // field to both the allowlist and a builder fails here.
  const SECTION_3: Record<string, readonly string[]> = {
    'case.stageChanged': [
      'caseRef',
      'test',
      'test.id',
      'test.name',
      'test.type',
      'priority',
      'stage',
      'stageAt',
      'history',
      'history[]',
      'history[].stage',
      'history[].at',
      'turnaroundHours',
      'dueAt',
      'pathologist',
      'pathologist.displayName',
      'pathologist.role',
    ],
    'case.prereadCompared': ['caseRef', 'band', 'agrees', 'signedAt'],
    'alert.approved': [
      'alertRef',
      'disease',
      'disease.id',
      'disease.name',
      'county',
      'county.id',
      'county.name',
      'epiWeek',
      'count',
      'audience',
      'approvedText',
      'approvedText.en',
      'approvedText.sw',
      'guidance',
      'guidance[]',
      'guidance[].title',
      'guidance[].url',
    ],
    'alert.countChanged': ['alertRef', 'count', 'at'],
    'alert.delivered': ['alertRef', 'phase', 'at'],
    'alert.retracted': ['alertRef', 'at'],
  };

  it('pins the allowlist and every built payload to the same paths', () => {
    for (const [type, expected] of Object.entries(SECTION_3)) {
      assert.deepEqual(
        [...(PAYLOAD_PATHS[type as keyof typeof PAYLOAD_PATHS] ?? [])].sort(),
        [...expected].sort(),
        `allowlist for ${type}`,
      );
    }
    for (const event of allEvents()) {
      assert.deepEqual(
        [...new Set(pathsOf(event.payload))].sort(),
        [...(SECTION_3[event.type] ?? [])].sort(),
        `built payload for ${event.type}`,
      );
    }
  });

  it('mirrors the stage with a keyed case ref, the catalogue test and a due date', () => {
    const [stage] = allEvents();
    assert.equal(stage.type, 'case.stageChanged');
    assert.equal(stage.payload.caseRef, refOf(KEY, 'case', SECRETS.caseUid));
    assert.match(String(stage.payload.caseRef), /^case_[0-9a-f]{16}$/);
    assert.deepEqual(stage.payload.test, {
      id: HISTOLOGY,
      name: 'Histopathology examination',
      type: 'Histopathology and Cytology',
    });
    assert.equal(stage.payload.priority, 'Urgent');
    assert.equal(stage.payload.turnaroundHours, 120);
    assert.equal(stage.payload.dueAt, '2026-12-14T08:00:00.000Z');
    assert.deepEqual(stage.payload.history, [
      { stage: 'PathologistRequested', at: '2026-12-09T08:00:00.000Z' },
      { stage: 'PathologistAccepted', at: '2026-12-10T09:00:00.000Z' },
    ]);
    assert.deepEqual(stage.payload.pathologist, { displayName: 'Dr. Wanjiru Kamau', role: 'Pathologist' });
  });

  it('carries Urgent cases as Urgent, and Priority and Routine as Routine', () => {
    for (const [priority, expected] of [
      ['Urgent', 'Urgent'],
      ['Priority', 'Routine'],
      ['Routine', 'Routine'],
    ] as const) {
      const stage = caseStageChanged({
        key: KEY,
        caseUid: 'c',
        doc: { ...caseDoc, priority },
        log: caseLog,
        synthetic: true,
      });
      assert.ok(stage);
      assert.equal(stage.payload.priority, expected, `${priority} -> ${expected}`);
    }
  });

  it('keeps its due date when the history runs past the twenty kept', () => {
    const log = [
      { seq: 1, toStage: 'PathologistAccepted', createdAt: '2026-12-09T07:00:00.000Z' },
      { seq: 2, toStage: 'PathologistRequested', createdAt: '2026-12-09T08:00:00.000Z' },
    ];
    for (let seq = 3; seq <= 25; seq += 1) {
      log.push({
        seq,
        toStage: seq % 2 === 1 ? 'PathologistAccepted' : 'PathologistRequested',
        createdAt: new Date(Date.parse('2026-12-09T08:00:00.000Z') + seq * 3_600_000).toISOString(),
      });
    }
    const stage = caseStageChanged({ key: KEY, caseUid: SECRETS.caseUid, doc: caseDoc, log, synthetic: true });
    assert.ok(stage);
    assert.equal((stage.payload.history as unknown[]).length, 20);
    assert.equal(stage.payload.dueAt, '2026-12-14T08:00:00.000Z');
  });

  it('sends nothing for an order no pathologist was asked about', () => {
    const order = { ...caseDoc, currentStage: 'OrderCreated' };
    assert.equal(caseStageChanged({ key: KEY, caseUid: 'c', doc: order, log: [], synthetic: false }), null);
  });

  it('separates refs by kind and by key', () => {
    assert.notEqual(refOf(KEY, 'case', 'x'), refOf(KEY, 'alert', 'x').replace('alert_', 'case_'));
    assert.notEqual(refOf(KEY, 'case', 'x'), refOf('other-key', 'case', 'x'));
    assert.throws(() => refOf('', 'case', 'x'), /ATLASSIAN_REF_KEY/);
  });

  it('gives a stable event id, and a new one for each new stage', () => {
    const a = caseStageChanged({ key: KEY, caseUid: 'c', doc: caseDoc, log: caseLog, synthetic: true });
    const b = caseStageChanged({ key: KEY, caseUid: 'c', doc: caseDoc, log: caseLog, synthetic: true });
    const c = caseStageChanged({ key: KEY, caseUid: 'c', doc: { ...caseDoc, stageSeq: 4, currentStage: 'SampleReceived' }, log: caseLog, synthetic: true });
    assert.equal(a?.eventId, b?.eventId);
    assert.notEqual(a?.eventId, c?.eventId);
  });

  it('carries the approved clinician brief and only https sources', () => {
    const approved = allEvents()[2];
    assert.deepEqual(approved.payload.approvedText, {
      en: 'Ebola virus disease in Nairobi\n\nWatch for fever with bleeding.',
      sw: 'Ebola Nairobi\n\nAngalia homa na kutokwa na damu.',
    });
    assert.deepEqual(approved.payload.guidance, [
      { title: 'Ebola disease', url: 'https://www.who.int/news-room/fact-sheets/detail/ebola-disease' },
    ]);
    assert.equal(approved.payload.count, 2);
    assert.equal(approved.synthetic, true);
  });
});
