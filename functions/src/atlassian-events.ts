/**
 * The only code that decides what leaves Firebase for Atlassian (AGENTS.md, the data boundary).
 * Every event is built field by field from an allowlist, then checked against it once more, so a
 * new field on a case or an alert can never ride along.
 */
import { createHmac } from 'node:crypto';

import type { DocumentData } from 'firebase-admin/firestore';

import { labTestById } from './lab-tests';

export const EVENT_VERSION = 1;

/** A deliberate refusal to build an event; retrying the same event will not help. */
export class EventRefused extends Error {
  name = 'EventRefused';
}

export type CaseStage =
  | 'PathologistRequested'
  | 'PathologistRejected'
  | 'PathologistAccepted'
  | 'SampleReceived'
  | 'SlidesUploaded'
  | 'PrereadQueued'
  | 'PrereadReady'
  | 'PrereadFailed'
  | 'ReportInProgress'
  | 'ReportSigned'
  | 'DiscussionRequested'
  | 'DiscussionBooked'
  | 'ResultReleased'
  | 'Completed'
  | 'Cancelled';

const CASE_STAGES: ReadonlySet<string> = new Set<CaseStage>([
  'PathologistRequested',
  'PathologistRejected',
  'PathologistAccepted',
  'SampleReceived',
  'SlidesUploaded',
  'PrereadQueued',
  'PrereadReady',
  'PrereadFailed',
  'ReportInProgress',
  'ReportSigned',
  'DiscussionRequested',
  'DiscussionBooked',
  'ResultReleased',
  'Completed',
  'Cancelled',
]);

// Brand and colleagues' suggested five days for histology; every other test is a demo target.
const TURNAROUND_HOURS = new Map<string, number>([
  ['9f7bb98a-1df9-4730-88b6-2226ffced0a0', 120],
  ['9f7bb98a-7d8c-4d92-93b0-9b451e0b0b64', 120],
  ['9f7bb988-3a72-42f5-8f8c-2991403db489', 120],
]);
export const DEFAULT_TURNAROUND_HOURS = 72;
const HISTORY_LIMIT = 20;

export type EventType =
  | 'case.stageChanged'
  | 'case.prereadCompared'
  | 'alert.approved'
  | 'alert.countChanged'
  | 'alert.delivered'
  | 'alert.retracted';

export interface Envelope {
  v: typeof EVENT_VERSION;
  eventId: string;
  type: EventType;
  occurredAt: string;
  facilityRef: string;
  synthetic: boolean;
  source: 'tabibu';
  payload: Record<string, unknown>;
}

/** A keyed, domain-separated reference: the same id gives a different ref per kind. */
export function refOf(key: string, kind: 'case' | 'alert' | 'fac', id: string): string {
  if (key === '') throw new EventRefused('ATLASSIAN_REF_KEY is not set');
  return `${kind}_${createHmac('sha256', key).update(`${kind}:${id}`).digest('hex').slice(0, 16)}`;
}

function eventIdOf(key: string, ...parts: string[]): string {
  return `evt_${createHmac('sha256', key).update(`event:${parts.join('|')}`).digest('hex').slice(0, 32)}`;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isoOrNull = (v: unknown): string | null => {
  const s = text(v);
  return s !== '' && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};

export interface CaseStageInput {
  key: string;
  caseUid: string;
  doc: DocumentData;
  /** The case's `log` rows, in any order. */
  log: DocumentData[];
  synthetic: boolean;
}

/** `case.stageChanged`, or null when the case is not lab work yet or its stage is unknown. */
export function caseStageChanged(input: CaseStageInput): Envelope | null {
  const { key, caseUid, doc } = input;
  const stage = text(doc.currentStage);
  if (!CASE_STAGES.has(stage)) return null;

  const rows = [...input.log].sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const fullHistory = rows
    .map((r) => ({ stage: text(r.toStage), at: isoOrNull(r.createdAt) }))
    .filter((h): h is { stage: string; at: string } => CASE_STAGES.has(h.stage) && h.at !== null)
    .filter((h, i, all) => i === 0 || all[i - 1].stage !== h.stage);
  const history = fullHistory.slice(-HISTORY_LIMIT);

  const ids = Array.isArray(doc.tests) ? doc.tests.map((t: DocumentData) => text(t?.labTestId)) : [];
  const testId = ids.find((id: string) => TURNAROUND_HOURS.has(id)) ?? ids[0] ?? '';
  const test = labTestById(testId);
  if (!test) return null;
  const turnaroundHours = TURNAROUND_HOURS.get(test.labTestId) ?? DEFAULT_TURNAROUND_HOURS;

  // Before slicing: a long history must not lose the due date.
  const requestedAt = fullHistory.find((h) => h.stage === 'PathologistRequested')?.at ?? null;
  const dueAt = requestedAt
    ? new Date(Date.parse(requestedAt) + turnaroundHours * 3_600_000).toISOString()
    : null;
  const stageAt = isoOrNull(doc.stageEnteredAt) ?? history.at(-1)?.at ?? null;
  if (stageAt === null) return null;
  const pathologistName = text(doc.pathologistName).trim();

  return checked({
    v: EVENT_VERSION,
    eventId: eventIdOf(key, 'case.stageChanged', caseUid, String(doc.stageSeq ?? ''), stage),
    type: 'case.stageChanged',
    occurredAt: stageAt,
    facilityRef: refOf(key, 'fac', text(doc.doctorFacilityName)),
    synthetic: input.synthetic,
    source: 'tabibu',
    payload: {
      caseRef: refOf(key, 'case', caseUid),
      test: { id: test.labTestId, name: test.name, type: test.testTypeName },
      priority: doc.priority === 'Urgent' ? 'Urgent' : 'Routine',
      stage,
      stageAt,
      history,
      turnaroundHours,
      dueAt,
      pathologist: pathologistName ? { displayName: pathologistName, role: 'Pathologist' } : null,
    },
  });
}

export interface PrereadComparedInput {
  key: string;
  caseUid: string;
  facilityName: string;
  band: 'Low' | 'Medium' | 'High';
  agrees: boolean;
  signedAt: string;
  synthetic: boolean;
}

export function prereadCompared(input: PrereadComparedInput): Envelope {
  const signedAt = isoOrNull(input.signedAt);
  if (signedAt === null) throw new EventRefused('signedAt is not a date');
  return checked({
    v: EVENT_VERSION,
    eventId: eventIdOf(input.key, 'case.prereadCompared', input.caseUid, signedAt),
    type: 'case.prereadCompared',
    occurredAt: signedAt,
    facilityRef: refOf(input.key, 'fac', input.facilityName),
    synthetic: input.synthetic,
    source: 'tabibu',
    payload: {
      caseRef: refOf(input.key, 'case', input.caseUid),
      band: input.band,
      agrees: input.agrees,
      signedAt,
    },
  });
}

export interface AlertApprovedInput {
  key: string;
  alertUid: string;
  /** `publicAlerts/{a}` */
  publicAlert: DocumentData;
  /** `publicAlerts/{a}/doctor/brief` */
  brief: DocumentData;
  audience: 'Clinicians' | 'CliniciansThenPatients';
}

const segment = (v: unknown): string => {
  const s = (v ?? {}) as DocumentData;
  return [text(s.headline).trim(), text(s.body).trim()].filter((p) => p !== '').join('\n\n');
};

/** The approved clinician brief, as delivered: it names no patient, facility or approver. */
export function alertApproved(input: AlertApprovedInput): Envelope {
  const { key, alertUid, publicAlert, brief } = input;
  const issuedAt = isoOrNull(publicAlert.issuedAt);
  if (issuedAt === null) throw new EventRefused('issuedAt is not a date');
  const countyId = Number(publicAlert.countyId);
  const sources = Array.isArray(brief.sources) ? brief.sources : [];
  return checked({
    v: EVENT_VERSION,
    eventId: eventIdOf(key, 'alert.approved', alertUid),
    type: 'alert.approved',
    occurredAt: issuedAt,
    facilityRef: refOf(key, 'fac', `county:${countyId}`),
    synthetic: publicAlert.synthetic === true,
    source: 'tabibu',
    payload: {
      alertRef: refOf(key, 'alert', alertUid),
      disease: { id: text(publicAlert.diseaseId), name: text(publicAlert.diseaseNameEn) },
      county: { id: countyId, name: text(publicAlert.countyName) },
      epiWeek: text(publicAlert.epiWeek),
      count: Number(brief.confirmedCount ?? 0),
      audience: input.audience,
      approvedText: {
        en: segment((brief.clinicianText as DocumentData | undefined)?.en),
        sw: segment((brief.clinicianText as DocumentData | undefined)?.sw),
      },
      guidance: sources
        .map((s: DocumentData) => ({ title: text(s.title), url: text(s.url) }))
        .filter((s: { title: string; url: string }) => s.title !== '' && s.url.startsWith('https://')),
    },
  });
}

interface AlertBase {
  key: string;
  alertUid: string;
  countyId: number;
  synthetic: boolean;
  at: string;
}

function alertEvent(
  type: 'alert.countChanged' | 'alert.delivered' | 'alert.retracted',
  input: AlertBase,
  extra: Record<string, unknown>,
  idPart: string,
): Envelope {
  const at = isoOrNull(input.at);
  if (at === null) throw new EventRefused('at is not a date');
  return checked({
    v: EVENT_VERSION,
    eventId: eventIdOf(input.key, type, input.alertUid, idPart),
    type,
    occurredAt: at,
    facilityRef: refOf(input.key, 'fac', `county:${input.countyId}`),
    synthetic: input.synthetic,
    source: 'tabibu',
    payload: { alertRef: refOf(input.key, 'alert', input.alertUid), ...extra, at },
  });
}

export const alertCountChanged = (input: AlertBase & { count: number }): Envelope =>
  alertEvent('alert.countChanged', input, { count: input.count }, String(input.count));

export const alertDelivered = (input: AlertBase & { phase: 'Clinicians' | 'Patients' }): Envelope =>
  alertEvent('alert.delivered', input, { phase: input.phase }, input.phase);

export const alertRetracted = (input: AlertBase): Envelope =>
  alertEvent('alert.retracted', input, {}, 'retracted');

// Every path an event may carry; `[]` is an array element. Anything else throws.
const ENVELOPE_PATHS = ['v', 'eventId', 'type', 'occurredAt', 'facilityRef', 'synthetic', 'source', 'payload'];
export const PAYLOAD_PATHS: Record<EventType, readonly string[]> = {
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

export function pathsOf(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    const here = `${prefix}[]`;
    return [here, ...value.flatMap((v) => pathsOf(v, here))];
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => {
      const here = prefix === '' ? k : `${prefix}.${k}`;
      return [here, ...pathsOf(v, here)];
    });
  }
  return [];
}

/** Throws on any field outside the allowlist; every builder above returns through it. */
export function checked(event: Envelope): Envelope {
  const top = Object.keys(event);
  const allowedPayload = new Set(PAYLOAD_PATHS[event.type] ?? []);
  const extraTop = top.filter((k) => !ENVELOPE_PATHS.includes(k));
  const extraPayload = pathsOf(event.payload).filter((p) => !allowedPayload.has(p));
  if (extraTop.length > 0 || extraPayload.length > 0 || allowedPayload.size === 0) {
    throw new EventRefused(`Field outside the Atlassian allowlist: ${[...extraTop, ...extraPayload].join(', ')}`);
  }
  return event;
}
