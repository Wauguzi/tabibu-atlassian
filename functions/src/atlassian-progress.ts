/**
 * `atlassianChecklistProgress`: an alert approver reads back how far the response checklist has
 * come in Jira. Write-backs stay server-only; this returns counts and per-step ticks, nothing else.
 */
import type { DocumentData, Firestore } from 'firebase-admin/firestore';

import { refOf } from './atlassian-events';
import { WRITE_BACKS } from './atlassian-remote';
import { type Caller, refuse, requireCaller } from './common';
import { buildQuery, queryById } from './queries';

/** The IDSR response steps, in order, as the Forge app keys its sub-tasks. */
export const CHECKLIST_STEP_KEYS = [
  'verify-confirm',
  'notify-next-level',
  'mobilize-rapid-response',
  'define-search-cases',
  'line-list',
  'analyse-data',
  'control-measures',
  'intensify-surveillance',
  'situation-reports',
  'risk-communication',
  'document-response',
] as const;

const ALERT_UID = /^[A-Za-z0-9_-]{1,128}$/;

export interface ProgressDeps {
  db: Firestore;
  refKey: string;
}

export type ChecklistProgress =
  | { found: false }
  | {
    found: true;
    total: number;
    doneCount: number;
    at: string;
    steps: Record<string, { done: boolean; at: string }>;
  };

const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const iso = (v: unknown): string => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');

/** Only the known step keys, each with a boolean and a parseable time, leave the server. */
function stepsOf(raw: unknown): Record<string, { done: boolean; at: string }> {
  const out: Record<string, { done: boolean; at: string }> = {};
  if (raw === null || typeof raw !== 'object') return out;
  const record = raw as Record<string, unknown>;
  for (const key of CHECKLIST_STEP_KEYS) {
    const step = record[key];
    if (step === null || typeof step !== 'object') continue;
    const { done, at } = step as Record<string, unknown>;
    if (typeof done !== 'boolean' || iso(at) === '') continue;
    out[key] = { done, at: iso(at) };
  }
  return out;
}

function progressOf(doc: DocumentData): ChecklistProgress {
  const total = Math.min(count(doc.total), CHECKLIST_STEP_KEYS.length);
  return {
    found: true,
    total,
    doneCount: Math.min(count(doc.doneCount), total),
    at: iso(doc.at),
    steps: stepsOf(doc.steps),
  };
}

export async function atlassianChecklistProgressHandler(
  deps: ProgressDeps,
  caller: Caller | null,
  data: unknown,
): Promise<ChecklistProgress> {
  const c = requireCaller(caller);
  // As the `alerts` rule: an admin with an approver row.
  if (!c.isAdmin || !(await deps.db.collection('alertApprovers').doc(c.uid).get()).exists) {
    throw refuse('permission-denied', 'notApprover');
  }
  const alertUid = (data as { alertUid?: unknown } | null)?.alertUid;
  if (typeof alertUid !== 'string' || !ALERT_UID.test(alertUid)) {
    throw refuse('invalid-argument', 'invalidAlert');
  }
  if (!(await deps.db.collection('alerts').doc(alertUid).get()).exists) {
    throw refuse('not-found', 'invalidAlert');
  }
  if (deps.refKey === '') return { found: false };

  const ref = refOf(deps.refKey, 'alert', alertUid);
  const sites = await buildQuery(deps.db, queryById('atlassianInstallations.active'), [true]).get();
  let newest: DocumentData | undefined;
  for (const site of sites.docs) {
    const doc = (await deps.db.collection(WRITE_BACKS).doc(`${ref}__${site.id}`).get()).data();
    if (doc?.op !== 'checklist.progress') continue;
    if (!newest || Date.parse(iso(doc.at)) > Date.parse(iso(newest.at))) newest = doc;
  }
  return newest ? progressOf(newest) : { found: false };
}
