import assert from 'node:assert/strict';

import type { AnyEnvelope, CaseStage, Envelope } from '../contract';
import { counties, guidanceSources, serviceRequests } from '../data';
import { parseEnvelope } from '../events/parse';
import { buildScenario, seededRng, type Step } from './scenario';

const START = new Date('2026-12-14T08:00:00.000Z');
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

function isStage(e: AnyEnvelope): e is Envelope<'case.stageChanged'> {
  return e.type === 'case.stageChanged';
}

function isPreread(e: AnyEnvelope): e is Envelope<'case.prereadCompared'> {
  return e.type === 'case.prereadCompared';
}

function isApproved(e: AnyEnvelope): e is Envelope<'alert.approved'> {
  return e.type === 'alert.approved';
}

function stagePayloads(steps: Step[]): Envelope<'case.stageChanged'>['payload'][] {
  return steps.flatMap((step) => (isStage(step.event) ? [step.event.payload] : []));
}

function caseRefs(steps: Step[]): string[] {
  return [...new Set(stagePayloads(steps).map((payload) => payload.caseRef))];
}

function alertCountyName(steps: Step[]): string {
  const approved = steps.map((step) => step.event).filter(isApproved);
  assert.equal(approved.length, 1);
  return (approved[0] as Envelope<'alert.approved'>).payload.county.name;
}

describe('seededRng', () => {
  it('is deterministic and stays in [0, 1)', () => {
    const a = seededRng(42);
    const b = seededRng(42);
    for (let i = 0; i < 100; i += 1) {
      const value = a.next();
      assert.equal(value, b.next());
      assert.ok(value >= 0 && value < 1);
    }
  });
});

describe('buildScenario', () => {
  it('puts the linked request after its case first stage for seeds 0 to 500', () => {
    for (let seed = 0; seed <= 500; seed += 1) {
      const steps = buildScenario(seededRng(seed), START);
      const linked = steps.find(
        (step) => step.event.type === 'service.requestCreated' && step.event.payload.caseRef !== null,
      );
      assert.ok(linked?.event.type === 'service.requestCreated', `seed ${seed}`);
      const caseRef = linked.event.payload.caseRef as string;
      const firstStageDelay = Math.min(
        ...steps
          .filter((step) => step.event.type === 'case.stageChanged' && step.event.payload.caseRef === caseRef)
          .map((step) => step.delaySeconds),
      );
      assert.ok(
        linked.delaySeconds >= firstStageDelay + 10,
        `seed ${seed}: request at ${linked.delaySeconds}, first stage at ${firstStageDelay}`,
      );
    }
  });

  it('gives an identical scenario for the same seed', () => {
    const first = buildScenario(seededRng(42), START);
    const second = buildScenario(seededRng(42), START);
    assert.deepEqual(second, first);
  });

  it('gives different case refs and a different county for a different seed', () => {
    const base = buildScenario(seededRng(1), START);
    const baseRefs = [...caseRefs(base)].sort();
    const baseCounty = alertCountyName(base);
    let found = false;
    for (let seed = 2; seed < 60 && !found; seed += 1) {
      const other = buildScenario(seededRng(seed), START);
      if (alertCountyName(other) !== baseCounty) {
        assert.notDeepEqual([...caseRefs(other)].sort(), baseRefs);
        found = true;
      }
    }
    assert.ok(found, 'some seed in 2..59 changes the county');
  });

  it('every event parses through parseEnvelope and is demo-county synthetic', () => {
    for (const seed of [0, 1, 42, 999]) {
      const steps = buildScenario(seededRng(seed), START);
      assert.ok(steps.length > 0);
      for (const step of steps) {
        const parsed = parseEnvelope(JSON.stringify(step.event));
        assert.ok(parsed.ok, `seed ${seed} ${step.event.type}: ${parsed.ok ? '' : parsed.problem}`);
        assert.equal(parsed.event.source, 'demo-county');
        assert.equal(parsed.event.synthetic, true);
      }
    }
  });

  it('contains 12 cases, one discordant result, one Ebola alert and two template requests', () => {
    const steps = buildScenario(seededRng(42), START);
    const stages = stagePayloads(steps);
    const refs = caseRefs(steps);
    assert.equal(refs.length, 12);
    for (const ref of refs) {
      const own = stages.filter((payload) => payload.caseRef === ref);
      assert.ok(own.length >= 1 && own.length <= WALK.length, ref);
    }
    const signedRefs = new Set(
      stages.filter((payload) => payload.stage === 'ReportSigned').map((payload) => payload.caseRef),
    );
    assert.ok(signedRefs.size >= 3, `signed: ${signedRefs.size}`);
    const earlyRefs = refs.filter(
      (ref) => !stages.some((payload) => payload.caseRef === ref && payload.stage === 'SampleReceived'),
    );
    assert.ok(earlyRefs.length >= 2, `early: ${earlyRefs.length}`);
    const comparisons = steps.map((step) => step.event).filter(isPreread);
    assert.equal(comparisons.filter((event) => !event.payload.agrees).length, 1);
    assert.equal(comparisons.length, signedRefs.size);
    for (const ref of signedRefs) {
      assert.equal(comparisons.filter((event) => event.payload.caseRef === ref).length, 1, ref);
    }
    const approved = steps.map((step) => step.event).filter(isApproved);
    assert.equal(approved.length, 1);
    const alert = (approved[0] as Envelope<'alert.approved'>).payload;
    assert.equal(alert.disease.id, 'ebola_virus_disease');
    assert.ok(counties.some((county) => county.id === alert.county.id && county.name === alert.county.name));
    assert.equal(alert.epiWeek, '2026-W51');
    assert.equal(alert.count, 1);
    assert.equal(alert.audience, 'Clinicians');
    assert.deepEqual(
      alert.guidance,
      guidanceSources('ebola_virus_disease').map((source) => ({ title: source.title, url: source.url })),
    );
    assert.equal(
      alert.approvedText.en,
      `Demo alert, not a real event: a suspected Ebola virus disease case is under investigation in ${alert.county.name} County. Follow the IDSR case definition and report any suspected case immediately.`,
    );
    assert.equal(
      alert.approvedText.sw,
      `Tahadhari ya majaribio, si tukio halisi: mgonjwa mmoja anayeshukiwa kuwa na Ebola anachunguzwa katika Kaunti ya ${alert.county.name}. Fuata ufafanuzi wa IDSR na uripoti mara moja mgonjwa yeyote anayeshukiwa.`,
    );
    const requests = steps.flatMap((step) =>
      step.event.type === 'service.requestCreated' ? [step.event.payload] : [],
    );
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.ok(
        serviceRequests.some(
          (template) => template.category === request.category && template.text === request.text,
        ),
        request.requestRef,
      );
    }
    assert.equal(requests.filter((request) => request.caseRef === null).length, 1);
    assert.ok(requests.some((request) => request.caseRef !== null && refs.includes(request.caseRef)));
    const resolved = steps.flatMap((step) =>
      step.event.type === 'service.statusChanged' ? [step.event.payload] : [],
    );
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0]?.status, 'Resolved');
    assert.ok(requests.some((request) => request.requestRef === resolved[0]?.requestRef));
  });

  it('keeps delays within 0..180 non-decreasing, stages in walk order, and follow-ups after their events', () => {
    const steps = buildScenario(seededRng(42), START);
    let previous = -1;
    for (const step of steps) {
      assert.ok(Number.isInteger(step.delaySeconds), String(step.delaySeconds));
      assert.ok(step.delaySeconds >= 0 && step.delaySeconds <= 180);
      assert.ok(step.delaySeconds >= previous);
      previous = step.delaySeconds;
      assert.equal(step.event.occurredAt, new Date(START.getTime() + step.delaySeconds * 1000).toISOString());
    }
    const stageSteps = steps.filter((step) => isStage(step.event));
    for (const ref of caseRefs(steps)) {
      const own = stageSteps.filter((step) => isStage(step.event) && step.event.payload.caseRef === ref);
      assert.deepEqual(
        own.map((step) => (step.event as Envelope<'case.stageChanged'>).payload.stage),
        WALK.slice(0, own.length),
      );
      const first = (own[0] as Step).event as Envelope<'case.stageChanged'>;
      for (const step of own) {
        const payload = (step.event as Envelope<'case.stageChanged'>).payload;
        assert.equal(Date.parse(payload.dueAt as string) - Date.parse(first.payload.stageAt), payload.turnaroundHours * 3600000);
        assert.equal(payload.pathologist?.displayName, payload.stage === 'PathologistRequested' ? undefined : 'Demo pathologist');
      }
      const last = (own[own.length - 1] as Step).event as Envelope<'case.stageChanged'>;
      assert.deepEqual(
        last.payload.history.map((entry) => entry.stage),
        WALK.slice(0, own.length),
      );
      assert.deepEqual(
        last.payload.history.map((entry) => entry.at),
        own.map((step) => step.event.occurredAt),
      );
    }
    for (const step of steps) {
      const event = step.event;
      if (!isPreread(event)) {
        continue;
      }
      const signed = stageSteps.find((candidate) => {
        if (!isStage(candidate.event)) {
          return false;
        }
        return candidate.event.payload.caseRef === event.payload.caseRef && candidate.event.payload.stage === 'ReportSigned';
      });
      assert.ok(signed);
      assert.ok(step.delaySeconds > signed.delaySeconds);
      assert.equal(event.payload.signedAt, (signed.event as Envelope<'case.stageChanged'>).payload.stageAt);
    }
    const approvedStep = steps.find((step) => step.event.type === 'alert.approved');
    const countStep = steps.find((step) => step.event.type === 'alert.countChanged');
    assert.ok(approvedStep && countStep && countStep.delaySeconds > approvedStep.delaySeconds);
  });

  it('contains no long digit run outside ids, times and hex, and no @', () => {
    const scrub = (json: string): string =>
      json
        .replace(/https:\/\/[^"]+/g, ' ')
        .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, ' ')
        .replace(/\b\d{4}-W\d{2}\b/g, ' ')
        .replace(/\b(?:case|alert|req|fac)_[0-9a-f]{16}\b/g, ' ')
        .replace(/\bdemo-[0-9a-f]{24}\b/g, ' ')
        .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, ' ');
    for (const seed of [0, 42]) {
      for (const step of buildScenario(seededRng(seed), START)) {
        const json = JSON.stringify(step.event);
        assert.ok(!json.includes('@'), json);
        assert.ok(!/\d{7,}/.test(scrub(json)), scrub(json));
      }
    }
  });
});
