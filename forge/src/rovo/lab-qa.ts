import { route, type JiraClient } from '../jira/client';
import type { ConfluenceClient } from '../confluence/client';
import { DEMO_LABEL } from '../contract';
import type { LabConfig } from '../jira/lab';
import { MAX_CONTENT, saveDraftPage } from './draft';
import type { ActionPayload } from './outbreak';

const NOT_SET_UP = 'Tabibu is not set up on this site yet.';
const DEFAULT_SPACE_KEY = 'TABIBU';
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_MS = 86400000;

type Band = 'Low' | 'Medium' | 'High' | 'Not stated';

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

function parseWithinDays(value: unknown): number | undefined {
  if (value === undefined) {
    return 2;
  }
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 14 ? parsed : undefined;
}

function parseMonth(value: unknown): string | undefined {
  const month = typeof value === 'string' ? value.trim() : undefined;
  return month !== undefined && MONTH_PATTERN.test(month) ? month : undefined;
}

function startOfUtcDay(timeMs: number): number {
  const date = new Date(timeMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function utcDateString(timeMs: number): string {
  return new Date(timeMs).toISOString().slice(0, 10);
}

function monthRange(month: string): { from: string; to: string } {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const nextYear = monthNumber === 12 ? year + 1 : year;
  const nextMonth = monthNumber === 12 ? 1 : monthNumber + 1;
  return {
    from: `${month}-01`,
    to: `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`,
  };
}

interface SearchResult {
  issues: unknown[];
}

const PAGE = 100;
const MAX_PAGES = 20;

async function searchLab(
  jira: JiraClient,
  jql: string,
  fields: string[],
  maxResults: number,
): Promise<SearchResult | string> {
  const res = await jira.call('POST', route`/rest/api/3/search/jql`, { jql, fields, maxResults });
  if (res.status >= 300) {
    return `Jira could not read the lab project (status ${res.status}).`;
  }
  const issues = field(res.body, 'issues');
  return { issues: Array.isArray(issues) ? issues : [] };
}

// The search endpoint returns no total, so a count walks every page rather than trust one page.
async function countLab(jira: JiraClient, jql: string): Promise<number | string> {
  let count = 0;
  let nextPageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await jira.call('POST', route`/rest/api/3/search/jql`, {
      jql,
      fields: ['id'],
      maxResults: PAGE,
      ...(nextPageToken !== undefined ? { nextPageToken } : {}),
    });
    if (res.status >= 300) {
      return `Jira could not read the lab project (status ${res.status}).`;
    }
    const issues = field(res.body, 'issues');
    count += Array.isArray(issues) ? issues.length : 0;
    nextPageToken = text(field(res.body, 'nextPageToken'));
    if (nextPageToken === undefined) {
      return count;
    }
  }
  return `There are more than ${PAGE * MAX_PAGES} lab cases in that month to count here.`;
}

function days(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

export async function listTurnaroundRisk(
  jira: JiraClient,
  config: LabConfig | undefined,
  payload: ActionPayload,
  now: Date,
): Promise<string> {
  if (!config) {
    return NOT_SET_UP;
  }
  const withinDays = parseWithinDays(payload['withinDays']);
  if (withinDays === undefined) {
    return 'withinDays must be a whole number between 0 and 14.';
  }
  const todayMs = startOfUtcDay(now.getTime());
  const asOf = utcDateString(todayMs);
  const dueLimit = utcDateString(todayMs + withinDays * DAY_MS);
  const jql =
    `project = "${config.projectKey}" AND labels = "tabibu" AND labels != "tabibu-qa" ` +
    `AND statusCategory != Done AND duedate <= "${dueLimit}" ORDER BY duedate ASC`;
  const result = await searchLab(jira, jql, ['summary', 'status', 'duedate', 'labels'], 50);
  if (typeof result === 'string') {
    return result;
  }
  const items = result.issues.map((issue: unknown) => {
    const summary = text(field(issue, 'fields', 'summary')) ?? '';
    const due = text(field(issue, 'fields', 'duedate')) ?? '';
    const dueMs = Date.parse(due);
    const diffDays = Number.isNaN(dueMs) ? undefined : Math.round((startOfUtcDay(dueMs) - todayMs) / DAY_MS);
    const risk =
      diffDays === undefined ? '' : diffDays < 0 ? `overdue by ${days(-diffDays)}` : diffDays === 0 ? 'due today' : `due in ${days(diffDays)}`;
    return {
      key: text(field(issue, 'key')) ?? '',
      test: summary.split(' · ')[0] ?? summary,
      status: text(field(issue, 'fields', 'status', 'name')) ?? '',
      due,
      risk,
    };
  });
  return JSON.stringify({ asOf, withinDays, items });
}

function bandOf(description: unknown): Band {
  const match = /a (Low|Medium|High)-confidence pre-read/.exec(adfToText(description));
  const band = match?.[1];
  return band === 'Low' || band === 'Medium' || band === 'High' ? band : 'Not stated';
}

export async function summariseAgreement(
  jira: JiraClient,
  config: LabConfig | undefined,
  payload: ActionPayload,
  now: Date,
): Promise<string> {
  if (!config) {
    return NOT_SET_UP;
  }
  const month = payload['month'] === undefined ? utcDateString(now.getTime()).slice(0, 7) : parseMonth(payload['month']);
  if (month === undefined) {
    return 'Month must be in YYYY-MM format.';
  }
  const range = monthRange(month);
  const agreed = await countLab(
    jira,
    `project = "${config.projectKey}" AND labels = "preread-agreed" AND created >= "${range.from}" AND created < "${range.to}"`,
  );
  if (typeof agreed === 'string') {
    return agreed;
  }
  const disagreed = await countLab(
    jira,
    `project = "${config.projectKey}" AND labels = "preread-disagreed" AND created >= "${range.from}" AND created < "${range.to}"`,
  );
  if (typeof disagreed === 'string') {
    return disagreed;
  }
  const qaResult = await searchLab(
    jira,
    `project = "${config.projectKey}" AND labels = "tabibu-qa" AND created >= "${range.from}" AND created < "${range.to}" ORDER BY created ASC`,
    ['summary', 'status', 'description', 'created'],
    100,
  );
  if (typeof qaResult === 'string') {
    return qaResult;
  }
  const byBand: Record<Band, number> = { Low: 0, Medium: 0, High: 0, 'Not stated': 0 };
  const qaItems = qaResult.issues.map((issue: unknown) => {
    const band = bandOf(field(issue, 'fields', 'description'));
    byBand[band] += 1;
    return {
      key: text(field(issue, 'key')) ?? '',
      status: text(field(issue, 'fields', 'status', 'name')) ?? '',
      band,
    };
  });
  const compared = agreed + disagreed;
  return JSON.stringify({
    month,
    compared,
    agreed,
    disagreed,
    agreementRate: compared === 0 ? null : Math.round((agreed / compared) * 1000) / 10,
    byBand,
    qaItems,
  });
}

export async function draftQaReview(
  jira: JiraClient,
  confluence: ConfluenceClient,
  config: LabConfig | undefined,
  payload: ActionPayload,
): Promise<string> {
  if (!config) {
    return NOT_SET_UP;
  }
  const month = parseMonth(payload['month']);
  if (month === undefined) {
    return 'Tell me which month the QA review is for (YYYY-MM).';
  }
  const title = text(payload['title'])?.trim() ?? '';
  const content = text(payload['content'])?.trim() ?? '';
  if (title.length === 0 || content.length === 0) {
    return 'A QA review needs a title and its text.';
  }
  if (content.length > MAX_CONTENT) {
    return `The QA review is too long (${content.length} characters; the limit is ${MAX_CONTENT}).`;
  }
  const spaceKey = text(payload['spaceKey'])?.trim() || DEFAULT_SPACE_KEY;
  const range = monthRange(month);
  const demoResult = await searchLab(
    jira,
    `project = "${config.projectKey}" AND labels = "${DEMO_LABEL}" AND created >= "${range.from}" AND created < "${range.to}"`,
    ['summary'],
    1,
  );
  if (typeof demoResult === 'string') {
    return demoResult;
  }
  const demo = demoResult.issues.length > 0;
  return saveDraftPage(confluence, { spaceKey, title, content, source: `Tabibu Lab, ${month}`, demo });
}
