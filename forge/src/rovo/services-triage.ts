import { route, type JiraClient } from '../jira/client';
import type { ServicesConfig } from '../jira/services';
import { issueKeyOf, type ActionPayload } from './outbreak';

const NOT_SET_UP = 'Tabibu is not set up on this site yet.';
const REQUEST_LABEL = 'tabibu-service';
const MAX_TEXT = 1000;
const MAX_REPLY = 2000;
// Fixed in code, ahead of anything the agent writes: the comment is internal, and a
// person, not the agent, replies to the patient.
const FIRST_LINE =
  'AI suggestion, drafted by Rovo. Not sent to the patient: a staff member checks it and writes the reply.';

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

function adfToText(node: unknown): string {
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

// A request summary is the category label followed by the request reference. Only the
// label may reach the agent; the reference never does.
function categoryOf(summary: string): string {
  return summary.split(' · ')[0] ?? summary;
}

function hasRequestLabel(body: unknown): boolean {
  const labels = field(body, 'fields', 'labels');
  return Array.isArray(labels) && labels.includes(REQUEST_LABEL);
}

// Reads the request and proves it is a Tabibu patient request the person can see. The
// comment field is never asked for, so no comment can reach the agent.
async function readRequest(jira: JiraClient, key: string): Promise<Record<string, unknown> | string> {
  const res = await jira.call(
    'GET',
    route`/rest/api/3/issue/${key}?fields=summary,status,created,labels,description,issuelinks`,
  );
  if (res.status === 404 || res.status === 403) {
    return `${key} was not found, or you cannot see it.`;
  }
  if (res.status >= 300) {
    return `Jira could not read ${key} (status ${res.status}).`;
  }
  if (!hasRequestLabel(res.body)) {
    return `${key} is not a Tabibu patient request.`;
  }
  return isRecord(res.body) ? res.body : `Jira returned an unreadable answer for ${key}.`;
}

async function listOpenRequests(jira: JiraClient, config: ServicesConfig): Promise<string> {
  const res = await jira.call('POST', route`/rest/api/3/search/jql`, {
    jql: `project = "${config.projectKey}" AND labels = "${REQUEST_LABEL}" AND statusCategory != Done ORDER BY created DESC`,
    fields: ['summary', 'status', 'created'],
    maxResults: 10,
  });
  if (res.status >= 300) {
    return `Jira could not list patient requests (status ${res.status}).`;
  }
  const issues = field(res.body, 'issues');
  const open = Array.isArray(issues)
    ? issues.map((issue: unknown) => ({
        key: text(field(issue, 'key')) ?? '',
        category: categoryOf(text(field(issue, 'fields', 'summary')) ?? ''),
        status: text(field(issue, 'fields', 'status', 'name')) ?? '',
        created: text(field(issue, 'fields', 'created')) ?? '',
      }))
    : [];
  return JSON.stringify({ openRequests: open });
}

// The linked lab item contributes its status and due date only: never its summary,
// description or comments.
async function readLabItem(
  jira: JiraClient,
  labKey: string,
): Promise<{ status: string; due: string } | null> {
  const res = await jira.call('GET', route`/rest/api/3/issue/${labKey}?fields=status,duedate`);
  if (res.status >= 300) {
    return null;
  }
  return {
    status: text(field(res.body, 'fields', 'status', 'name')) ?? '',
    due: text(field(res.body, 'fields', 'duedate')) ?? '',
  };
}

function labKeyOf(request: Record<string, unknown>, key: string): string | undefined {
  const links = field(request, 'fields', 'issuelinks');
  if (!Array.isArray(links)) {
    return undefined;
  }
  for (const link of links) {
    for (const side of ['outwardIssue', 'inwardIssue'] as const) {
      const candidate = text(field(link, side, 'key'));
      if (candidate !== undefined && candidate !== key) {
        return candidate;
      }
    }
  }
  return undefined;
}

export async function getRequestContext(
  jira: JiraClient,
  config: ServicesConfig | undefined,
  payload: ActionPayload,
): Promise<string> {
  if (!config) {
    return NOT_SET_UP;
  }
  const key = issueKeyOf(payload);
  if (key === undefined) {
    return listOpenRequests(jira, config);
  }
  const request = await readRequest(jira, key);
  if (typeof request === 'string') {
    return request;
  }
  const labKey = labKeyOf(request, key);
  const labItem = labKey === undefined ? null : await readLabItem(jira, labKey);
  return JSON.stringify({
    request: {
      key,
      category: categoryOf(text(field(request, 'fields', 'summary')) ?? ''),
      status: text(field(request, 'fields', 'status', 'name')) ?? '',
      created: text(field(request, 'fields', 'created')) ?? '',
      text: adfToText(field(request, 'fields', 'description')).trim().slice(0, MAX_TEXT),
    },
    labItem,
  });
}

export async function suggestReply(jira: JiraClient, payload: ActionPayload): Promise<string> {
  const key = issueKeyOf(payload);
  const reply = text(payload['reply'])?.trim() ?? '';
  if (key === undefined) {
    return 'Tell me which patient request this reply is for (its work item key, for example TSVC-1).';
  }
  if (reply.length === 0) {
    return 'A suggested reply needs its text.';
  }
  if (reply.length > MAX_REPLY) {
    return `The reply is too long (${reply.length} characters; the limit is ${MAX_REPLY}).`;
  }
  const request = await readRequest(jira, key);
  if (typeof request === 'string') {
    return request;
  }
  // public is fixed false here, never from the payload: the patient must never receive
  // anything the agent drafts. A staff member reads it and writes the public reply.
  const res = await jira.call('POST', route`/rest/servicedeskapi/request/${key}/comment`, {
    body: `${FIRST_LINE}\n\n${reply}`,
    public: false,
  });
  if (res.status >= 300) {
    return `Jira could not save the internal comment on ${key} (status ${res.status}).`;
  }
  return JSON.stringify({
    saved: 'internal-comment',
    public: false,
    next: 'A staff member reviews it and replies to the patient.',
  });
}
