import type {
  AnyEnvelope,
  CaseStage,
  Envelope,
  EventType,
  Payloads,
} from '../contract';
import { counties, diseaseById, guidanceSources, labTests, serviceRequests } from '../data';

export interface Rng {
  next(): number;
}

export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

export interface Step {
  delaySeconds: number;
  event: AnyEnvelope;
}

const WALK: readonly CaseStage[] = [
  'PathologistRequested',
  'PathologistAccepted',
  'SampleReceived',
  'SlidesUploaded',
  'PrereadReady',
  'ReportInProgress',
  'ReportSigned',
  'ResultReleased',
];

const SIGNED_INDEX = WALK.indexOf('ReportSigned');
const BANDS = ['Low', 'Medium', 'High'] as const;

const ALERT_EN =
  'Demo alert, not a real event: a suspected Ebola virus disease case is under investigation in {county} County. Follow the IDSR case definition and report any suspected case immediately.';
const ALERT_SW =
  'Tahadhari ya majaribio, si tukio halisi: mgonjwa mmoja anayeshukiwa kuwa na Ebola anachunguzwa katika Kaunti ya {county}. Fuata ufafanuzi wa IDSR na uripoti mara moja mgonjwa yeyote anayeshukiwa.';

function pickIndex(rng: Rng, length: number): number {
  return Math.min(length - 1, Math.floor(rng.next() * length));
}

function pickInt(rng: Rng, min: number, maxInclusive: number): number {
  return min + pickIndex(rng, maxInclusive - min + 1);
}

function pick<T>(rng: Rng, values: readonly T[]): T {
  const value = values[pickIndex(rng, values.length)];
  if (value === undefined) {
    throw new Error('pick from an empty list');
  }
  return value;
}

function hex(rng: Rng, length: number): string {
  const digits = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += digits[pickIndex(rng, 16)];
  }
  return out;
}

function isoWeekOf(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNumber = (day.getUTCDay() + 6) % 7;
  day.setUTCDate(day.getUTCDate() - dayNumber + 3);
  const firstThursday = new Date(Date.UTC(day.getUTCFullYear(), 0, 4));
  const firstDayNumber = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNumber + 3);
  const week = 1 + Math.round((day.getTime() - firstThursday.getTime()) / 604800000);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function buildScenario(rng: Rng, startedAt: Date): Step[] {
  const startMs = startedAt.getTime();
  const atIso = (delaySeconds: number): string => new Date(startMs + delaySeconds * 1000).toISOString();
  const facilityRef = `fac_${hex(rng, 16)}`;
  const steps: Step[] = [];

  function push<T extends EventType>(delaySeconds: number, type: T, payload: Payloads[T]): void {
    const event: Envelope<T> = {
      v: 1,
      eventId: `demo-${hex(rng, 24)}`,
      type,
      occurredAt: atIso(delaySeconds),
      facilityRef,
      synthetic: true,
      source: 'demo-county',
      payload,
    };
    steps.push({ delaySeconds, event: event as AnyEnvelope });
  }

  interface CasePlan {
    ref: string;
    firstDelay: number;
  }
  interface SignedPlan {
    ref: string;
    signedDelay: number;
    signedAt: string;
  }
  const plans: CasePlan[] = [];
  const signedPlans: SignedPlan[] = [];

  for (let caseIndex = 0; caseIndex < 12; caseIndex += 1) {
    const ref = `case_${hex(rng, 16)}`;
    const test = pick(rng, labTests);
    const priority: 'Urgent' | 'Routine' = rng.next() < 0.25 ? 'Urgent' : 'Routine';
    // The first cases pin the brief's guarantees; the rest stop where the rng leaves them.
    let stopIndex: number;
    if (caseIndex < 3) {
      stopIndex = SIGNED_INDEX + pickIndex(rng, 2);
    } else if (caseIndex < 5) {
      stopIndex = pickIndex(rng, 2);
    } else {
      stopIndex = pickIndex(rng, WALK.length);
    }
    const startDelay = pickInt(rng, 0, 45);
    const gap = pickInt(rng, 3, 10);
    const dueAt = new Date(startMs + startDelay * 1000 + test.turnaroundHours * 3600000).toISOString();
    for (let stageIndex = 0; stageIndex <= stopIndex; stageIndex += 1) {
      const stage = WALK[stageIndex] as CaseStage;
      const delay = startDelay + stageIndex * gap;
      if (stage === 'ReportSigned') {
        signedPlans.push({ ref, signedDelay: delay, signedAt: atIso(delay) });
      }
      push(delay, 'case.stageChanged', {
        caseRef: ref,
        test: { id: test.id, name: test.name, type: test.type },
        priority,
        stage,
        stageAt: atIso(delay),
        history: WALK.slice(0, stageIndex + 1).map((past, pastIndex) => ({
          stage: past,
          at: atIso(startDelay + pastIndex * gap),
        })),
        turnaroundHours: test.turnaroundHours,
        dueAt,
        pathologist: stageIndex >= 1 ? { displayName: 'Demo pathologist', role: 'Pathologist' } : null,
      });
    }
    plans.push({ ref, firstDelay: startDelay });
  }

  const discordant = pick(rng, signedPlans);
  for (const plan of signedPlans) {
    const delay = plan.signedDelay + pickInt(rng, 1, 11);
    push(delay, 'case.prereadCompared', {
      caseRef: plan.ref,
      band: pick(rng, BANDS),
      agrees: plan !== discordant,
      signedAt: plan.signedAt,
    });
  }

  const county = pick(rng, counties);
  const ebola = diseaseById('ebola_virus_disease');
  const alertRef = `alert_${hex(rng, 16)}`;
  const approvedDelay = pickInt(rng, 0, 10);
  push(approvedDelay, 'alert.approved', {
    alertRef,
    disease: { id: 'ebola_virus_disease', name: ebola?.name ?? 'Ebola virus disease' },
    county: { id: county.id, name: county.name },
    epiWeek: isoWeekOf(startedAt),
    count: 1,
    audience: 'Clinicians',
    approvedText: {
      en: ALERT_EN.replaceAll('{county}', county.name),
      sw: ALERT_SW.replaceAll('{county}', county.name),
    },
    guidance: guidanceSources('ebola_virus_disease').map((source) => ({ title: source.title, url: source.url })),
  });
  const deliveredDelay = approvedDelay + pickInt(rng, 5, 15);
  push(deliveredDelay, 'alert.delivered', {
    alertRef,
    phase: 'Clinicians',
    at: atIso(deliveredDelay),
  });
  const countDelay = deliveredDelay + pickInt(rng, 10, 30);
  push(countDelay, 'alert.countChanged', {
    alertRef,
    count: 2,
    at: atIso(countDelay),
  });

  const linkedTemplate = pick(rng, serviceRequests);
  const linkedRef = `req_${hex(rng, 16)}`;
  const linkedCase = pick(rng, plans);
  // After the linked case's first stage, plus at least ten seconds, so the
  // lab item exists when the request arrives and can carry the link.
  const requestDelay = linkedCase.firstDelay + 10 + pickInt(rng, 0, 99);
  push(requestDelay, 'service.requestCreated', {
    requestRef: linkedRef,
    category: linkedTemplate.category,
    caseRef: linkedCase.ref,
    text: linkedTemplate.text,
  });
  const unlinkedTemplate = pick(rng, serviceRequests);
  const unlinkedRef = `req_${hex(rng, 16)}`;
  push(pickInt(rng, 10, 109), 'service.requestCreated', {
    requestRef: unlinkedRef,
    category: unlinkedTemplate.category,
    caseRef: null,
    text: unlinkedTemplate.text,
  });
  const resolvedDelay = requestDelay + pickInt(rng, 5, 25);
  push(resolvedDelay, 'service.statusChanged', {
    requestRef: linkedRef,
    status: 'Resolved',
    at: atIso(resolvedDelay),
  });

  return steps.sort((a, b) => a.delaySeconds - b.delaySeconds);
}
