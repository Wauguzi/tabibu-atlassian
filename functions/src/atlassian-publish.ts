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

/** A delivery a retry may get through: a 5xx, a timeout, a dropped connection. */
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
      if (res.status >= 500 || res.status === 429) retry = true;
      else if (res.status >= 300) deps.log(`atlassian ${site.id} refused ${event.type}: ${res.status}`);
    } catch {
      retry = true;
    }
  }
  if (retry) throw new RetryableDelivery(`${event.type} not delivered to every site`);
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
  const stage = caseStageChanged({ key: deps.refKey, caseUid, doc: after, log, synthetic: deps.synthetic });
  if (stage) await deliver(deps, sites, stage);

  // The first signing only: a case returns to ReportSigned when a discussion closes.
  const firstSigning =
    after.currentStage === 'ReportSigned' &&
    log.filter((r) => r.toStage === 'ReportSigned').length === 1;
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
  if (created) {
    const brief = (await deps.db.doc(`publicAlerts/${alertUid}/doctor/brief`).get()).data();
    const alert = (await deps.db.collection('alerts').doc(alertUid).get()).data();
    if (!brief) throw new RetryableDelivery('brief not written yet');
    const audience = alert?.audience === 'CliniciansOnly' ? 'Clinicians' : 'CliniciansThenPatients';
    await deliver(deps, sites, alertApproved({ key: deps.refKey, alertUid, publicAlert: after, brief, audience }));
    await deliver(deps, sites, alertDelivered({ ...base, phase: 'Clinicians', at: String(after.issuedAt) }));
  }
  if (released) {
    await deliver(deps, sites, alertDelivered({ ...base, phase: 'Patients', at: String(after.patientsReleasedAt || deps.now().toISOString()) }));
  }
}
