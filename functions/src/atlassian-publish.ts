/**
 * Sends the allowlisted events (`atlassian-events.ts`) to every paired Atlassian site, signed with
 * that site's secret. The triggers retry, and each event id is applied once on the other side.
 */
import { createHmac } from 'node:crypto';

import type { DocumentData, Firestore } from 'firebase-admin/firestore';

import {
  alertApproved,
  alertDelivered,
  caseStageChanged,
  EventRefused,
  prereadCompared,
  type Envelope,
} from './atlassian-events';
import { buildQuery, queryById } from './queries';

export const INSTALLATIONS = 'atlassianInstallations';
const TIMEOUT_MS = 10_000;

export interface PublishDeps {
  db: Firestore;
  /** Empty until `ATLASSIAN_REF_KEY` is set: nothing is sent without it. */
  refKey: string;
  synthetic: boolean;
  fetch: (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number }>;
  now: () => Date;
  log: (line: string) => void;
}

export interface Installation {
  id: string;
  webTriggerUrl: string;
  secret: string;
}

/** A delivery a retry may get through: a 429, a 502/503/504, a timeout, a dropped connection. */
export class RetryableDelivery extends Error {}

export function signature(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export async function installations(db: Firestore): Promise<Installation[]> {
  const snap = await buildQuery(db, queryById('atlassianInstallations.active'), [true]).get();
  return snap.docs
    .map((d) => ({ id: d.id, webTriggerUrl: String(d.get('webTriggerUrl') ?? ''), secret: String(d.get('secret') ?? '') }))
    .filter((i) => i.webTriggerUrl.startsWith('https://') && i.secret.length >= 32);
}

/** Posts one event to every site; throws only for failures worth retrying. */
export async function deliver(deps: PublishDeps, sites: Installation[], event: Envelope): Promise<void> {
  const body = JSON.stringify(event);
  let retry = false;
  for (const site of sites) {
    const timestamp = String(deps.now().getTime());
    try {
      const res = await deps.fetch(site.webTriggerUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tabibu-timestamp': timestamp,
          'x-tabibu-signature': signature(site.secret, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) retry = true;
      else if (res.status >= 300) deps.log(`atlassian ${site.id} refused ${event.type}: ${res.status}`);
    } catch {
      retry = true;
    }
  }
  if (retry) throw new RetryableDelivery(`${event.type} not delivered to every site`);
}

const MAX_EVENT_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * Runs one publish behind the trigger guards: an event older than six
 * hours is dropped, and a builder's refusal (`EventRefused`, such as the
 * allowlist refusing a field) is logged by name and swallowed. Everything
 * else throws, so the trigger retries it: `run()` also covers Firestore
 * reads, and a temporary database failure must not drop the event.
 */
export async function runPublish(
  deps: PublishDeps,
  eventTime: string,
  type: string,
  run: () => Promise<void>,
): Promise<void> {
  const ageMs = deps.now().getTime() - Date.parse(eventTime);
  if (Number.isFinite(ageMs) && ageMs > MAX_EVENT_AGE_MS) {
    deps.log(`atlassian ${type} dropped: age ${Math.round(ageMs / 60000)}m`);
    return;
  }
  try {
    await run();
  } catch (error) {
    if (!(error instanceof EventRefused)) throw error;
    deps.log(`atlassian ${type} failed: ${error.name}`);
  }
}

async function sitesFor(deps: PublishDeps): Promise<Installation[]> {
  if (deps.refKey === '') return [];
  return installations(deps.db);
}

export async function onCaseWrittenForAtlassian(
  deps: PublishDeps,
  caseUid: string,
  before: DocumentData | undefined,
  after: DocumentData | undefined,
): Promise<void> {
  if (!after || before?.stageSeq === after.stageSeq) return;
  const sites = await sitesFor(deps);
  if (sites.length === 0) return;

  const caseRef = deps.db.collection('cases').doc(caseUid);
  const log = (await caseRef.collection('log').get()).docs.map((d) => d.data());
  // History as of this event: a delayed delivery or a retry must not carry
  // stages the case reached afterwards, or the same id would not mean the
  // same body.
  const stageSeq = Number(after.stageSeq ?? Number.POSITIVE_INFINITY);
  const entries = log.filter((r) => Number(r.seq ?? 0) <= stageSeq);
  const stage = caseStageChanged({ key: deps.refKey, caseUid, doc: after, log: entries, synthetic: deps.synthetic });
  if (stage) await deliver(deps, sites, stage);

  // The first signing only: a case returns to ReportSigned when a discussion closes.
  const firstSigning =
    after.currentStage === 'ReportSigned' &&
    entries.filter((r) => r.toStage === 'ReportSigned').length === 1;
  const runUid = typeof after.prereadRunUid === 'string' ? after.prereadRunUid : '';
  if (!firstSigning || runUid === '') return;
  const score = (await caseRef.collection('prereadScores').doc(runUid).get()).data();
  if (!score) return;
  const band = ['Low', 'Medium', 'High'].includes(score.confidenceBand) ? score.confidenceBand : 'Low';
  await deliver(
    deps,
    sites,
    prereadCompared({
      key: deps.refKey,
      caseUid,
      facilityName: typeof after.doctorFacilityName === 'string' ? after.doctorFacilityName : '',
      band,
      agrees: score.impressionVerdict === 'Agree',
      signedAt: String(after.stageEnteredAt ?? ''),
      synthetic: deps.synthetic,
    }),
  );
}

export async function onPublicAlertWrittenForAtlassian(
  deps: PublishDeps,
  alertUid: string,
  before: DocumentData | undefined,
  after: DocumentData | undefined,
): Promise<void> {
  if (!after) return;
  const created = before === undefined;
  const released = before?.patientsReleased !== true && after.patientsReleased === true;
  if (!created && !released) return;
  const sites = await sitesFor(deps);
  if (sites.length === 0) return;

  const base = {
    key: deps.refKey,
    alertUid,
    countyId: Number(after.countyId),
    synthetic: after.synthetic === true,
  };
  // Approval first, every time: if the created trigger is still retrying
  // when patients are released, the Patients event must not be dropped
  // for want of an incident. The ids match the created branch's, so one
  // already sent is a duplicate there and costs one ledger read.
  const sendApprovedAndClinicians = async (): Promise<void> => {
    const brief = (await deps.db.doc(`publicAlerts/${alertUid}/doctor/brief`).get()).data();
    const alert = (await deps.db.collection('alerts').doc(alertUid).get()).data();
    if (!brief) throw new RetryableDelivery('brief not written yet');
    const audience = alert?.audience === 'CliniciansOnly' ? 'Clinicians' : 'CliniciansThenPatients';
    await deliver(deps, sites, alertApproved({ key: deps.refKey, alertUid, publicAlert: after, brief, audience }));
    await deliver(deps, sites, alertDelivered({ ...base, phase: 'Clinicians', at: String(after.issuedAt) }));
  };
  if (created) {
    await sendApprovedAndClinicians();
  }
  if (released) {
    await sendApprovedAndClinicians();
    await deliver(deps, sites, alertDelivered({ ...base, phase: 'Patients', at: String(after.patientsReleasedAt || deps.now().toISOString()) }));
  }
}
