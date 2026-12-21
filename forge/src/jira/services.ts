import type { Envelope, RequestCategory, TabibuProperty } from '../contract';
import { serviceRequests } from '../data';
import { ok, route, type JiraClient, type Route } from './client';
import type { IssueIndex } from './lab';

export interface ServicesConfig {
  serviceDeskId: string;
  requestTypeId: string;
  requestTypeIds?: Partial<Record<RequestCategory, string>>;
  projectKey: string;
}

export interface RequestIndex {
  get(ref: string, type: 'request'): Promise<string | undefined>;
  set(ref: string, type: 'request', key: string): Promise<void>;
}

type StatusCategory = 'new' | 'done';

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
const ID_PATTERN = /^\d{1,10}$/;

function requireConfig(cfg: ServicesConfig): void {
  if (!PROJECT_KEY_PATTERN.test(cfg.projectKey)) {
    throw new Error('invalid project key');
  }
  if (!ID_PATTERN.test(cfg.serviceDeskId)) {
    throw new Error('invalid service desk id');
  }
  if (!ID_PATTERN.test(cfg.requestTypeId)) {
    throw new Error('invalid request type id');
  }
  for (const mappedId of Object.values(cfg.requestTypeIds ?? {})) {
    if (mappedId === undefined || !ID_PATTERN.test(mappedId)) {
      throw new Error('invalid request type id');
    }
  }
}

function requireRef(ref: string): void {
  if (!REF_PATTERN.test(ref)) {
    throw new Error('invalid ref');
  }
}

// Only the demo county's fixed templates may reach Jira; the text itself is never logged or echoed.
function requireTemplate(category: RequestCategory, text: string): void {
  const known = serviceRequests.some((template) => template.category === category && template.text === text);
  if (!known) {
    throw new Error('request text is not a known template');
  }
}

function categoryLabel(category: RequestCategory): string {
  switch (category) {
    case 'ResultLate':
      return 'Result is late';
    case 'CannotBook':
      return 'Cannot book';
    case 'Feedback':
      return 'Feedback';
    case 'AccountHelp':
      return 'Account help';
    default: {
      const exhaustive: never = category;
      throw new Error(`unknown category ${String(exhaustive)}`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
    return [{ key: entry['key'], statusCategory: statusCategoryOf(entry) }];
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

async function findRequestByIndex(
  jira: JiraClient,
  requests: RequestIndex,
  cfg: ServicesConfig,
  ref: string,
): Promise<FoundIssue | undefined> {
  const indexedKey = await requests.get(ref, 'request');
  if (indexedKey !== undefined && indexedKey.length > 0) {
    const res = await jira.call('GET', route`/rest/api/3/issue/${indexedKey}?fields=status`);
    if (res.status !== 404) {
      return { key: indexedKey, statusCategory: statusCategoryOfIssueBody(ok(res, 'search request').body) };
    }
    // The indexed item was deleted; fall through to the search.
  }
  const jql = `project = "${cfg.projectKey}" AND issue.property[tabibu].ref = "${ref}" AND issue.property[tabibu].type = "request"`;
  const found = await findIssue(jira, jql, 'search request');
  if (found) {
    await requests.set(ref, 'request', found.key);
  }
  return found;
}

function createdIssueKey(body: unknown, what: string): string {
  if (!isRecord(body)) {
    throw new Error(`${what}: malformed create response`);
  }
  const issueKey: unknown = body['issueKey'];
  if (typeof issueKey === 'string' && issueKey.length > 0) {
    return issueKey;
  }
  const key: unknown = body['key'];
  if (typeof key === 'string' && key.length > 0) {
    return key;
  }
  throw new Error(`${what}: malformed create response`);
}

// An indexed item whose create failed before its property PUT has no property yet.
async function readProperty(jira: JiraClient, key: string): Promise<unknown> {
  const res = await jira.call('GET', route`/rest/api/3/issue/${key}/properties/tabibu`);
  if (res.status === 404) {
    return undefined;
  }
  return ok(res, 'read tabibu property').body;
}

function storedProperty(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body)) {
    return undefined;
  }
  const value: unknown = body['value'];
  return isRecord(value) ? value : body;
}

function storedLastEventAt(body: unknown): string | undefined {
  const candidate = storedProperty(body);
  const last: unknown = candidate?.['lastEventAt'];
  return typeof last === 'string' ? last : undefined;
}

async function putProperty(jira: JiraClient, key: string, property: unknown): Promise<void> {
  await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}/properties/tabibu`, 'store tabibu property', property);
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
  done: ['resolved', 'done'],
};

export function preferredTransition(
  transitions: readonly Transition[],
  category: StatusCategory,
): Transition | undefined {
  const inCategory = transitions.filter((transition) => transition.toCategory === category);
  const preferred = PREFERRED_STATUS_NAMES[category];
  return (
    inCategory.find((transition) => transition.toName !== undefined && preferred.includes(transition.toName.toLowerCase())) ??
    inCategory[0]
  );
}

async function moveToCategory(jira: JiraClient, issue: FoundIssue, target: StatusCategory): Promise<void> {
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${issue.key}/transitions`, 'list transitions');
  if (issue.statusCategory === target) {
    return;
  }
  const transition = preferredTransition(parseTransitions(body, 'list transitions'), target);
  if (!transition) {
    return;
  }
  await callOk(jira, 'POST', route`/rest/api/3/issue/${issue.key}/transitions`, 'move issue', {
    transition: { id: transition.id },
  });
}

function linkedToLab(body: unknown, labKey: string): boolean {
  const fields: unknown = isRecord(body) ? body['fields'] : undefined;
  const links: unknown = isRecord(fields) ? fields['issuelinks'] : undefined;
  if (!Array.isArray(links)) {
    return false;
  }
  return links.some((entry) => {
    if (!isRecord(entry)) {
      return false;
    }
    const inward: unknown = entry['inwardIssue'];
    const outward: unknown = entry['outwardIssue'];
    return (
      (isRecord(inward) && inward['key'] === labKey) || (isRecord(outward) && outward['key'] === labKey)
    );
  });
}

/**
 * Everything after indexing, safe to run again: the request is indexed
 * before these steps, so a failure among them leaves a retry to find the
 * index entry and finish here. Read before writing, so a complete request
 * costs reads only.
 */
async function finishRequest(
  jira: JiraClient,
  labs: IssueIndex,
  cfg: ServicesConfig,
  key: string,
  e: Envelope<'service.requestCreated'>,
): Promise<void> {
  const payload = e.payload;
  if ((await readProperty(jira, key)) === undefined) {
    const property: TabibuProperty = {
      ref: payload.requestRef,
      type: 'request',
      synthetic: e.synthetic,
      lastEventAt: e.occurredAt,
      history: [],
    };
    await putProperty(jira, key, property);
  }
  const body = await callOk(
    jira,
    'GET',
    route`/rest/api/3/issue/${key}?fields=priority,labels,issuelinks`,
    'read request labels',
  );
  const fields: unknown = isRecord(body) ? body['fields'] : undefined;
  const labels: unknown = isRecord(fields) ? fields['labels'] : undefined;
  if (labels !== undefined && !Array.isArray(labels)) {
    throw new Error('read labels: malformed labels response');
  }
  const present = new Set(
    (Array.isArray(labels) ? labels : []).filter((label): label is string => typeof label === 'string'),
  );
  const wanted = ['tabibu', 'tabibu-service', ...(e.synthetic ? ['tabibu-demo'] : [])];
  const missing = wanted.filter((label) => !present.has(label));
  if (missing.length > 0) {
    await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}`, 'label service request', {
      update: { labels: missing.map((label) => ({ add: label })) },
    });
  }
  const priority: unknown = isRecord(fields) && isRecord(fields['priority']) ? fields['priority']['name'] : undefined;
  if (priority !== 'Medium') {
    await setPriority(jira, key, 'Medium');
  }
  if (payload.caseRef !== null) {
    const labKey = await labs.get(payload.caseRef, 'lab');
    if (labKey !== undefined && labKey.length > 0 && !linkedToLab(body, labKey)) {
      await callOk(jira, 'POST', route`/rest/api/3/issueLink`, 'link request to lab item', {
        type: { name: 'Relates' },
        inwardIssue: { key },
        outwardIssue: { key: labKey },
      });
    }
  }
}

// Set after the create, never in it: some projects reject the field there. A 400 means the
// site has no such priority, which must not fail the create it follows.
async function setPriority(jira: JiraClient, key: string, name: string): Promise<void> {
  const res = await jira.call('PUT', route`/rest/api/3/issue/${key}`, { fields: { priority: { name } } });
  if (res.status === 400) {
    return;
  }
  ok(res, 'set priority');
}

export async function applyRequestCreated(
  jira: JiraClient,
  requests: RequestIndex,
  labs: IssueIndex,
  cfg: ServicesConfig,
  e: Envelope<'service.requestCreated'>,
  log: (line: string) => void = (line) => console.log(line),
): Promise<'created' | 'exists'> {
  requireConfig(cfg);
  requireRef(e.payload.requestRef);
  if (e.payload.caseRef !== null) {
    requireRef(e.payload.caseRef);
  }
  requireTemplate(e.payload.category, e.payload.text);
  const payload = e.payload;
  const existing = await findRequestByIndex(jira, requests, cfg, payload.requestRef);
  if (existing) {
    // A retry finishes a partial first attempt whole, not only its label.
    await finishRequest(jira, labs, cfg, existing.key, e);
    return 'exists';
  }
  const mappedId = cfg.requestTypeIds?.[payload.category];
  const createBody = (requestTypeId: string): Record<string, unknown> => ({
    serviceDeskId: cfg.serviceDeskId,
    requestTypeId,
    requestFieldValues: {
      summary: `${categoryLabel(payload.category)} · ${payload.requestRef}`,
      description: payload.text,
    },
  });
  let createdRes = await jira.call('POST', route`/rest/servicedeskapi/request`, createBody(mappedId ?? cfg.requestTypeId));
  // A type created through the API carries a Summary-only form, so JSM can
  // refuse the description with a 400. A request is never lost to that: one
  // retry under the desk's own type files it. The log carries the category
  // and the status only, never either body.
  if (createdRes.status === 400 && mappedId !== undefined) {
    log(`request type for ${payload.category} refused the request (status 400); retrying under the fallback type`);
    createdRes = await jira.call('POST', route`/rest/servicedeskapi/request`, createBody(cfg.requestTypeId));
  }
  const created = ok(createdRes, 'create service request').body;
  const key = createdIssueKey(created, 'create service request');
  await requests.set(payload.requestRef, 'request', key);
  await finishRequest(jira, labs, cfg, key, e);
  return 'created';
}

export async function applyRequestStatusChanged(
  jira: JiraClient,
  requests: RequestIndex,
  cfg: ServicesConfig,
  e: Envelope<'service.statusChanged'>,
): Promise<'updated' | 'stale' | 'no-request'> {
  requireConfig(cfg);
  requireRef(e.payload.requestRef);
  const found = await findRequestByIndex(jira, requests, cfg, e.payload.requestRef);
  if (!found) {
    return 'no-request';
  }
  const current = await readProperty(jira, found.key);
  const lastEventAt = storedLastEventAt(current);
  if (lastEventAt !== undefined && Date.parse(e.payload.at) < Date.parse(lastEventAt)) {
    return 'stale';
  }
  const target: StatusCategory = e.payload.status === 'Resolved' ? 'done' : 'new';
  await moveToCategory(jira, found, target);
  const stored = storedProperty(current);
  const property: Record<string, unknown> = stored
    ? { ...stored, lastEventAt: e.payload.at }
    : { ref: e.payload.requestRef, type: 'request', synthetic: e.synthetic, lastEventAt: e.payload.at, history: [] };
  await putProperty(jira, found.key, property);
  return 'updated';
}
