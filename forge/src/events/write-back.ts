import { InvocationError, InvocationErrorCode } from '@forge/events';

import type { WriteBack } from '../contract';
import { IDSR_RESPONSE_STEPS } from '../data/checklist';
import { route, type JiraClient } from '../jira/client';

export interface WriteBackDeps {
  jira: JiraClient; // asApp
  send(body: string): Promise<number>; // the remote's status code
  now(): Date;
  log(line: string): void;
  outbreakProjectKey(): Promise<string | undefined>;
}

export interface IssueUpdatedEvent {
  issue?: { key?: unknown };
  changelog?: { items?: unknown };
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;
const ALERT_REF = /^alert_[0-9a-f]{16}$/;
const STEP_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STEP_TITLES: ReadonlySet<string> = new Set(IDSR_RESPONSE_STEPS.map((step) => step.title));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    current = isRecord(current) ? current[key] : undefined;
  }
  return current;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function storedProperty(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const value: unknown = body['value'];
  return isRecord(value) ? value : body;
}

function statusCategoryKey(body: unknown): string | undefined {
  return text(field(body, 'fields', 'status', 'statusCategory', 'key'));
}

interface StepRef {
  alertRef: string;
  stepKey: string;
}

// Exactly { alertRef, stepKey }: any other shape stops, so nothing but the two
// validated strings can be sent.
function stepRefOf(body: unknown): StepRef | undefined {
  const property = storedProperty(body);
  if (property === undefined) {
    return undefined;
  }
  const keys = Object.keys(property).sort();
  if (keys.length !== 2 || keys[0] !== 'alertRef' || keys[1] !== 'stepKey') {
    return undefined;
  }
  const alertRef = text(property['alertRef']);
  const stepKey = text(property['stepKey']);
  if (alertRef === undefined || !ALERT_REF.test(alertRef) || stepKey === undefined || !STEP_KEY.test(stepKey)) {
    return undefined;
  }
  return { alertRef, stepKey };
}

export async function onIssueUpdated(
  event: IssueUpdatedEvent,
  deps: WriteBackDeps,
): Promise<InvocationError | void> {
  const items = field(event, 'changelog', 'items');
  const hasStatusChange =
    Array.isArray(items) && items.some((item: unknown) => text(field(item, 'field')) === 'status');
  if (!hasStatusChange) {
    return;
  }
  const rawKey = text(field(event, 'issue', 'key'))?.trim().toUpperCase();
  if (rawKey === undefined || !ISSUE_KEY.test(rawKey)) {
    return;
  }
  const key = rawKey;
  // Other projects' status changes are not this trigger's business: filter
  // on the key's prefix before any Jira call, and say nothing.
  const outbreakKey = (await deps.outbreakProjectKey())?.trim().toUpperCase();
  if (outbreakKey === undefined || key.slice(0, key.lastIndexOf('-')) !== outbreakKey) {
    return;
  }
  const stop = (reason: string): void => deps.log(`write-back ${key}: ${reason}`);

  // Taken before the first read: two quick ticks read overlapping counts,
  // and the later-read one must not carry the later `at` with older counts.
  const at = deps.now().toISOString();
  // A throttled or failed read is not a refusal: the tick is retried, as a
  // failed send is. A 404 or any other 4xx still stops here, logging as before.
  const readOutcome = (status: number, what: string, notFound?: string): InvocationError | 'stop' | 'ok' => {
    if (status < 300) return 'ok';
    if (status === 429 || status >= 500) {
      stop(`could not read ${what} (status ${status}); retry requested`);
      return new InvocationError({
        retryAfter: 60,
        retryReason:
          status === 429 ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
      });
    }
    stop(status === 404 && notFound !== undefined ? notFound : `could not read ${what} (status ${status})`);
    return 'stop';
  };
  const stepRes = await deps.jira.call('GET', route`/rest/api/3/issue/${key}/properties/tabibu-step`);
  const stepRead = readOutcome(stepRes.status, 'tabibu-step', 'no tabibu-step property');
  if (stepRead === 'stop') return;
  if (stepRead !== 'ok') return stepRead;
  const step = stepRefOf(stepRes.body);
  if (step === undefined) {
    stop('tabibu-step property is not exactly an alert reference and step key');
    return;
  }

  const issueRes = await deps.jira.call('GET', route`/rest/api/3/issue/${key}?fields=parent,status`);
  const issueRead = readOutcome(issueRes.status, 'the issue');
  if (issueRead === 'stop') return;
  if (issueRead !== 'ok') return issueRead;
  const parentKey = text(field(issueRes.body, 'fields', 'parent', 'key'))?.trim().toUpperCase();
  if (parentKey === undefined || !ISSUE_KEY.test(parentKey)) {
    stop('the issue has no parent');
    return;
  }
  const done = statusCategoryKey(issueRes.body) === 'done';

  const parentRes = await deps.jira.call('GET', route`/rest/api/3/issue/${parentKey}?fields=subtasks`);
  const parentRead = readOutcome(parentRes.status, 'the parent');
  if (parentRead === 'stop') return;
  if (parentRead !== 'ok') return parentRead;
  const propertyRes = await deps.jira.call('GET', route`/rest/api/3/issue/${parentKey}/properties/tabibu`);
  const propertyRead = readOutcome(propertyRes.status, 'the parent tabibu property');
  if (propertyRead === 'stop') return;
  if (propertyRead !== 'ok') return propertyRead;
  const property = storedProperty(propertyRes.body);
  if (property === undefined || property['type'] !== 'incident' || property['ref'] !== step.alertRef) {
    stop('the parent is not the incident for this step');
    return;
  }

  const subtasks = field(parentRes.body, 'fields', 'subtasks');
  const steps = (Array.isArray(subtasks) ? subtasks : []).filter((task: unknown) =>
    STEP_TITLES.has(text(field(task, 'fields', 'summary')) ?? ''),
  );
  const total = steps.length;
  const doneCount = steps.filter((task: unknown) => statusCategoryKey(task) === 'done').length;
  if (total === 0 || total > 100) {
    stop(`the parent has ${total} checklist steps`);
    return;
  }

  const body: Extract<WriteBack, { op: 'checklist.progress' }> = {
    op: 'checklist.progress',
    alertRef: step.alertRef,
    stepKey: step.stepKey,
    done,
    doneCount,
    total,
    at,
  };
  let status: number;
  try {
    status = await deps.send(JSON.stringify(body));
  } catch (error) {
    stop(`send failed (${error instanceof Error ? error.name : 'unknown'}); retry requested`);
    return new InvocationError({
      retryAfter: 30,
      retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  }
  if (status === 429 || status >= 500) {
    stop(`send failed (status ${status}); retry requested`);
    return new InvocationError({
      retryAfter: 60,
      retryReason:
        status === 429
          ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED
          : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
    });
  }
  if (status >= 300) {
    stop(`send refused (status ${status})`);
    return;
  }
  deps.log(`write-back ${key}: sent (status ${status})`);
}

