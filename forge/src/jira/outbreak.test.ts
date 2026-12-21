import assert from 'node:assert/strict';

import type { Envelope } from '../contract';
import { IDSR_RESPONSE_STEPS } from '../data/checklist';
import { onIssueUpdated } from '../events/write-back';
import { JiraError, type JiraClient, type JiraResponse, type Route } from './client';
import {
  applyAlertApproved,
  applyAlertCountChanged,
  applyAlertDelivered,
  applyAlertRetracted,
  preferredTransition,
  type ChecklistStep,
  type IncidentIndex,
} from './outbreak';

const ALERT_REF = 'alert_0123456789abcdef';
const CFG = { projectKey: 'OUT', issueType: 'Incident', subtaskType: 'Subtask' };

const STEPS: readonly ChecklistStep[] = [
  { key: 'step-one', title: 'First fake step', source: { title: 'Example source one', url: 'https://example.com/one' } },
  { key: 'step-two', title: 'Second fake step', source: { title: 'Example source two', url: 'https://example.com/two' } },
  {
    key: 'step-three',
    title: 'Third fake step',
    source: { title: 'Example source three', url: 'https://example.com/three' },
  },
];

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

interface StoredIssue {
  key: string;
  summary: string | undefined;
  parentKey: string | undefined;
  statusCategory: string;
  properties: Record<string, Record<string, unknown> | undefined>;
  labels: string[];
}

interface FakeTransition {
  id: string;
  toCategory: string;
  toName?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneRecord(value: unknown): Record<string, unknown> {
  assert.ok(isRecord(value));
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, field: string): string {
  const value: unknown = record[field];
  assert.equal(typeof value, 'string', field);
  return value as string;
}

// A small in-memory Jira: searches match on the stored tabibu property, as the real JQL does.
class FakeJira implements JiraClient {
  calls: RecordedCall[] = [];
  issues: StoredIssue[] = [];
  transitions: FakeTransition[] = [
    { id: 'new-id', toCategory: 'new' },
    { id: 'ind-id', toCategory: 'indeterminate' },
    { id: 'done-id', toCategory: 'done' },
  ];
  failCreateSummary: string | undefined = undefined;
  failPriorityWith400 = false;
  failOnce: ((method: string, path: string, body: unknown) => boolean) | undefined = undefined;
  private seq = 100;

  seedIncident(
    ref: string,
    options: { statusCategory?: string; lastEventAt?: string; key?: string } = {},
  ): StoredIssue {
    const issue: StoredIssue = {
      key: options.key ?? 'OUT-1',
      summary: 'Example disease · Example County · 2026-W51',
      parentKey: undefined,
      statusCategory: options.statusCategory ?? 'new',
      properties: {
        tabibu: {
          ref,
          type: 'incident',
          synthetic: true,
          lastEventAt: options.lastEventAt ?? '2026-12-10T08:00:00.000Z',
          history: [],
        },
      },
      labels: ['tabibu'],
    };
    this.issues.push(issue);
    return issue;
  }

  async call(method: 'GET' | 'POST' | 'PUT', path: Route, body?: unknown): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body });
    const target = path.value;
    if (this.failOnce !== undefined && this.failOnce(method, target, body)) {
      this.failOnce = undefined;
      return { status: 500, body: { errorMessages: ['injected failure'] } };
    }
    if (method === 'POST' && target === '/rest/api/3/search/jql') {
      return this.search(body);
    }
    if (method === 'POST' && target === '/rest/api/3/issue') {
      return this.create(body);
    }
    if (method === 'POST' && /^\/rest\/api\/3\/issue\/[^/]+\/comment$/.test(target)) {
      return { status: 201, body: { id: 'comment-1' } };
    }
    const indexedPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=status$/.exec(target);
    if (indexedPath && method === 'GET') {
      const issue = this.issues.find((candidate) => candidate.key === indexedPath[1]);
      if (!issue) {
        return { status: 404, body: { errorMessages: ['no such issue'] } };
      }
      return {
        status: 200,
        body: { key: issue.key, fields: { status: { statusCategory: { key: issue.statusCategory } } } },
      };
    }
    const subtasksPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=subtasks$/.exec(target);
    if (subtasksPath && method === 'GET') {
      const parent = this.issues.find((candidate) => candidate.key === subtasksPath[1]);
      if (!parent) {
        return { status: 404, body: { errorMessages: ['no such issue'] } };
      }
      return {
        status: 200,
        body: {
          key: parent.key,
          fields: {
            subtasks: this.issues
              .filter((issue) => issue.parentKey === parent.key)
              .map((issue) => ({ key: issue.key, fields: { summary: issue.summary } })),
          },
        },
      };
    }
    const parentPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=parent,status$/.exec(target);
    if (parentPath && method === 'GET') {
      const issue = this.mustIssue(parentPath[1]);
      return {
        status: 200,
        body: {
          key: issue.key,
          fields: {
            parent: issue.parentKey === undefined ? undefined : { key: issue.parentKey },
            status: { statusCategory: { key: issue.statusCategory } },
          },
        },
      };
    }
    const propertyPath = /^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/.exec(target);
    if (propertyPath) {
      const issue = this.mustIssue(propertyPath[1]);
      const name = propertyPath[2] as string;
      if (method === 'PUT') {
        issue.properties[name] = cloneRecord(body);
        return { status: 200, body: {} };
      }
      const stored = issue.properties[name];
      return stored
        ? { status: 200, body: { key: name, value: stored } }
        : { status: 404, body: { errorMessages: ['no property'] } };
    }
    const transitionsPath = /^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(target);
    if (transitionsPath) {
      const issue = this.mustIssue(transitionsPath[1]);
      if (method === 'GET') {
        return {
          status: 200,
          body: {
            transitions: this.transitions.map((t) => ({ id: t.id, to: { name: t.toName, statusCategory: { key: t.toCategory } } })),
          },
        };
      }
      const wanted = isRecord(body) && isRecord(body['transition']) ? body['transition']['id'] : undefined;
      const found = this.transitions.find((t) => t.id === wanted);
      if (found) {
        issue.statusCategory = found.toCategory;
      }
      return { status: 204, body: null };
    }
    const issuePath = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(target);
    if (issuePath && method === 'PUT') {
      const issue = this.mustIssue(issuePath[1]);
      if (this.failPriorityWith400 && isRecord(body) && isRecord(body['fields']) && 'priority' in body['fields']) {
        return { status: 400, body: { errorMessages: ['no such priority'] } };
      }
      if (isRecord(body) && isRecord(body['update']) && Array.isArray(body['update']['labels'])) {
        for (const entry of body['update']['labels']) {
          if (isRecord(entry) && typeof entry['add'] === 'string') {
            issue.labels.push(entry['add']);
          }
        }
      }
      return { status: 204, body: null };
    }
    throw new Error(`unexpected call ${method} ${target}`);
  }

  private mustIssue(key: string | undefined): StoredIssue {
    const issue = this.issues.find((candidate) => candidate.key === key);
    assert.ok(issue, `unknown issue ${String(key)}`);
    return issue;
  }

  private search(body: unknown): JiraResponse {
    assert.ok(isRecord(body));
    const jql = stringField(body, 'jql');
    const ref = /issue\.property\[tabibu\]\.ref = "([^"]*)"/.exec(jql)?.[1];
    const type = /issue\.property\[tabibu\]\.type = "([^"]*)"/.exec(jql)?.[1];
    const issues = this.issues
      .filter((issue) => {
        const property = issue.properties['tabibu'];
        if (!isRecord(property) || property['ref'] !== ref) {
          return false;
        }
        return type === undefined || property['type'] === type;
      })
      .map((issue) => ({
        key: issue.key,
        summary: issue.summary,
        status: { statusCategory: { key: issue.statusCategory } },
      }));
    return { status: 200, body: { issues } };
  }

  private create(body: unknown): JiraResponse {
    assert.ok(isRecord(body));
    const fields: unknown = body['fields'];
    assert.ok(isRecord(fields));
    if (this.failCreateSummary !== undefined && fields['summary'] === this.failCreateSummary) {
      this.failCreateSummary = undefined;
      return { status: 500, body: { errorMessages: ['create failed'] } };
    }
    const project: unknown = fields['project'];
    const projectKey = isRecord(project) && typeof project['key'] === 'string' ? project['key'] : 'OUT';
    this.seq += 1;
    const key = `${projectKey}-${this.seq}`;
    const labels: unknown = fields['labels'];
    const parent: unknown = fields['parent'];
    this.issues.push({
      key,
      summary: typeof fields['summary'] === 'string' ? fields['summary'] : undefined,
      parentKey: isRecord(parent) && typeof parent['key'] === 'string' ? parent['key'] : undefined,
      statusCategory: 'new',
      properties: {},
      labels: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === 'string') : [],
    });
    return { status: 201, body: { id: String(this.seq), key } };
  }
}

class FakeIndex implements IncidentIndex {
  gets = 0;
  private entries = new Map<string, string>();

  constructor(initial: [string, string][] = []) {
    for (const [ref, key] of initial) {
      this.entries.set(ref, key);
    }
  }

  async get(ref: string, type: 'incident'): Promise<string | undefined> {
    this.gets += 1;
    assert.equal(type, 'incident');
    return this.entries.get(ref);
  }

  async set(ref: string, type: 'incident', key: string): Promise<void> {
    assert.equal(type, 'incident');
    this.entries.set(ref, key);
  }
}

function bodyRecord(call: RecordedCall): Record<string, unknown> {
  assert.ok(isRecord(call.body), `${call.method} ${call.path} has no object body`);
  return call.body;
}

function fieldsOf(call: RecordedCall): Record<string, unknown> {
  const fields: unknown = bodyRecord(call)['fields'];
  assert.ok(isRecord(fields), `${call.method} ${call.path} has no fields`);
  return fields;
}

function docNodes(doc: unknown): Record<string, unknown>[] {
  assert.ok(isRecord(doc));
  const content: unknown = doc['content'];
  assert.ok(Array.isArray(content));
  return content.filter((node): node is Record<string, unknown> => isRecord(node));
}

function nodeText(node: Record<string, unknown>): string {
  const content: unknown = node['content'];
  assert.ok(Array.isArray(content) && content.length > 0);
  const first: unknown = content[0];
  assert.ok(isRecord(first));
  return stringField(first, 'text');
}

function linkOf(node: Record<string, unknown>): { text: string; href: string } {
  const content: unknown = node['content'];
  assert.ok(Array.isArray(content) && content.length > 0);
  const first: unknown = content[0];
  assert.ok(isRecord(first));
  const marks: unknown = first['marks'];
  assert.ok(Array.isArray(marks) && marks.length > 0);
  const mark: unknown = marks[0];
  assert.ok(isRecord(mark));
  const attrs: unknown = mark['attrs'];
  assert.ok(isRecord(attrs));
  return { text: stringField(first, 'text'), href: stringField(attrs, 'href') };
}

function bulletLinks(bulletList: Record<string, unknown>): { text: string; href: string }[] {
  const content: unknown = bulletList['content'];
  assert.ok(Array.isArray(content));
  return content.map((item) => {
    assert.ok(isRecord(item));
    const inner: unknown = item['content'];
    assert.ok(Array.isArray(inner) && inner.length > 0);
    const paragraph: unknown = inner[0];
    assert.ok(isRecord(paragraph));
    return linkOf(paragraph);
  });
}

function commentText(call: RecordedCall): string {
  const nodes = docNodes(bodyRecord(call)['body']);
  assert.equal(nodes.length, 1);
  return nodeText(nodes[0] as Record<string, unknown>);
}

function assertBodyHygiene(fake: FakeJira, e: { eventId: string; facilityRef: string }): void {
  for (const call of fake.calls) {
    if (call.body === undefined) {
      continue;
    }
    const text = JSON.stringify(call.body);
    for (const forbidden of [e.eventId, e.facilityRef, 'disease_example_col', '47']) {
      assert.ok(!text.includes(forbidden), `${call.method} ${call.path} leaked ${forbidden}`);
    }
  }
}

function approvedEvent(
  overrides: { payload?: Partial<Envelope<'alert.approved'>['payload']>; synthetic?: boolean } = {},
): Envelope<'alert.approved'> {
  return {
    v: 1,
    eventId: 'evt_alert_1',
    type: 'alert.approved',
    occurredAt: '2026-12-10T08:00:00.000Z',
    facilityRef: 'fac_0123456789abcdef',
    synthetic: overrides.synthetic ?? true,
    source: 'demo-county',
    payload: {
      alertRef: ALERT_REF,
      disease: { id: 'disease_example_col', name: 'Example disease' },
      county: { id: 47, name: 'Example County' },
      epiWeek: '2026-W51',
      count: 12,
      audience: 'Clinicians',
      approvedText: {
        en: 'Approved clinician brief in English.',
        sw: 'Habari Kiswahili wagonjwa.',
      },
      guidance: [
        { title: 'Example guidance', url: 'https://example.com/guidance' },
        { title: 'Insecure guidance', url: 'http://example.com/insecure' },
      ],
      ...overrides.payload,
    },
  };
}

function countEvent(count: number, at: string): Envelope<'alert.countChanged'> {
  return {
    v: 1,
    eventId: 'evt_alert_2',
    type: 'alert.countChanged',
    occurredAt: at,
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: { alertRef: ALERT_REF, count, at },
  };
}

function deliveredEvent(phase: 'Clinicians' | 'Patients', at: string): Envelope<'alert.delivered'> {
  return {
    v: 1,
    eventId: 'evt_alert_3',
    type: 'alert.delivered',
    occurredAt: at,
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: { alertRef: ALERT_REF, phase, at },
  };
}

function retractedEvent(at: string): Envelope<'alert.retracted'> {
  return {
    v: 1,
    eventId: 'evt_alert_4',
    type: 'alert.retracted',
    occurredAt: at,
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: { alertRef: ALERT_REF, at },
  };
}

describe('preferredTransition', () => {
  it('picks Resolved over an earlier Canceled for done, and Done case-insensitively', () => {
    const transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'Resolved' },
    ];
    assert.equal(preferredTransition(transitions, 'done')?.id, 'resolved-id');
    assert.equal(
      preferredTransition([{ id: 'done-id', toCategory: 'done', toName: 'DONE' }], 'done')?.id,
      'done-id',
    );
  });

  it('picks In Progress over another indeterminate status', () => {
    const transitions = [
      { id: 'wait-id', toCategory: 'indeterminate', toName: 'Waiting' },
      { id: 'progress-id', toCategory: 'indeterminate', toName: 'in progress' },
    ];
    assert.equal(preferredTransition(transitions, 'indeterminate')?.id, 'progress-id');
  });

  it('picks To Do or Open for new, and falls back to the first in category', () => {
    const transitions = [
      { id: 'triage-id', toCategory: 'new', toName: 'Triaged' },
      { id: 'todo-id', toCategory: 'new', toName: 'To Do' },
    ];
    assert.equal(preferredTransition(transitions, 'new')?.id, 'todo-id');
    const fallback = [
      { id: 'first-id', toCategory: 'new', toName: 'Triaged' },
      { id: 'second-id', toCategory: 'new', toName: 'Intake' },
    ];
    assert.equal(preferredTransition(fallback, 'new')?.id, 'first-id');
    assert.equal(preferredTransition(fallback, 'done'), undefined);
  });
});

describe('applyAlertApproved', () => {
  it('creates one incident with exact summary, labels and description order, then three sub-tasks in order', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = approvedEvent();
    assert.equal(await applyAlertApproved(fake, index, CFG, STEPS, e), 'created');
    assert.equal(await index.get(ALERT_REF, 'incident'), 'OUT-101');
    const creates = fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.equal(creates.length, 4);
    const fields = fieldsOf(creates[0] as RecordedCall);
    assert.deepEqual(fields['project'], { key: 'OUT' });
    assert.deepEqual(fields['issuetype'], { name: 'Incident' });
    assert.equal(fields['summary'], 'Example disease · Example County · 2026-W51');
    assert.deepEqual(fields['labels'], ['tabibu', 'tabibu-outbreak', 'tabibu-demo']);
    const nodes = docNodes(fields['description']);
    assert.deepEqual(
      nodes.map((node) => node['type']),
      ['heading', 'paragraph', 'heading', 'paragraph', 'paragraph', 'heading', 'bulletList'],
    );
    assert.deepEqual(nodes.slice(0, 6).map((node) => nodeText(node)), [
      'Approved alert (clinicians)',
      'Approved clinician brief in English.',
      'Kiswahili',
      'Habari Kiswahili wagonjwa.',
      'Cases this epi week: 12',
      'Guidance',
    ]);
    assert.deepEqual(bulletLinks(nodes[6] as Record<string, unknown>), [
      { text: 'Example guidance', href: 'https://example.com/guidance' },
    ]);
    const incidentProperty = fake.calls.find(
      (call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/OUT-101/properties/tabibu',
    );
    assert.ok(incidentProperty);
    assert.deepEqual(bodyRecord(incidentProperty), {
      ref: ALERT_REF,
      type: 'incident',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });
    const priorityPuts = fake.calls.filter(
      (call) => call.method === 'PUT' && JSON.stringify(call.body).includes('"priority"'),
    );
    assert.equal(priorityPuts.length, 1);
    assert.deepEqual(bodyRecord(priorityPuts[0] as RecordedCall), { fields: { priority: { name: 'High' } } });
    assert.equal((priorityPuts[0] as RecordedCall).path, '/rest/api/3/issue/OUT-101');
    const subCreates = creates.slice(1);
    assert.deepEqual(
      subCreates.map((call) => fieldsOf(call)['summary']),
      ['First fake step', 'Second fake step', 'Third fake step'],
    );
    for (const [i, call] of subCreates.entries()) {
      const subFields = fieldsOf(call);
      assert.deepEqual(subFields['issuetype'], { name: 'Subtask' });
      assert.deepEqual(subFields['parent'], { key: 'OUT-101' });
      const subNodes = docNodes(subFields['description']);
      assert.equal(subNodes.length, 1);
      const paragraph = subNodes[0] as Record<string, unknown>;
      const content: unknown = paragraph['content'];
      assert.ok(Array.isArray(content) && content.length === 2);
      const lead: unknown = content[0];
      const linkNode: unknown = content[1];
      assert.ok(isRecord(lead) && isRecord(linkNode));
      assert.equal(stringField(lead, 'text'), 'Source: ');
      assert.deepEqual(linkOf({ content: [linkNode] }), {
        text: (STEPS[i] as ChecklistStep).source.title,
        href: (STEPS[i] as ChecklistStep).source.url,
      });
      const subKey = `OUT-${102 + i}`;
      const stepProperty = fake.calls.find(
        (candidate) => candidate.method === 'PUT' && candidate.path === `/rest/api/3/issue/${subKey}/properties/tabibu-step`,
      );
      assert.ok(stepProperty);
      assert.deepEqual(bodyRecord(stepProperty), {
        alertRef: ALERT_REF,
        stepKey: (STEPS[i] as ChecklistStep).key,
      });
    }
    const propertyPutAt = fake.calls.findIndex(
      (call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/OUT-101/properties/tabibu',
    );
    const firstSubtaskAt = fake.calls.findIndex(
      (call) => call.method === 'POST' && call.path === '/rest/api/3/issue' && fieldsOf(call)['summary'] === 'First fake step',
    );
    assert.ok(propertyPutAt >= 0 && firstSubtaskAt > propertyPutAt);
    assertBodyHygiene(fake, e);
  });

  it('still returns created when the priority PUT answers 400', async () => {
    const fake = new FakeJira();
    fake.failPriorityWith400 = true;
    const e = approvedEvent();
    assert.equal(await applyAlertApproved(fake, new FakeIndex(), CFG, STEPS, e), 'created');
    assert.equal(fake.issues.filter((issue) => issue.parentKey === 'OUT-101').length, 3);
    assertBodyHygiene(fake, e);
  });

  it('creates nothing on a repeat approved alert found through the index', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = approvedEvent();
    assert.equal(await applyAlertApproved(fake, index, CFG, STEPS, e), 'created');
    const before = fake.calls.length;
    assert.equal(await applyAlertApproved(fake, index, CFG, STEPS, e), 'exists');
    const repeatCalls = fake.calls.slice(before);
    assert.deepEqual(
      repeatCalls.map((call) => `${call.method} ${call.path}`),
      [
        'GET /rest/api/3/issue/OUT-101?fields=status',
        'GET /rest/api/3/issue/OUT-101/properties/tabibu',
        'GET /rest/api/3/issue/OUT-101?fields=subtasks',
        'GET /rest/api/3/issue/OUT-102/properties/tabibu-step',
        'GET /rest/api/3/issue/OUT-103/properties/tabibu-step',
        'GET /rest/api/3/issue/OUT-104/properties/tabibu-step',
      ],
    );
    assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue').length, 4);
    assertBodyHygiene(fake, e);
  });

  it('repairs the incident property on a retry after the first PUT failed, and write-back then sends for every step', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = approvedEvent();
    const steps = IDSR_RESPONSE_STEPS.slice(0, 3);
    fake.failOnce = (method, path) =>
      method === 'PUT' && path === '/rest/api/3/issue/OUT-101/properties/tabibu';
    await assert.rejects(applyAlertApproved(fake, index, CFG, steps, e), JiraError);
    assert.equal(fake.issues[0]?.properties['tabibu'], undefined);

    assert.equal(await applyAlertApproved(fake, index, CFG, steps, e), 'repaired');
    assert.deepEqual(fake.issues[0]?.properties['tabibu'], {
      ref: ALERT_REF,
      type: 'incident',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });

    const sent: string[] = [];
    const logs: string[] = [];
    for (const sub of fake.issues.filter((issue) => issue.parentKey === 'OUT-101')) {
      await onIssueUpdated(
        { issue: { key: sub.key }, changelog: { items: [{ field: 'status' }] } },
        {
          jira: fake,
          send: async (body) => {
            sent.push(body);
            return 200;
          },
          now: () => new Date(),
          log: (line) => logs.push(line),
          outbreakProjectKey: async () => 'OUT',
        },
      );
    }
    assert.equal(sent.length, 3);
    assert.ok(logs.every((line) => line.endsWith('sent (status 200)')));
  });

  it('re-puts a step property whose first PUT failed, without recreating the step', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = approvedEvent();
    fake.failOnce = (method, path, body) =>
      method === 'PUT' &&
      path.endsWith('/properties/tabibu-step') &&
      isRecord(body) &&
      body['stepKey'] === 'step-two';
    await assert.rejects(applyAlertApproved(fake, index, CFG, STEPS, e), JiraError);

    assert.equal(await applyAlertApproved(fake, index, CFG, STEPS, e), 'repaired');
    const subs = fake.issues.filter((issue) => issue.parentKey === 'OUT-101');
    assert.equal(subs.length, 3);
    for (const [i, sub] of subs.entries()) {
      assert.deepEqual(sub.properties['tabibu-step'], {
        alertRef: ALERT_REF,
        stepKey: (STEPS[i] as ChecklistStep).key,
      });
    }
  });

  it('skips a non-https guidance URL', async () => {
    const fake = new FakeJira();
    const e = approvedEvent({
      payload: {
        guidance: [
          { title: 'Insecure guidance', url: 'http://example.com/insecure' },
          { title: 'Example guidance', url: 'https://example.com/guidance' },
        ],
      },
    });
    assert.equal(await applyAlertApproved(fake, new FakeIndex(), CFG, STEPS, e), 'created');
    const create = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.ok(create);
    const nodes = docNodes(fieldsOf(create)['description']);
    assert.deepEqual(bulletLinks(nodes[6] as Record<string, unknown>), [
      { text: 'Example guidance', href: 'https://example.com/guidance' },
    ]);
    assert.ok(!JSON.stringify(bodyRecord(create)).includes('Insecure guidance'));
    assertBodyHygiene(fake, e);
  });

  it('omits the Guidance heading and list when no guidance link survives', async () => {
    const fake = new FakeJira();
    const e = approvedEvent({
      payload: {
        guidance: [
          { title: 'Insecure one', url: 'http://example.com/one-guidance' },
          { title: 'Insecure two', url: 'http://example.com/two-guidance' },
        ],
      },
    });
    assert.equal(await applyAlertApproved(fake, new FakeIndex(), CFG, STEPS, e), 'created');
    const create = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.ok(create);
    const nodes = docNodes(fieldsOf(create)['description']);
    assert.deepEqual(
      nodes.map((node) => node['type']),
      ['heading', 'paragraph', 'heading', 'paragraph', 'paragraph'],
    );
    assert.ok(!nodes.map((node) => nodeText(node)).includes('Guidance'));
    assert.ok(!JSON.stringify(bodyRecord(create)).includes('bulletList'));
    assert.ok(!JSON.stringify(bodyRecord(create)).includes('Insecure'));
    assertBodyHygiene(fake, e);
  });

  it('repairs missing sub-tasks on a retry after a sub-task create fails', async () => {
    const fake = new FakeJira();
    fake.failCreateSummary = 'Second fake step';
    const index = new FakeIndex();
    const e = approvedEvent();
    await assert.rejects(
      async () => {
        await applyAlertApproved(fake, index, CFG, STEPS, e);
      },
      (error: unknown) => error instanceof JiraError && error.status === 500,
    );
    assert.equal(await applyAlertApproved(fake, index, CFG, STEPS, e), 'repaired');
    const subtasks = fake.issues.filter((issue) => issue.parentKey === 'OUT-101');
    assert.deepEqual(
      subtasks.map((issue) => issue.summary),
      ['First fake step', 'Second fake step', 'Third fake step'],
    );
    for (const [i, sub] of subtasks.entries()) {
      assert.deepEqual(sub.properties['tabibu-step'], {
        alertRef: ALERT_REF,
        stepKey: (STEPS[i] as ChecklistStep).key,
      });
    }
    assert.equal(fake.issues.length, 4);
    assertBodyHygiene(fake, e);
  });

  it('refuses a non-https step source before any call', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const steps: ChecklistStep[] = [
      { key: 'step-one', title: 'First fake step', source: { title: 'Example source one', url: 'https://example.com/one' } },
      { key: 'step-bad-source', title: 'Bad source step', source: { title: 'Example source', url: 'http://example.com/bad' } },
    ];
    await assert.rejects(async () => {
      await applyAlertApproved(fake, index, CFG, steps, approvedEvent());
    }, /invalid checklist step source/);
    assert.equal(fake.calls.length, 0);
    assert.equal(index.gets, 0);
  });

  it('refuses a bad step key before any call', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const steps: ChecklistStep[] = [
      { key: 'step-one', title: 'First fake step', source: { title: 'Example source one', url: 'https://example.com/one' } },
      { key: 'Bad Key', title: 'Bad fake step', source: { title: 'Example source', url: 'https://example.com/bad' } },
    ];
    await assert.rejects(async () => {
      await applyAlertApproved(fake, index, CFG, steps, approvedEvent());
    }, /invalid checklist step key/);
    assert.equal(fake.calls.length, 0);
    assert.equal(index.gets, 0);
  });

  it('refuses a bad alert ref before any call', async () => {
    const fake = new FakeJira();
    const e = approvedEvent({ payload: { alertRef: 'alert_123" OR project = X' } });
    await assert.rejects(async () => {
      await applyAlertApproved(fake, new FakeIndex(), CFG, STEPS, e);
    }, /invalid alert ref/);
    assert.equal(fake.calls.length, 0);
  });
});

describe('applyAlertCountChanged', () => {
  it('comments and updates lastEventAt', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF, { lastEventAt: '2026-12-10T08:00:00.000Z' });
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = countEvent(20, '2026-12-12T08:00:00.000Z');
    assert.equal(await applyAlertCountChanged(fake, index, CFG, e), 'updated');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      [
        'GET /rest/api/3/issue/OUT-1?fields=status',
        'GET /rest/api/3/issue/OUT-1/properties/tabibu',
        'PUT /rest/api/3/issue/OUT-1/properties/tabibu',
        'POST /rest/api/3/issue/OUT-1/comment',
      ],
    );
    const comment = fake.calls[3] as RecordedCall;
    assert.equal(commentText(comment), 'Cases this epi week: now 20.');
    assert.deepEqual(bodyRecord(fake.calls[2] as RecordedCall), {
      ref: ALERT_REF,
      type: 'incident',
      synthetic: true,
      lastEventAt: '2026-12-12T08:00:00.000Z',
      history: [],
    });
    assertBodyHygiene(fake, e);
  });

  it('is stale and writes nothing when at is older than lastEventAt', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF, { lastEventAt: '2026-12-15T08:00:00.000Z' });
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = countEvent(20, '2026-12-12T08:00:00.000Z');
    assert.equal(await applyAlertCountChanged(fake, index, CFG, e), 'stale');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['GET /rest/api/3/issue/OUT-1?fields=status', 'GET /rest/api/3/issue/OUT-1/properties/tabibu'],
    );
    assertBodyHygiene(fake, e);
  });
});

describe('applyAlertDelivered', () => {
  it('labels and comments for clinicians', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF);
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = deliveredEvent('Clinicians', '2026-12-12T09:00:00.000Z');
    assert.equal(await applyAlertDelivered(fake, index, CFG, e), 'updated');
    const label = fake.calls.find((call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/OUT-1');
    assert.ok(label);
    assert.deepEqual(bodyRecord(label), { update: { labels: [{ add: 'delivered-clinicians' }] } });
    const comment = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/comment'));
    assert.ok(comment);
    assert.equal(commentText(comment), 'Delivered to clinicians at 12 Dec 2026, 09:00 UTC.');
    assert.ok(fake.calls.indexOf(label) < fake.calls.indexOf(comment));
    assertBodyHygiene(fake, e);
  });

  it('labels and comments for patients', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF);
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = deliveredEvent('Patients', '2026-12-13T09:00:00.000Z');
    assert.equal(await applyAlertDelivered(fake, index, CFG, e), 'updated');
    const label = fake.calls.find((call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/OUT-1');
    assert.ok(label);
    assert.deepEqual(bodyRecord(label), { update: { labels: [{ add: 'delivered-patients' }] } });
    const comment = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/comment'));
    assert.ok(comment);
    assert.equal(commentText(comment), 'Delivered to patients at 13 Dec 2026, 09:00 UTC.');
    assertBodyHygiene(fake, e);
  });

  it('drops the time clause when the delivered time does not parse', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF);
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = deliveredEvent('Clinicians', 'not-a-time');
    assert.equal(await applyAlertDelivered(fake, index, CFG, e), 'updated');
    const comment = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/comment'));
    assert.ok(comment);
    assert.equal(commentText(comment), 'Delivered to clinicians.');
    assertBodyHygiene(fake, e);
  });
});

describe('applyAlertRetracted', () => {
  it('labels, comments and transitions to done', async () => {
    const fake = new FakeJira();
    fake.seedIncident(ALERT_REF, { statusCategory: 'indeterminate' });
    fake.transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'Resolved' },
    ];
    const index = new FakeIndex([[ALERT_REF, 'OUT-1']]);
    const e = retractedEvent('2026-12-14T09:00:00.000Z');
    assert.equal(await applyAlertRetracted(fake, index, CFG, e), 'retracted');
    const label = fake.calls.find((call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/OUT-1');
    assert.ok(label);
    assert.deepEqual(bodyRecord(label), { update: { labels: [{ add: 'retracted' }] } });
    const comment = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/comment'));
    assert.ok(comment);
    assert.equal(commentText(comment), 'Retracted in Tabibu at 14 Dec 2026, 09:00 UTC.');
    const transitionPost = fake.calls.find(
      (call) => call.method === 'POST' && call.path === '/rest/api/3/issue/OUT-1/transitions',
    );
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), { transition: { id: 'resolved-id' } });
    assert.equal(fake.issues[0]?.statusCategory, 'done');
    assertBodyHygiene(fake, e);
  });
});

describe('unknown alerts', () => {
  it('returns no-incident and writes nothing for every alert.* handler', async () => {
    const approaches: ((fake: FakeJira, index: FakeIndex) => Promise<unknown>)[] = [
      async (fake, index) => applyAlertCountChanged(fake, index, CFG, countEvent(3, '2026-12-12T08:00:00.000Z')),
      async (fake, index) => applyAlertDelivered(fake, index, CFG, deliveredEvent('Clinicians', '2026-12-12T08:00:00.000Z')),
      async (fake, index) => applyAlertRetracted(fake, index, CFG, retractedEvent('2026-12-12T08:00:00.000Z')),
    ];
    const envelopes = [
      countEvent(3, '2026-12-12T08:00:00.000Z'),
      deliveredEvent('Clinicians', '2026-12-12T08:00:00.000Z'),
      retractedEvent('2026-12-12T08:00:00.000Z'),
    ];
    for (const [i, apply] of approaches.entries()) {
      const fake = new FakeJira();
      assert.equal(await apply(fake, new FakeIndex()), 'no-incident');
      assert.deepEqual(
        fake.calls.map((call) => `${call.method} ${call.path}`),
        ['POST /rest/api/3/search/jql'],
      );
      assertBodyHygiene(fake, envelopes[i] as Envelope<'alert.countChanged'>);
    }
  });
});
