import type { CaseStage, Envelope, TabibuProperty } from '../contract';
import { ok, route, type JiraClient, type Route } from './client';

export interface LabConfig {
  projectKey: string;
  /** The issue type Set up chose for the lab project, when it has no Task. Sites set up before this carry none. */
  issueTypeId?: string;
}

// Jira's search index lags the writes it indexes, so the key is remembered here at create time.
export interface IssueIndex {
  get(ref: string, type: 'lab' | 'qa'): Promise<string | undefined>;
  set(ref: string, type: 'lab' | 'qa', key: string): Promise<void>;
}

type StatusCategory = 'new' | 'indeterminate' | 'done';

interface FoundIssue {
  key: string;
  statusCategory: string | undefined;
}

export interface Transition {
  id: string;
  toCategory: string | undefined;
  toName: string | undefined;
}

// Refs and the project key land inside JQL, so nothing reaches a search unvalidated.
const REF_PATTERN = /^(case|alert|req)_[0-9a-f]{16}$/;
const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

const LAB_DESCRIPTION =
  'Mirrored from Tabibu. The case, the patient and every clinical detail stay in Tabibu; this item follows its stage.';

export const nairobiDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Nairobi',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function statusCategoryFor(stage: CaseStage): StatusCategory {
  switch (stage) {
    case 'PathologistRequested':
    case 'PathologistRejected':
      return 'new';
    case 'PathologistAccepted':
    case 'SampleReceived':
    case 'SlidesUploaded':
    case 'PrereadQueued':
    case 'PrereadReady':
    case 'PrereadFailed':
    case 'ReportInProgress':
      return 'indeterminate';
    case 'ReportSigned':
    case 'DiscussionRequested':
    case 'DiscussionBooked':
    case 'ResultReleased':
    case 'Completed':
    case 'Cancelled':
      return 'done';
    default: {
      const exhaustive: never = stage;
      throw new Error(`unknown stage ${String(exhaustive)}`);
    }
  }
}

function requireRef(ref: string): void {
  if (!REF_PATTERN.test(ref)) {
    throw new Error('invalid case ref');
  }
}

function requireProjectKey(projectKey: string): void {
  if (!PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new Error('invalid project key');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dueDateFor(dueAt: string | null): string | undefined {
  return dueAt === null ? undefined : nairobiDate.format(new Date(dueAt));
}

function paragraphAdf(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function callOk(
  jira: JiraClient,
  method: 'GET' | 'POST' | 'PUT',
  path: Route,
  what: string,
  body?: unknown,
): Promise<unknown> {
  const res = body === undefined ? await jira.call(method, path) : await jira.call(method, path, body);
  return ok(res, what).body;
}

function statusCategoryOf(record: Record<string, unknown>): string | undefined {
  const status: unknown = record['status'];
  const category: unknown = isRecord(status) ? status['statusCategory'] : undefined;
  const categoryKey: unknown = isRecord(category) ? category['key'] : undefined;
  return typeof categoryKey === 'string' ? categoryKey : undefined;
}

function statusCategoryOfIssueBody(body: unknown): string | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const fields: unknown = body['fields'];
  if (isRecord(fields)) {
    const fromFields = statusCategoryOf(fields);
    if (fromFields !== undefined) {
      return fromFields;
    }
  }
  return statusCategoryOf(body);
}

function parseIssues(body: unknown, what: string): FoundIssue[] {
  if (!isRecord(body) || !Array.isArray(body['issues'])) {
    throw new Error(`${what}: malformed search response`);
  }
  return body['issues'].flatMap((entry: unknown) => {
    if (!isRecord(entry) || typeof entry['key'] !== 'string' || entry['key'].length === 0) {
      return [];
    }
    return [{ key: entry['key'], statusCategory: statusCategoryOfIssueBody(entry) }];
  });
}

async function findIssue(jira: JiraClient, jql: string, what: string): Promise<FoundIssue | undefined> {
  const body = await callOk(jira, 'POST', route`/rest/api/3/search/jql`, what, {
    jql,
    fields: ['summary', 'status'],
    maxResults: 2,
  });
  return parseIssues(body, what)[0];
}

async function findIssueByIndex(
  jira: JiraClient,
  index: IssueIndex,
  ref: string,
  type: 'lab' | 'qa',
  jql: string,
  what: string,
): Promise<FoundIssue | undefined> {
  const indexedKey = await index.get(ref, type);
  if (indexedKey !== undefined && indexedKey.length > 0) {
    const res = await jira.call('GET', route`/rest/api/3/issue/${indexedKey}?fields=status`);
    if (res.status !== 404) {
      return {
        key: indexedKey,
        statusCategory: statusCategoryOfIssueBody(ok(res, what).body),
      };
    }
    // The indexed item was deleted; fall through to the search.
  }
  const found = await findIssue(jira, jql, what);
  if (found) {
    await index.set(ref, type, found.key);
  }
  return found;
}

function labJql(projectKey: string, ref: string): string {
  return `project = "${projectKey}" AND issue.property[tabibu].ref = "${ref}" AND issue.property[tabibu].type = "lab"`;
}

function createdKey(body: unknown, what: string): string {
  if (!isRecord(body) || typeof body['key'] !== 'string' || body['key'].length === 0) {
    throw new Error(`${what}: malformed create response`);
  }
  return body['key'];
}

// An indexed item whose create failed before its property PUT has no property yet.
async function readProperty(jira: JiraClient, key: string): Promise<unknown> {
  const res = await jira.call('GET', route`/rest/api/3/issue/${key}/properties/tabibu`);
  if (res.status === 404) {
    return undefined;
  }
  return ok(res, 'read tabibu property').body;
}

async function putProperty(jira: JiraClient, key: string, property: TabibuProperty): Promise<void> {
  await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}/properties/tabibu`, 'store tabibu property', property);
}

function storedLastEventAt(body: unknown): string | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const value: unknown = body['value'];
  const candidate: Record<string, unknown> = isRecord(value) ? value : body;
  const last: unknown = candidate['lastEventAt'];
  return typeof last === 'string' ? last : undefined;
}

function parseTransitions(body: unknown, what: string): Transition[] {
  if (!isRecord(body) || !Array.isArray(body['transitions'])) {
    throw new Error(`${what}: malformed transitions response`);
  }
  return body['transitions'].flatMap((entry: unknown) => {
    if (!isRecord(entry)) {
      return [];
    }
    const id: unknown = entry['id'];
    if (typeof id !== 'string' && typeof id !== 'number') {
      return [];
    }
    const to: unknown = entry['to'];
    const category: unknown = isRecord(to) ? to['statusCategory'] : undefined;
    const categoryKey: unknown = isRecord(category) ? category['key'] : undefined;
    const toName: unknown = isRecord(to) ? to['name'] : undefined;
    return [
      {
        id: String(id),
        toCategory: typeof categoryKey === 'string' ? categoryKey : undefined,
        toName: typeof toName === 'string' ? toName : undefined,
      },
    ];
  });
}

const PREFERRED_STATUS_NAMES: Record<StatusCategory, readonly string[]> = {
  new: ['to do', 'open'],
  indeterminate: ['in progress'],
  done: ['resolved', 'done'],
};

export function preferredTransition(
  transitions: readonly Transition[],
  category: StatusCategory,
): Transition | undefined {
  const inCategory = transitions.filter((transition) => transition.toCategory === category);
  const preferred = PREFERRED_STATUS_NAMES[category];
  return (
    inCategory.find(
      (transition) => transition.toName !== undefined && preferred.includes(transition.toName.toLowerCase()),
    ) ?? inCategory[0]
  );
}

async function moveStatus(jira: JiraClient, issue: FoundIssue, stage: CaseStage): Promise<void> {
  const target = statusCategoryFor(stage);
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${issue.key}/transitions`, 'list transitions');
  if (issue.statusCategory === target) {
    return;
  }
  const transitions = parseTransitions(body, 'list transitions');
  const transition = preferredTransition(transitions, target);
  if (!transition) {
    // Workflow names only: says why a mirror stays put without failing the event.
    const offered = transitions.map((t) => `${t.toName ?? '?'}(${t.toCategory ?? '?'})`).join(', ');
    console.warn(`lab item ${issue.key}: no transition to ${target}; offered: ${offered || 'none'}`);
    return;
  }
  await callOk(jira, 'POST', route`/rest/api/3/issue/${issue.key}/transitions`, 'move issue', {
    transition: { id: transition.id },
  });
  await releaseAppAssignee(jira, issue.key);
}

// Some workflows assign an item to whoever moves it, which here is the app; a person picks the
// work up, so only an app assignee is cleared and a human one is kept.
async function releaseAppAssignee(jira: JiraClient, key: string): Promise<void> {
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${key}?fields=assignee`, 'read assignee');
  const fields: unknown = isRecord(body) ? body['fields'] : undefined;
  const assignee: unknown = isRecord(fields) ? fields['assignee'] : undefined;
  if (isRecord(assignee) && assignee['accountType'] === 'app') {
    await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}/assignee`, 'release assignee', { accountId: null });
  }
}

// Set after the create, never in it: some projects reject the field there. A 400 means the
// site has no such priority, which must not fail the create it follows.
async function setPriority(jira: JiraClient, key: string, name: string): Promise<void> {
  const res = await jira.call('PUT', route`/rest/api/3/issue/${key}`, {
    fields: { priority: { name } },
  });
  if (res.status === 400) {
    return;
  }
  ok(res, 'set priority');
}

async function addLabel(jira: JiraClient, key: string, label: string, what: string): Promise<void> {
  await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}`, what, {
    update: { labels: [{ add: label }] },
  });
}

// Read before writing, so a healthy item costs reads only on a retry.
async function readLabels(jira: JiraClient, key: string): Promise<Set<string>> {
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${key}?fields=labels`, 'read labels');
  const fields: unknown = isRecord(body) ? body['fields'] : undefined;
  const labels: unknown = isRecord(fields) ? fields['labels'] : undefined;
  if (!Array.isArray(labels)) {
    throw new Error('read labels: malformed labels response');
  }
  return new Set(labels.filter((label): label is string => typeof label === 'string'));
}

async function ensureLabel(jira: JiraClient, key: string, label: string, what: string): Promise<void> {
  if (!(await readLabels(jira, key)).has(label)) {
    await addLabel(jira, key, label, what);
  }
}

function storedPropertyValue(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const value: unknown = body['value'];
  return isRecord(value) ? value : body;
}

// A QA item whose first attempt failed after its create has no property yet.
async function ensureQaProperty(jira: JiraClient, key: string, property: TabibuProperty): Promise<void> {
  const stored = storedPropertyValue(await readProperty(jira, key));
  if (stored?.['ref'] === property.ref && stored?.['type'] === 'qa') {
    return;
  }
  await putProperty(jira, key, property);
}

async function ensureLink(jira: JiraClient, labKey: string, qaKey: string): Promise<void> {
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${labKey}?fields=issuelinks`, 'read links');
  const fields: unknown = isRecord(body) ? body['fields'] : undefined;
  const links: unknown = isRecord(fields) ? fields['issuelinks'] : undefined;
  if (!Array.isArray(links)) {
    throw new Error('read links: malformed issuelinks response');
  }
  const linked = links.some((entry) => {
    if (!isRecord(entry)) {
      return false;
    }
    const inward: unknown = entry['inwardIssue'];
    const outward: unknown = entry['outwardIssue'];
    return (
      (isRecord(inward) && inward['key'] === qaKey) || (isRecord(outward) && outward['key'] === qaKey)
    );
  });
  if (!linked) {
    await callOk(jira, 'POST', route`/rest/api/3/issueLink`, 'link QA item', {
      type: { name: 'Relates' },
      inwardIssue: { key: qaKey },
      outwardIssue: { key: labKey },
    });
  }
}

export async function applyCaseStage(
  jira: JiraClient,
  index: IssueIndex,
  cfg: LabConfig,
  e: Envelope<'case.stageChanged'>,
): Promise<'created' | 'updated' | 'stale'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.caseRef);
  const payload = e.payload;
  const property: TabibuProperty = {
    ref: payload.caseRef,
    type: 'lab',
    synthetic: e.synthetic,
    lastEventAt: e.occurredAt,
    history: payload.history,
  };
  const found = await findIssueByIndex(
    jira,
    index,
    payload.caseRef,
    'lab',
    labJql(cfg.projectKey, payload.caseRef),
    'search lab item',
  );
  if (!found) {
    const fields: Record<string, unknown> = {
      project: { key: cfg.projectKey },
      issuetype: cfg.issueTypeId ? { id: cfg.issueTypeId } : { name: 'Task' },
      summary: `${payload.test.name} · ${payload.caseRef}`,
      labels: [
        'tabibu',
        ...(e.synthetic ? ['tabibu-demo'] : []),
        ...(payload.priority === 'Urgent' ? ['tabibu-urgent'] : []),
      ],
      description: paragraphAdf(LAB_DESCRIPTION),
    };
    const duedate = dueDateFor(payload.dueAt);
    if (duedate !== undefined) {
      fields['duedate'] = duedate;
    }
    const created = await callOk(jira, 'POST', route`/rest/api/3/issue`, 'create lab item', { fields });
    const key = createdKey(created, 'create lab item');
    // Indexed before the property lands, so a retry finds this item while search still lags.
    await index.set(payload.caseRef, 'lab', key);
    await putProperty(jira, key, property);
    await setPriority(jira, key, payload.priority === 'Urgent' ? 'High' : 'Medium');
    if (statusCategoryFor(payload.stage) !== 'new') {
      await moveStatus(jira, { key, statusCategory: 'new' }, payload.stage);
    }
    return 'created';
  }
  const current = await readProperty(jira, found.key);
  const lastEventAt = storedLastEventAt(current);
  // Events may arrive out of order; a newer property means this one changes nothing.
  if (lastEventAt !== undefined && Date.parse(e.occurredAt) < Date.parse(lastEventAt)) {
    return 'stale';
  }
  await putProperty(jira, found.key, property);
  await callOk(jira, 'PUT', route`/rest/api/3/issue/${found.key}`, 'update lab item due date', {
    fields: { duedate: dueDateFor(payload.dueAt) ?? null },
  });
  await moveStatus(jira, found, payload.stage);
  return 'updated';
}

export async function applyPrereadCompared(
  jira: JiraClient,
  index: IssueIndex,
  cfg: LabConfig,
  e: Envelope<'case.prereadCompared'>,
): Promise<'qa-opened' | 'agreed' | 'no-lab-item'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.caseRef);
  const payload = e.payload;
  const lab = await findIssueByIndex(
    jira,
    index,
    payload.caseRef,
    'lab',
    labJql(cfg.projectKey, payload.caseRef),
    'search lab item',
  );
  if (!lab) {
    return 'no-lab-item';
  }
  if (payload.agrees) {
    await addLabel(jira, lab.key, 'preread-agreed', 'label lab item agreed');
    return 'agreed';
  }
  const qaJql = `project = "${cfg.projectKey}" AND issue.property[tabibu].ref = "${payload.caseRef}" AND issue.property[tabibu].type = "qa"`;
  const existingQa = await findIssueByIndex(jira, index, payload.caseRef, 'qa', qaJql, 'search QA item');
  if (existingQa) {
    // A retry finishes what a partial first attempt left: the property,
    // the link, and the label on the lab item.
    await ensureQaProperty(jira, existingQa.key, {
      ref: payload.caseRef,
      type: 'qa',
      synthetic: e.synthetic,
      lastEventAt: e.occurredAt,
      history: [],
    });
    await ensureLink(jira, lab.key, existingQa.key);
    await ensureLabel(jira, lab.key, 'preread-disagreed', 'label lab item disagreed');
    return 'qa-opened';
  }
  const created = await callOk(jira, 'POST', route`/rest/api/3/issue`, 'create QA item', {
    fields: {
      project: { key: cfg.projectKey },
      issuetype: cfg.issueTypeId ? { id: cfg.issueTypeId } : { name: 'Task' },
      summary: `QA review · ${payload.caseRef}`,
      labels: ['tabibu', 'tabibu-qa', ...(e.synthetic ? ['tabibu-demo'] : [])],
      description: paragraphAdf(
        `The signed result disagreed with a ${payload.band}-confidence pre-read. Review it in the monthly QA review.`,
      ),
    },
  });
  const qaKey = createdKey(created, 'create QA item');
  await index.set(payload.caseRef, 'qa', qaKey);
  const property: TabibuProperty = {
    ref: payload.caseRef,
    type: 'qa',
    synthetic: e.synthetic,
    lastEventAt: e.occurredAt,
    history: [],
  };
  await putProperty(jira, qaKey, property);
  await setPriority(jira, qaKey, 'Medium');
  await addLabel(jira, lab.key, 'preread-disagreed', 'label lab item disagreed');
  await callOk(jira, 'POST', route`/rest/api/3/issueLink`, 'link QA item', {
    type: { name: 'Relates' },
    inwardIssue: { key: qaKey },
    outwardIssue: { key: lab.key },
  });
  return 'qa-opened';
}
