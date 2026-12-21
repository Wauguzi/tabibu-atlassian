/**
 * The bridge contract, v1: the only shapes that cross from Tabibu (or the demo county) into this
 * app, and from this app back. Firebase builds them from an allowlist; nothing else is accepted.
 */

export const CONTRACT_VERSION = 1;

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

export const CASE_STAGES: readonly CaseStage[] = [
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
];

export type RequestCategory = 'ResultLate' | 'CannotBook' | 'Feedback' | 'AccountHelp';

export interface CaseStageChanged {
  caseRef: string;
  test: { id: string; name: string; type: string };
  priority: 'Routine' | 'Urgent';
  stage: CaseStage;
  stageAt: string;
  history: { stage: CaseStage; at: string }[];
  turnaroundHours: number;
  dueAt: string | null;
  pathologist: { displayName: string; role: 'Pathologist' } | null;
}

export interface CasePrereadCompared {
  caseRef: string;
  band: 'Low' | 'Medium' | 'High';
  agrees: boolean;
  signedAt: string;
}

export interface AlertApproved {
  alertRef: string;
  disease: { id: string; name: string };
  county: { id: number; name: string };
  epiWeek: string;
  count: number;
  audience: 'Clinicians' | 'CliniciansThenPatients';
  approvedText: { en: string; sw: string };
  guidance: { title: string; url: string }[];
}

export interface AlertCountChanged {
  alertRef: string;
  count: number;
  at: string;
}

export interface AlertDelivered {
  alertRef: string;
  phase: 'Clinicians' | 'Patients';
  at: string;
}

export interface AlertRetracted {
  alertRef: string;
  at: string;
}

export interface ServiceRequestCreated {
  requestRef: string;
  category: RequestCategory;
  caseRef: string | null;
  text: string;
}

export interface ServiceStatusChanged {
  requestRef: string;
  status: 'Open' | 'Resolved';
  at: string;
}

export interface Payloads {
  'case.stageChanged': CaseStageChanged;
  'case.prereadCompared': CasePrereadCompared;
  'alert.approved': AlertApproved;
  'alert.countChanged': AlertCountChanged;
  'alert.delivered': AlertDelivered;
  'alert.retracted': AlertRetracted;
  'service.requestCreated': ServiceRequestCreated;
  'service.statusChanged': ServiceStatusChanged;
}

export type EventType = keyof Payloads;

export const EVENT_TYPES: readonly EventType[] = [
  'case.stageChanged',
  'case.prereadCompared',
  'alert.approved',
  'alert.countChanged',
  'alert.delivered',
  'alert.retracted',
  'service.requestCreated',
  'service.statusChanged',
];

export interface Envelope<T extends EventType = EventType> {
  v: typeof CONTRACT_VERSION;
  eventId: string;
  type: T;
  occurredAt: string;
  facilityRef: string;
  synthetic: boolean;
  source: 'tabibu' | 'demo-county';
  payload: Payloads[T];
}

export type AnyEnvelope = { [T in EventType]: Envelope<T> }[EventType];

/** Forge → Firebase, through the `tabibu` remote. */
export type WriteBack =
  | {
      op: 'checklist.progress';
      alertRef: string;
      stepKey: string;
      done: boolean;
      doneCount: number;
      total: number;
      at: string;
    }
  | {
      op: 'qa.outcome';
      caseRef: string;
      outcome: 'PrereadMissed' | 'PrereadOverCalled' | 'NoActionNeeded';
      at: string;
    }
  | { op: 'service.reply'; requestRef: string; at: string };

/** The issue property every mirrored item carries; lookups go by `ref`, never by summary. */
export interface TabibuProperty {
  ref: string;
  type: 'lab' | 'qa' | 'incident' | 'request';
  synthetic: boolean;
  lastEventAt: string;
  history: { stage: string; at: string }[];
}

export const ISSUE_PROPERTY = 'tabibu';
export const LABEL = 'tabibu';
export const DEMO_LABEL = 'tabibu-demo';

/** Tabibu's demo target for tests without a sourced one (histology's is 120, in the event). */
export const DEFAULT_TURNAROUND_HOURS = 72;
