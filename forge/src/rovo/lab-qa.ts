import { route, type JiraClient } from '../jira/client';
import type { ConfluenceClient } from '../confluence/client';
import { DEMO_LABEL } from '../contract';
import { nairobiDate, type LabConfig } from '../jira/lab';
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

function nairobiToday(now: Date): string {
  return nairobiDate.format(now);
}

function addDays(dateString: string, days: number): string {
  return new Date(Date.parse(dateString) + days * DAY_MS).toISOString().slice(0, 10);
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
  const asOf = nairobiToday(now);
  const todayMs = Date.parse(asOf);
  const dueLimit = addDays(asOf, withinDays);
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
    const diffDays = Number.isNaN(dueMs) ? undefined : Math.round((dueMs - todayMs) / DAY_MS);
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
  return JSON.stringify({
    asOf,
    withinDays,
    items,
    ...(items.length === 50 ? { note: 'showing the first 50' } : {}),
  });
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
  const month = payload['month'] === undefined ? nairobiToday(now).slice(0, 7) : parseMonth(payload['month']);
  if (month === undefined) {
    return 'Month must be in YYYY-MM format.';
  }
  const range = monthRange(month);
  // Both sides count by the month the comparison happened: disagreements
  // are the QA items (created at the comparison), agreements carry the
  // comparison time in their property history. Both sides walk every page:
  // the list in the answer stops at 100 items, the counts do not.
  const qaJql =
    `project = "${config.projectKey}" AND labels = "tabibu-qa" AND created >= "${range.from}" AND created < "${range.to}" ORDER BY created ASC`;
  const qaIssues: unknown[] = [];
  let qaNextPageToken: string | undefined;
  let qaCapped = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await jira.call('POST', route`/rest/api/3/search/jql`, {
      jql: qaJql,
      fields: ['summary', 'status', 'description', 'created'],
      maxResults: PAGE,
      ...(qaNextPageToken !== undefined ? { nextPageToken: qaNextPageToken } : {}),
    });
    if (res.status >= 300) {
      return `Jira could not read the lab project (status ${res.status}).`;
    }
    const list = field(res.body, 'issues');
    if (Array.isArray(list)) {
      qaIssues.push(...list);
    }
    qaNextPageToken = text(field(res.body, 'nextPageToken'));
    if (qaNextPageToken === undefined) {
      break;
    }
    if (page === MAX_PAGES - 1) {
      qaCapped = true;
    }
  }
  const byBand: Record<Band, number> = { Low: 0, Medium: 0, High: 0, 'Not stated': 0 };
  const allQaItems = qaIssues.map((issue: unknown) => {
    const band = bandOf(field(issue, 'fields', 'description'));
    byBand[band] += 1;
    return {
      key: text(field(issue, 'key')) ?? '',
      status: text(field(issue, 'fields', 'status', 'name')) ?? '',
      band,
    };
  });
  const qaItems = allQaItems.slice(0, PAGE);
  const disagreed = qaIssues.length;
  const agreedResult = await countAgreedInMonth(jira, config, month);
  if (typeof agreedResult === 'string') {
    return agreedResult;
  }
  const agreed = agreedResult.count;
  const notes: string[] = [];
  if (disagreed > qaItems.length) {
    notes.push(`showing the first ${PAGE} QA items`);
  }
  if (qaCapped) {
    notes.push(`disagreement count stops at ${PAGE * MAX_PAGES} QA items`);
  }
  if (agreedResult.capped) {
    notes.push(`agreement count stops at ${PAGE * MAX_PAGES} lab cases`);
  }
  // A capped count is a floor, so a rate from it could be wrong either way.
  const capped = qaCapped || agreedResult.capped;
  if (capped) {
    notes.push('no rate, as a count is incomplete');
  }
  const compared = agreed + disagreed;
  return JSON.stringify({
    month,
    compared,
    agreed,
    disagreed,
    agreementRate: compared === 0 || capped ? null : Math.round((agreed / compared) * 1000) / 10,
    byBand,
    qaItems,
    ...(notes.length > 0 ? { note: notes.join('; ') } : {}),
  });
}

function nairobiMonthOf(iso: string): string | undefined {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : nairobiDate.format(new Date(ms)).slice(0, 7);
}

async function comparisonMonthOf(jira: JiraClient, key: string, created: string): Promise<string> {
  const fallback = nairobiMonthOf(created) ?? created.slice(0, 7);
  const res = await jira.call('GET', route`/rest/api/3/issue/${key}/properties/tabibu`);
  if (res.status >= 300) {
    return fallback;
  }
  const history: unknown = field(res.body, 'value', 'history');
  if (!Array.isArray(history)) {
    return fallback;
  }
  for (const entry of history) {
    if (field(entry, 'stage') === 'ReportSigned') {
      const at = text(field(entry, 'at'));
      const month = at !== undefined ? nairobiMonthOf(at) : undefined;
      return month !== undefined && MONTH_PATTERN.test(month) ? month : fallback;
    }
  }
  return fallback;
}

// Agreements are counted from the lab items carrying the preread-agreed
// label, by their comparison month, not the month the case was created.
// `capped` means the page walk ran out before the results did.
async function countAgreedInMonth(
  jira: JiraClient,
  config: LabConfig,
  month: string,
): Promise<{ count: number; capped: boolean } | string> {
  const jql = `project = "${config.projectKey}" AND labels = "preread-agreed"`;
  let agreed = 0;
  let nextPageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await jira.call('POST', route`/rest/api/3/search/jql`, {
      jql,
      fields: ['created'],
      maxResults: PAGE,
      ...(nextPageToken !== undefined ? { nextPageToken } : {}),
    });
    if (res.status >= 300) {
      return `Jira could not read the lab project (status ${res.status}).`;
    }
    const issues = field(res.body, 'issues');
    const list = Array.isArray(issues) ? issues : [];
    for (const issue of list) {
      const key = text(field(issue, 'key'));
      const created = text(field(issue, 'fields', 'created')) ?? '';
      if (key !== undefined && (await comparisonMonthOf(jira, key, created)) === month) {
        agreed += 1;
      }
    }
    nextPageToken = text(field(res.body, 'nextPageToken'));
    if (nextPageToken === undefined) {
      return { count: agreed, capped: false };
    }
  }
  return { count: agreed, capped: true };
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
