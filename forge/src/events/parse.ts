import {
  CASE_STAGES,
  CONTRACT_VERSION,
  EVENT_TYPES,
  type AnyEnvelope,
  type EventType,
} from '../contract';

// A schema per event: exact keys, so a field the contract does not name is refused even when the
// sender is genuine. That keeps the boundary in one place (functions) and checked in two.
type Spec =
  | 'string'
  | 'ref'
  | 'eventId'
  | 'url'
  | 'iso'
  | 'number'
  | 'boolean'
  | { oneOf: readonly (string | number)[] }
  | { nullable: Spec }
  | { array: Spec; max: number }
  | { object: Record<string, Spec> };

const REF = /^(case|alert|req|fac)_[0-9a-f]{16}$/;
// The ledger key is built from it, so it stays short and plain.
const EVENT_ID = /^[A-Za-z0-9_.:-]{8,128}$/;
const MAX_TEXT = 4_000;

const nullableIso: Spec = { nullable: 'iso' };
const stage: Spec = { oneOf: CASE_STAGES };

const PAYLOADS: Record<EventType, Record<string, Spec>> = {
  'case.stageChanged': {
    caseRef: 'ref',
    test: { object: { id: 'string', name: 'string', type: 'string' } },
    priority: { oneOf: ['Routine', 'Urgent'] },
    stage,
    stageAt: 'iso',
    history: { array: { object: { stage, at: 'iso' } }, max: 20 },
    turnaroundHours: 'number',
    dueAt: nullableIso,
    pathologist: {
      nullable: { object: { displayName: 'string', role: { oneOf: ['Pathologist'] } } },
    },
  },
  'case.prereadCompared': {
    caseRef: 'ref',
    band: { oneOf: ['Low', 'Medium', 'High'] },
    agrees: 'boolean',
    signedAt: 'iso',
  },
  'alert.approved': {
    alertRef: 'ref',
    disease: { object: { id: 'string', name: 'string' } },
    county: { object: { id: 'number', name: 'string' } },
    epiWeek: 'string',
    count: 'number',
    audience: { oneOf: ['Clinicians', 'CliniciansThenPatients'] },
    approvedText: { object: { en: 'string', sw: 'string' } },
    guidance: { array: { object: { title: 'string', url: 'url' } }, max: 20 },
  },
  'alert.countChanged': { alertRef: 'ref', count: 'number', at: 'iso' },
  'alert.delivered': { alertRef: 'ref', phase: { oneOf: ['Clinicians', 'Patients'] }, at: 'iso' },
  'alert.retracted': { alertRef: 'ref', at: 'iso' },
  'service.requestCreated': {
    requestRef: 'ref',
    category: { oneOf: ['ResultLate', 'CannotBook', 'Feedback', 'AccountHelp'] },
    caseRef: { nullable: 'ref' },
    text: 'string',
  },
  'service.statusChanged': {
    requestRef: 'ref',
    status: { oneOf: ['Open', 'Resolved'] },
    at: 'iso',
  },
};

const ENVELOPE: Record<string, Spec> = {
  v: { oneOf: [CONTRACT_VERSION] },
  eventId: 'eventId',
  type: { oneOf: EVENT_TYPES },
  occurredAt: 'iso',
  facilityRef: 'ref',
  synthetic: 'boolean',
  source: { oneOf: ['tabibu', 'demo-county'] },
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function check(value: unknown, spec: Spec, path: string): string | null {
  if (spec === 'string') {
    return typeof value === 'string' && value.length <= MAX_TEXT ? null : path;
  }
  if (spec === 'ref') return typeof value === 'string' && REF.test(value) ? null : path;
  if (spec === 'eventId') return typeof value === 'string' && EVENT_ID.test(value) ? null : path;
  if (spec === 'url') {
    return typeof value === 'string' && value.length <= 2_000 && value.startsWith('https://') ? null : path;
  }
  if (spec === 'iso') {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? null : path;
  }
  if (spec === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : path;
  if (spec === 'boolean') return typeof value === 'boolean' ? null : path;
  if ('oneOf' in spec) return spec.oneOf.includes(value as string | number) ? null : path;
  if ('nullable' in spec) return value === null ? null : check(value, spec.nullable, path);
  if ('array' in spec) {
    if (!Array.isArray(value) || value.length > spec.max) return path;
    for (const [i, item] of value.entries()) {
      const bad = check(item, spec.array, `${path}[${i}]`);
      if (bad) return bad;
    }
    return null;
  }
  if (!isRecord(value)) return path;
  const keys = Object.keys(value);
  const extra = keys.find((k) => !(k in spec.object));
  if (extra) return `${path}.${extra}`;
  for (const [k, s] of Object.entries(spec.object)) {
    const bad = check(value[k], s, `${path}.${k}`);
    if (bad) return bad;
  }
  return null;
}

export type Parsed = { ok: true; event: AnyEnvelope } | { ok: false; problem: string };

export function parseEnvelope(body: string): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false, problem: 'not JSON' };
  }
  if (!isRecord(raw)) return { ok: false, problem: 'not an object' };
  const { payload, ...envelope } = raw;
  const badEnvelope = check(envelope, { object: ENVELOPE }, 'envelope');
  if (badEnvelope) return { ok: false, problem: badEnvelope };
  const type = envelope['type'] as EventType;
  const badPayload = check(payload, { object: PAYLOADS[type] }, 'payload');
  if (badPayload) return { ok: false, problem: badPayload };
  return { ok: true, event: raw as unknown as AnyEnvelope };
}
