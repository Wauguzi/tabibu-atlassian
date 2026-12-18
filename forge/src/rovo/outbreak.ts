import { route, type JiraClient } from '../jira/client';
import type { ConfluenceClient } from '../confluence/client';
import { DEMO_LABEL } from '../contract';
import { IDSR_RESPONSE_STEPS } from '../data/checklist';
import { DRAFT_LABEL, MAX_CONTENT, draftBanner, draftTitle, plainTextToStorage } from './draft';

const OUTBREAK_LABEL = 'tabibu-outbreak';
const DEFAULT_SPACE_KEY = 'TABIBU';
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;
const SPACE_KEY = /^[A-Za-z0-9~]{1,255}$/;
const MAX_ALERT_TEXT = 4000;
const MAX_COMMENTS = 10;

export interface ActionPayload {
  [input: string]: unknown;
  context?: { jira?: { issueKey?: unknown } };
}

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

// The input wins; otherwise the work item the person is chatting from.
export function issueKeyOf(payload: ActionPayload): string | undefined {
  const raw = text(payload['issueKey']) ?? text(payload.context?.jira?.issueKey);
  const key = raw?.trim().toUpperCase();
  return key !== undefined && ISSUE_KEY.test(key) ? key : undefined;
}

export function adfToText(node: unknown): string {
  if (!isRecord(node)) {
    return '';
  }
  if (node['type'] === 'text') {
    return text(node['text']) ?? '';
  }
  const children = Array.isArray(node['content']) ? node['content'] : [];
  const inner = children.map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'blockquote'].includes(String(node['type'])) ? `${inner}\n` : inner;
}

async function readIncident(jira: JiraClient, key: string): Promise<Record<string, unknown> | string> {
  const res = await jira.call(
    'GET',
    route`/rest/api/3/issue/${key}?fields=summary,status,created,priority,labels,description,subtasks,comment`,
  );
  if (res.status === 404 || res.status === 403) {
    return `${key} was not found, or you cannot see it.`;
  }
  if (res.status >= 300) {
    return `Jira could not read ${key} (status ${res.status}).`;
  }
  const labels = field(res.body, 'fields', 'labels');
  if (!Array.isArray(labels) || !labels.includes(OUTBREAK_LABEL)) {
    return `${key} is not a Tabibu outbreak response.`;
  }
  return isRecord(res.body) ? res.body : `Jira returned an unreadable answer for ${key}.`;
}

function checklistOf(incident: Record<string, unknown>): { step: string; status: string; done: boolean }[] {
  const subtasks = field(incident, 'fields', 'subtasks');
  if (!Array.isArray(subtasks)) {
    return [];
  }
  return subtasks.map((task: unknown) => ({
    step: text(field(task, 'fields', 'summary')) ?? '',
    status: text(field(task, 'fields', 'status', 'name')) ?? '',
    done: field(task, 'fields', 'status', 'statusCategory', 'key') === 'done',
  }));
}

// Only the app's own comments: delivery and case-count updates mirrored from Tabibu.
function updatesOf(incident: Record<string, unknown>): { at: string; text: string }[] {
  const comments = field(incident, 'fields', 'comment', 'comments');
  if (!Array.isArray(comments)) {
    return [];
  }
  return comments
    .filter((comment: unknown) => field(comment, 'author', 'accountType') === 'app')
    .slice(-MAX_COMMENTS)
    .map((comment: unknown) => ({
      at: text(field(comment, 'created')) ?? '',
      text: adfToText(field(comment, 'body')).trim(),
    }));
}

async function listOpenIncidents(jira: JiraClient): Promise<string> {
  const res = await jira.call('POST', route`/rest/api/3/search/jql`, {
    jql: `labels = "${OUTBREAK_LABEL}" AND statusCategory != Done ORDER BY created DESC`,
    fields: ['summary', 'status', 'created'],
    maxResults: 10,
  });
  if (res.status >= 300) {
    return `Jira could not list outbreak responses (status ${res.status}).`;
  }
  const issues = field(res.body, 'issues');
  const open = Array.isArray(issues)
    ? issues.map((issue: unknown) => ({
        key: text(field(issue, 'key')) ?? '',
        summary: text(field(issue, 'fields', 'summary')) ?? '',
        status: text(field(issue, 'fields', 'status', 'name')) ?? '',
        created: text(field(issue, 'fields', 'created')) ?? '',
      }))
    : [];
  return JSON.stringify({ openResponses: open });
}

export async function getIncidentContext(jira: JiraClient, payload: ActionPayload): Promise<string> {
  const key = issueKeyOf(payload);
  if (key === undefined) {
    return listOpenIncidents(jira);
  }
  const incident = await readIncident(jira, key);
  if (typeof incident === 'string') {
    return incident;
  }
  const checklist = checklistOf(incident);
  return JSON.stringify({
    incident: {
      key,
      summary: text(field(incident, 'fields', 'summary')) ?? '',
      status: text(field(incident, 'fields', 'status', 'name')) ?? '',
      priority: text(field(incident, 'fields', 'priority', 'name')) ?? '',
      opened: text(field(incident, 'fields', 'created')) ?? '',
    },
    alert: adfToText(field(incident, 'fields', 'description')).trim().slice(0, MAX_ALERT_TEXT),
    checklist,
    stepsDone: checklist.filter((item) => item.done).length,
    stepsTotal: checklist.length,
    updates: updatesOf(incident),
  });
}

export function getIdsrGuidance(): string {
  return JSON.stringify({
    steps: IDSR_RESPONSE_STEPS.map((step, index) => ({
      order: index + 1,
      step: step.title,
      source: step.source.title,
      url: step.source.url,
    })),
  });
}

async function spaceIdOf(confluence: ConfluenceClient, spaceKey: string): Promise<string | undefined> {
  const res = await confluence.call('GET', route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`);
  if (res.status >= 300) {
    return undefined;
  }
  const results = field(res.body, 'results');
  const first: unknown = Array.isArray(results) ? results[0] : undefined;
  return text(field(first, 'id'));
}

export async function draftSituationReport(
  jira: JiraClient,
  confluence: ConfluenceClient,
  payload: ActionPayload,
): Promise<string> {
  const key = issueKeyOf(payload);
  const title = text(payload['title'])?.trim() ?? '';
  const content = text(payload['content'])?.trim() ?? '';
  if (key === undefined) {
    return 'Tell me which outbreak response this report is for (its work item key, for example TOUT-1).';
  }
  if (title.length === 0 || content.length === 0) {
    return 'A situation report needs a title and its text.';
  }
  if (content.length > MAX_CONTENT) {
    return `The report is too long (${content.length} characters; the limit is ${MAX_CONTENT}).`;
  }
  // Reading the incident first proves it is a Tabibu response the person can see.
  const incident = await readIncident(jira, key);
  if (typeof incident === 'string') {
    return incident;
  }
  const spaceKey = text(payload['spaceKey'])?.trim() || DEFAULT_SPACE_KEY;
  if (!SPACE_KEY.test(spaceKey)) {
    return `${spaceKey} is not a Confluence space key.`;
  }
  const spaceId = await spaceIdOf(confluence, spaceKey);
  if (spaceId === undefined) {
    return `There is no Confluence space with the key ${spaceKey} that you can see. Create one, or tell me which space to use.`;
  }
  // The demo flag comes from the work item, not the agent, so a demo report can never read as real.
  const labels = field(incident, 'fields', 'labels');
  const demo = Array.isArray(labels) && labels.includes(DEMO_LABEL);
  const created = await confluence.call('POST', route`/wiki/api/v2/pages`, {
    spaceId,
    status: 'draft',
    title: draftTitle(title),
    body: { representation: 'storage', value: draftBanner(`Tabibu Outbreaks ${key}`, demo) + plainTextToStorage(content) },
  });
  if (created.status >= 300) {
    return `Confluence could not save the draft (status ${created.status}).`;
  }
  const pageId = text(field(created.body, 'id'));
  if (pageId !== undefined) {
    // The banner and title already mark the draft; a missing label must not lose it.
    await confluence.call('POST', route`/wiki/rest/api/content/${pageId}/label`, [
      { prefix: 'global', name: DRAFT_LABEL },
      ...(demo ? [{ prefix: 'global', name: DEMO_LABEL }] : []),
    ]);
  }
  const base = text(field(created.body, '_links', 'base')) ?? '';
  const edit = text(field(created.body, '_links', 'editui')) ?? text(field(created.body, '_links', 'webui')) ?? '';
  return JSON.stringify({
    saved: 'draft',
    published: false,
    title: draftTitle(title),
    space: spaceKey,
    link: edit.length > 0 ? `${base}${edit}` : undefined,
    next: 'A person reviews the draft and publishes it from Confluence.',
  });
}
