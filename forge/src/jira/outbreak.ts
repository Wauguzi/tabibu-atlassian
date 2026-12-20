import type { Envelope, TabibuProperty } from '../contract';
import { utcTimeOf } from '../utc-time';
import { ok, route, type JiraClient, type Route } from './client';

export interface OutbreakConfig {
  projectKey: string;
  issueType: string;
  subtaskType: string;
}

export interface ChecklistStep {
  key: string;
  title: string;
  source: { title: string; url: string };
}

// Same lag reason as the lab index: an incident is remembered here the moment it is created.
export interface IncidentIndex {
  get(ref: string, type: 'incident'): Promise<string | undefined>;
  set(ref: string, type: 'incident', key: string): Promise<void>;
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
const STEP_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function requireRef(ref: string): void {
  if (!REF_PATTERN.test(ref)) {
    throw new Error('invalid alert ref');
  }
}

function requireProjectKey(projectKey: string): void {
  if (!PROJECT_KEY_PATTERN.test(projectKey)) {
    throw new Error('invalid project key');
  }
}

function requireSteps(steps: readonly ChecklistStep[]): void {
  for (const step of steps) {
    if (!STEP_KEY_PATTERN.test(step.key)) {
      throw new Error('invalid checklist step key');
    }
    if (!step.source.url.startsWith('https://')) {
      throw new Error('invalid checklist step source');
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function adfDoc(content: Record<string, unknown>[]): Record<string, unknown> {
  return { type: 'doc', version: 1, content };
}

function paragraphNode(text: string): Record<string, unknown> {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function paragraphAdf(text: string): Record<string, unknown> {
  return adfDoc([paragraphNode(text)]);
}

function headingNode(text: string): Record<string, unknown> {
  return { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] };
}

function linkTextNode(text: string, url: string): Record<string, unknown> {
  return { type: 'text', text, marks: [{ type: 'link', attrs: { href: url } }] };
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

async function findIncidentByIndex(
  jira: JiraClient,
  index: IncidentIndex,
  cfg: OutbreakConfig,
  ref: string,
): Promise<FoundIssue | undefined> {
  const indexedKey = await index.get(ref, 'incident');
  if (indexedKey !== undefined && indexedKey.length > 0) {
    const res = await jira.call('GET', route`/rest/api/3/issue/${indexedKey}?fields=status`);
    if (res.status !== 404) {
      return { key: indexedKey, statusCategory: statusCategoryOfIssueBody(ok(res, 'search incident').body) };
    }
    // The indexed item was deleted; fall through to the search.
  }
  const jql = `project = "${cfg.projectKey}" AND issue.property[tabibu].ref = "${ref}" AND issue.property[tabibu].type = "incident"`;
  const found = await findIssue(jira, jql, 'search incident');
  if (found) {
    await index.set(ref, 'incident', found.key);
  }
  return found;
}

function createdKey(body: unknown, what: string): string {
  if (!isRecord(body) || typeof body['key'] !== 'string' || body['key'].length === 0) {
    throw new Error(`${what}: malformed create response`);
  }
  return body['key'];
}

// An indexed item whose create failed before its property PUT has no property yet.
async function readProperty(jira: JiraClient, key: string, propertyKey: string): Promise<unknown> {
  const res = await jira.call('GET', route`/rest/api/3/issue/${key}/properties/${propertyKey}`);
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

async function putProperty(
  jira: JiraClient,
  key: string,
  propertyKey: string,
  body: unknown,
  what: string,
): Promise<void> {
  await callOk(jira, 'PUT', route`/rest/api/3/issue/${key}/properties/${propertyKey}`, what, body);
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

// Set after the create, never in it: some projects reject the field there. A 400 means the
// site has no such priority, which must not fail the create it follows.
async function setPriority(jira: JiraClient, key: string, name: string): Promise<void> {
  const res = await jira.call('PUT', route`/rest/api/3/issue/${key}`, { fields: { priority: { name } } });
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

async function addComment(jira: JiraClient, key: string, text: string, what: string): Promise<void> {
  await callOk(jira, 'POST', route`/rest/api/3/issue/${key}/comment`, what, { body: paragraphAdf(text) });
}

function incidentDescription(e: Envelope<'alert.approved'>): Record<string, unknown> {
  const payload = e.payload;
  const guidanceItems = payload.guidance
    .filter((source) => source.url.startsWith('https://'))
    .map((source) => ({
      type: 'listItem',
      content: [{ type: 'paragraph', content: [linkTextNode(source.title, source.url)] }],
    }));
  const nodes: Record<string, unknown>[] = [
    headingNode('Approved alert (clinicians)'),
    paragraphNode(payload.approvedText.en),
    headingNode('Kiswahili'),
    paragraphNode(payload.approvedText.sw),
    paragraphNode(`Cases this epi week: ${payload.count}`),
  ];
  // An empty bullet list is invalid ADF, so no surviving guidance means no Guidance section.
  if (guidanceItems.length > 0) {
    nodes.push(headingNode('Guidance'), { type: 'bulletList', content: guidanceItems });
  }
  return adfDoc(nodes);
}

function subtaskKeys(body: unknown, what: string): Map<string, string> {
  if (!isRecord(body)) {
    throw new Error(`${what}: malformed subtasks response`);
  }
  const fields: unknown = body['fields'];
  const list: unknown =
    isRecord(fields) && Array.isArray(fields['subtasks']) ? fields['subtasks'] : body['subtasks'];
  if (!Array.isArray(list)) {
    throw new Error(`${what}: malformed subtasks response`);
  }
  const byTitle = new Map<string, string>();
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const direct: unknown = entry['summary'];
    const nested: unknown = isRecord(entry['fields']) ? entry['fields']['summary'] : undefined;
    const summary = typeof direct === 'string' ? direct : nested;
    const key: unknown = entry['key'];
    if (typeof summary === 'string' && typeof key === 'string' && key.length > 0) {
      byTitle.set(summary, key);
    }
  }
  return byTitle;
}

// One read, then only what is missing is written: steps not yet created
// are created, and an existing step whose tabibu-step property is missing
// or wrong gets it re-put, so a retry after a partial failure finishes
// the checklist instead of duplicating or stranding it. Returns how many
// writes the reconciliation made.
async function reconcileSteps(
  jira: JiraClient,
  cfg: OutbreakConfig,
  incidentKey: string,
  alertRef: string,
  steps: readonly ChecklistStep[],
): Promise<number> {
  const body = await callOk(jira, 'GET', route`/rest/api/3/issue/${incidentKey}?fields=subtasks`, 'read sub-tasks');
  const byTitle = subtaskKeys(body, 'read sub-tasks');
  let repairs = 0;
  for (const step of steps) {
    const existingKey = byTitle.get(step.title);
    if (existingKey !== undefined) {
      const stored = storedProperty(await readProperty(jira, existingKey, 'tabibu-step'));
      if (stored?.['alertRef'] !== alertRef || stored?.['stepKey'] !== step.key) {
        await putProperty(
          jira,
          existingKey,
          'tabibu-step',
          { alertRef, stepKey: step.key },
          'store tabibu-step property',
        );
        repairs += 1;
      }
      continue;
    }
    const subCreated = await callOk(jira, 'POST', route`/rest/api/3/issue`, 'create checklist sub-task', {
      fields: {
        project: { key: cfg.projectKey },
        issuetype: { name: cfg.subtaskType },
        parent: { key: incidentKey },
        summary: step.title,
        description: adfDoc([
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Source: ' }, linkTextNode(step.source.title, step.source.url)],
          },
        ]),
      },
    });
    const subKey = createdKey(subCreated, 'create checklist sub-task');
    await putProperty(
      jira,
      subKey,
      'tabibu-step',
      { alertRef, stepKey: step.key },
      'store tabibu-step property',
    );
    byTitle.set(step.title, subKey);
    repairs += 1;
  }
  return repairs;
}

// A first attempt that failed at the property PUT left an indexed incident
// with none. Re-put it only when missing or not this alert's.
async function ensureIncidentProperty(
  jira: JiraClient,
  key: string,
  alertRef: string,
  synthetic: boolean,
  occurredAt: string,
): Promise<boolean> {
  const stored = storedProperty(await readProperty(jira, key, 'tabibu'));
  if (stored?.['ref'] === alertRef && stored?.['type'] === 'incident') {
    return false;
  }
  const property: TabibuProperty = {
    ref: alertRef,
    type: 'incident',
    synthetic,
    lastEventAt: occurredAt,
    history: [],
  };
  await putProperty(jira, key, 'tabibu', property, 'store tabibu property');
  return true;
}

export async function applyAlertApproved(
  jira: JiraClient,
  index: IncidentIndex,
  cfg: OutbreakConfig,
  steps: readonly ChecklistStep[],
  e: Envelope<'alert.approved'>,
): Promise<'created' | 'exists' | 'repaired'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.alertRef);
  requireSteps(steps);
  const payload = e.payload;
  const existing = await findIncidentByIndex(jira, index, cfg, payload.alertRef);
  if (existing) {
    const propertyRepaired = await ensureIncidentProperty(
      jira,
      existing.key,
      payload.alertRef,
      e.synthetic,
      e.occurredAt,
    );
    const repairs = await reconcileSteps(jira, cfg, existing.key, payload.alertRef, steps);
    return propertyRepaired || repairs > 0 ? 'repaired' : 'exists';
  }
  const created = await callOk(jira, 'POST', route`/rest/api/3/issue`, 'create incident', {
    fields: {
      project: { key: cfg.projectKey },
      issuetype: { name: cfg.issueType },
      summary: `${payload.disease.name} · ${payload.county.name} · ${payload.epiWeek}`,
      labels: ['tabibu', 'tabibu-outbreak', ...(e.synthetic ? ['tabibu-demo'] : [])],
      description: incidentDescription(e),
    },
  });
  const key = createdKey(created, 'create incident');
  await index.set(payload.alertRef, 'incident', key);
  const property: TabibuProperty = {
    ref: payload.alertRef,
    type: 'incident',
    synthetic: e.synthetic,
    lastEventAt: e.occurredAt,
    history: [],
  };
  await putProperty(jira, key, 'tabibu', property, 'store tabibu property');
  await setPriority(jira, key, 'High');
  await reconcileSteps(jira, cfg, key, payload.alertRef, steps);
  return 'created';
}

export async function applyAlertCountChanged(
  jira: JiraClient,
  index: IncidentIndex,
  cfg: OutbreakConfig,
  e: Envelope<'alert.countChanged'>,
): Promise<'updated' | 'stale' | 'no-incident'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.alertRef);
  const found = await findIncidentByIndex(jira, index, cfg, e.payload.alertRef);
  if (!found) {
    return 'no-incident';
  }
  const current = await readProperty(jira, found.key, 'tabibu');
  const lastEventAt = storedLastEventAt(current);
  if (lastEventAt !== undefined && Date.parse(e.payload.at) < Date.parse(lastEventAt)) {
    return 'stale';
  }
  const stored = storedProperty(current);
  const property: Record<string, unknown> = stored
    ? { ...stored, lastEventAt: e.payload.at }
    : { ref: e.payload.alertRef, type: 'incident', synthetic: e.synthetic, lastEventAt: e.payload.at, history: [] };
  // Property before the comment, so a retry after a failed PUT does not
  // post the count comment twice.
  await putProperty(jira, found.key, 'tabibu', property, 'store tabibu property');
  await addComment(jira, found.key, `Cases this epi week: now ${e.payload.count}.`, 'comment count change');
  return 'updated';
}

export async function applyAlertDelivered(
  jira: JiraClient,
  index: IncidentIndex,
  cfg: OutbreakConfig,
  e: Envelope<'alert.delivered'>,
): Promise<'updated' | 'no-incident'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.alertRef);
  const found = await findIncidentByIndex(jira, index, cfg, e.payload.alertRef);
  if (!found) {
    return 'no-incident';
  }
  switch (e.payload.phase) {
    case 'Clinicians': {
      await addLabel(jira, found.key, 'delivered-clinicians', 'label incident delivered');
      const when = utcTimeOf(e.payload.at);
      await addComment(
        jira,
        found.key,
        when === undefined ? 'Delivered to clinicians.' : `Delivered to clinicians at ${when}.`,
        'comment delivery',
      );
      return 'updated';
    }
    case 'Patients': {
      await addLabel(jira, found.key, 'delivered-patients', 'label incident delivered');
      const when = utcTimeOf(e.payload.at);
      await addComment(
        jira,
        found.key,
        when === undefined ? 'Delivered to patients.' : `Delivered to patients at ${when}.`,
        'comment delivery',
      );
      return 'updated';
    }
    default: {
      const exhaustive: never = e.payload.phase;
      throw new Error(`unknown phase ${String(exhaustive)}`);
    }
  }
}

export async function applyAlertRetracted(
  jira: JiraClient,
  index: IncidentIndex,
  cfg: OutbreakConfig,
  e: Envelope<'alert.retracted'>,
): Promise<'retracted' | 'no-incident'> {
  requireProjectKey(cfg.projectKey);
  requireRef(e.payload.alertRef);
  const found = await findIncidentByIndex(jira, index, cfg, e.payload.alertRef);
  if (!found) {
    return 'no-incident';
  }
  await addLabel(jira, found.key, 'retracted', 'label incident retracted');
  const when = utcTimeOf(e.payload.at);
  await addComment(
    jira,
    found.key,
    when === undefined ? 'Retracted in Tabibu.' : `Retracted in Tabibu at ${when}.`,
    'comment retraction',
  );
  await moveToCategory(jira, found, 'done');
  return 'retracted';
}
