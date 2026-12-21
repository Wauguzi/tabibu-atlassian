import assert from 'node:assert/strict';

import { CASE_STAGES, type CaseStage, type CaseStageChanged, type Envelope } from '../contract';
import { labTests } from '../data';
import { JiraError, type JiraClient, type JiraResponse, type Route } from './client';
import { applyCaseStage, applyPrereadCompared, preferredTransition, statusCategoryFor, type IssueIndex } from './lab';

const CASE_REF = 'case_0123456789abcdef';
const CFG = { projectKey: 'LAB' };

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

interface StoredIssue {
  key: string;
  summary: string | undefined;
  statusCategory: string;
  property: Record<string, unknown> | undefined;
  labels: string[];
  duedate: unknown;
  assignee?: { accountId: string; accountType: string } | null;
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
  failNextPropertyPut = false;
  failPriorityWith400 = false;
  failNextLabelPut = false;
  links: { inward: string; outward: string }[] = [];
  // Mimics a workflow that assigns an item to whoever moves it.
  assignOnMove: { accountId: string; accountType: string } | undefined;
  private seq = 100;

  seedLab(
    ref: string,
    options: {
      statusCategory?: string;
      lastEventAt?: string;
      key?: string;
    } = {},
  ): StoredIssue {
    const issue: StoredIssue = {
      key: options.key ?? 'LAB-1',
      summary: `Histopathology examination · ${ref}`,
      statusCategory: options.statusCategory ?? 'new',
      property: {
        ref,
        type: 'lab',
        synthetic: true,
        lastEventAt: options.lastEventAt ?? '2026-12-01T00:00:00.000Z',
        history: [],
      },
      labels: ['tabibu'],
      duedate: undefined,
    };
    this.issues.push(issue);
    return issue;
  }

  async call(method: 'GET' | 'POST' | 'PUT', path: Route, body?: unknown): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body });
    const target = path.value;
    if (method === 'POST' && target === '/rest/api/3/search/jql') {
      return this.search(body);
    }
    if (method === 'POST' && target === '/rest/api/3/issue') {
      return this.create(body);
    }
    if (method === 'POST' && target === '/rest/api/3/issueLink') {
      if (isRecord(body) && isRecord(body['inwardIssue']) && isRecord(body['outwardIssue'])) {
        this.links.push({
          inward: String(body['inwardIssue']['key']),
          outward: String(body['outwardIssue']['key']),
        });
      }
      return { status: 201, body: {} };
    }
    const labelsPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=labels$/.exec(target);
    if (labelsPath && method === 'GET') {
      const issue = this.mustIssue(labelsPath[1]);
      return { status: 200, body: { key: issue.key, fields: { labels: [...issue.labels] } } };
    }
    const linksPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=issuelinks$/.exec(target);
    if (linksPath && method === 'GET') {
      const issue = this.mustIssue(linksPath[1]);
      return {
        status: 200,
        body: {
          key: issue.key,
          fields: {
            issuelinks: this.links
              .filter((link) => link.inward === issue.key || link.outward === issue.key)
              .map((link) => ({
                type: { name: 'Relates' },
                inwardIssue: { key: link.inward },
                outwardIssue: { key: link.outward },
              })),
          },
        },
      };
    }
    const indexedPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=status$/.exec(target);
    if (indexedPath && method === 'GET') {
      const issue = this.issues.find((candidate) => candidate.key === indexedPath[1]);
      if (!issue) {
        return { status: 404, body: { errorMessages: ['no such issue'] } };
      }
      return {
        status: 200,
        body: {
          key: issue.key,
          fields: { status: { statusCategory: { key: issue.statusCategory } } },
        },
      };
    }
    const propertyPath = /^\/rest\/api\/3\/issue\/([^/]+)\/properties\/tabibu$/.exec(target);
    if (propertyPath) {
      const issue = this.mustIssue(propertyPath[1]);
      if (method === 'PUT') {
        if (this.failNextPropertyPut) {
          this.failNextPropertyPut = false;
          return { status: 500, body: { errorMessages: ['property failed'] } };
        }
        issue.property = cloneRecord(body);
        return { status: 200, body: {} };
      }
      return issue.property
        ? { status: 200, body: { key: 'tabibu', value: issue.property } }
        : { status: 404, body: { errorMessages: ['no property'] } };
    }
    const transitionsPath = /^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(target);
    if (transitionsPath) {
      const issue = this.mustIssue(transitionsPath[1]);
      if (method === 'GET') {
        return {
          status: 200,
          body: {
            transitions: this.transitions.map((t) => ({
              id: t.id,
              to: { name: t.toName, statusCategory: { key: t.toCategory } },
            })),
          },
        };
      }
      const wanted = isRecord(body) && isRecord(body['transition']) ? body['transition']['id'] : undefined;
      const found = this.transitions.find((t) => t.id === wanted);
      if (found) {
        issue.statusCategory = found.toCategory;
        if (this.assignOnMove) {
          issue.assignee = this.assignOnMove;
        }
      }
      return { status: 204, body: null };
    }
    const assigneeRead = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=assignee$/.exec(target);
    if (assigneeRead && method === 'GET') {
      const issue = this.mustIssue(assigneeRead[1]);
      return {
        status: 200,
        body: { key: issue.key, fields: { assignee: issue.assignee ?? null } },
      };
    }
    const assigneePut = /^\/rest\/api\/3\/issue\/([^/]+)\/assignee$/.exec(target);
    if (assigneePut && method === 'PUT') {
      this.mustIssue(assigneePut[1]).assignee = null;
      return { status: 204, body: null };
    }
    const issuePath = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(target);
    if (issuePath && method === 'PUT') {
      const issue = this.mustIssue(issuePath[1]);
      if (this.failPriorityWith400 && isRecord(body) && isRecord(body['fields']) && 'priority' in body['fields']) {
        return { status: 400, body: { errorMessages: ['no such priority'] } };
      }
      if (isRecord(body) && isRecord(body['fields'])) {
        issue.duedate = body['fields']['duedate'];
      }
      if (isRecord(body) && isRecord(body['update']) && Array.isArray(body['update']['labels'])) {
        if (this.failNextLabelPut) {
          this.failNextLabelPut = false;
          return { status: 500, body: { errorMessages: ['label failed'] } };
        }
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
        const property = issue.property;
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
    this.seq += 1;
    const key = `LAB-${this.seq}`;
    const labels: unknown = fields['labels'];
    this.issues.push({
      key,
      summary: typeof fields['summary'] === 'string' ? fields['summary'] : undefined,
      statusCategory: 'new',
      property: undefined,
      labels: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === 'string') : [],
      duedate: fields['duedate'],
    });
    return { status: 201, body: { id: String(this.seq), key } };
  }
}

class FakeIndex implements IssueIndex {
  private entries = new Map<string, string>();

  constructor(initial: [string, 'lab' | 'qa', string][] = []) {
    for (const [ref, type, key] of initial) {
      this.entries.set(`${type}:${ref}`, key);
    }
  }

  async get(ref: string, type: 'lab' | 'qa'): Promise<string | undefined> {
    return this.entries.get(`${type}:${ref}`);
  }

  async set(ref: string, type: 'lab' | 'qa', key: string): Promise<void> {
    this.entries.set(`${type}:${ref}`, key);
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

function adfText(fields: Record<string, unknown>): string {
  const description: unknown = fields['description'];
  assert.ok(isRecord(description));
  const content: unknown = description['content'];
  assert.ok(Array.isArray(content) && content.length === 1);
  const paragraph: unknown = content[0];
  assert.ok(isRecord(paragraph));
  const inner: unknown = paragraph['content'];
  assert.ok(Array.isArray(inner) && inner.length === 1);
  const first: unknown = inner[0];
  assert.ok(isRecord(first));
  return stringField(first, 'text');
}

function assertNoHistoryInFields(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoHistoryInFields(item);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  const fields: unknown = value['fields'];
  if (isRecord(fields)) {
    assert.ok(!('history' in fields), 'issue fields must not carry history');
  }
  for (const nested of Object.values(value)) {
    assertNoHistoryInFields(nested);
  }
}

function assertBodiesCarryOnlyNamed(fake: FakeJira, forbidden: string[]): void {
  for (const call of fake.calls) {
    if (call.body === undefined) {
      continue;
    }
    assertNoHistoryInFields(call.body);
    const text = JSON.stringify(call.body);
    for (const value of forbidden) {
      assert.ok(!text.includes(value), `${call.method} ${call.path} leaked ${value}`);
    }
  }
}

function histologyTest(): CaseStageChanged['test'] {
  const found = labTests.find((test) => test.id === '9f7bb98a-1df9-4730-88b6-2226ffced0a0');
  assert.ok(found);
  return { id: found.id, name: found.name, type: found.type };
}

function stageEvent(
  overrides: {
    payload?: Partial<CaseStageChanged>;
    synthetic?: boolean;
    occurredAt?: string;
  } = {},
): Envelope<'case.stageChanged'> {
  return {
    v: 1,
    eventId: 'evt_stage_1',
    type: 'case.stageChanged',
    occurredAt: overrides.occurredAt ?? '2026-12-10T08:00:00.000Z',
    facilityRef: 'fac_0123456789abcdef',
    synthetic: overrides.synthetic ?? true,
    source: 'demo-county',
    payload: {
      caseRef: CASE_REF,
      test: histologyTest(),
      priority: 'Urgent',
      stage: 'PathologistRequested',
      stageAt: '2026-12-09T07:00:00.000Z',
      history: [{ stage: 'PathologistRequested', at: '2026-12-10T08:00:00.000Z' }],
      turnaroundHours: 120,
      dueAt: '2026-12-14T22:30:00.000Z',
      pathologist: { displayName: 'Example Pathologist', role: 'Pathologist' },
      ...overrides.payload,
    },
  };
}

function stageForbidden(e: Envelope<'case.stageChanged'>): string[] {
  return [
    e.eventId,
    e.facilityRef,
    e.payload.stageAt,
    e.payload.test.id,
    'Example Pathologist',
    '"turnaroundHours"',
    ...(e.payload.dueAt === null ? [] : [e.payload.dueAt]),
  ];
}

function prereadEvent(agrees: boolean, band: 'Low' | 'Medium' | 'High'): Envelope<'case.prereadCompared'> {
  return {
    v: 1,
    eventId: 'evt_preread_1',
    type: 'case.prereadCompared',
    occurredAt: '2026-12-12T08:00:00.000Z',
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: {
      caseRef: CASE_REF,
      band,
      agrees,
      signedAt: '2026-12-11T07:00:00.000Z',
    },
  };
}

function prereadForbidden(e: Envelope<'case.prereadCompared'>): string[] {
  return [e.eventId, e.facilityRef, e.payload.signedAt];
}

describe('statusCategoryFor', () => {
  it('maps every stage to its category', () => {
    const expected: Record<CaseStage, string> = {
      PathologistRequested: 'new',
      PathologistRejected: 'new',
      PathologistAccepted: 'indeterminate',
      SampleReceived: 'indeterminate',
      SlidesUploaded: 'indeterminate',
      PrereadQueued: 'indeterminate',
      PrereadReady: 'indeterminate',
      PrereadFailed: 'indeterminate',
      ReportInProgress: 'indeterminate',
      ReportSigned: 'done',
      DiscussionRequested: 'done',
      DiscussionBooked: 'done',
      ResultReleased: 'done',
      Completed: 'done',
      Cancelled: 'done',
    };
    for (const stage of CASE_STAGES) {
      assert.equal(statusCategoryFor(stage), expected[stage], stage);
    }
  });
});

describe('preferredTransition', () => {
  it('picks Resolved over an earlier Canceled for done, case-insensitively', () => {
    const transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'resolved' },
    ];
    assert.equal(preferredTransition(transitions, 'done')?.id, 'resolved-id');
    assert.equal(preferredTransition([{ id: 'done-id', toCategory: 'done', toName: 'DONE' }], 'done')?.id, 'done-id');
  });

  it('picks In Progress over another indeterminate status', () => {
    const transitions = [
      { id: 'wait-id', toCategory: 'indeterminate', toName: 'Waiting' },
      { id: 'progress-id', toCategory: 'indeterminate', toName: 'In Progress' },
    ];
    assert.equal(preferredTransition(transitions, 'indeterminate')?.id, 'progress-id');
  });

  it('picks To Do or Open for new', () => {
    const transitions = [
      { id: 'triage-id', toCategory: 'new', toName: 'Triaged' },
      { id: 'open-id', toCategory: 'new', toName: 'Open' },
    ];
    assert.equal(preferredTransition(transitions, 'new')?.id, 'open-id');
    assert.equal(preferredTransition([{ id: 'todo-id', toCategory: 'new', toName: 'To Do' }], 'new')?.id, 'todo-id');
  });

  it('falls back to the first transition in the category when no name matches', () => {
    const transitions = [
      { id: 'first-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'second-id', toCategory: 'done', toName: 'Closed' },
      { id: 'other-id', toCategory: 'new', toName: 'Resolved' },
    ];
    assert.equal(preferredTransition(transitions, 'done')?.id, 'first-id');
    assert.equal(preferredTransition(transitions, 'indeterminate'), undefined);
  });
});

describe('applyCaseStage', () => {
  it('creates the lab item with summary, Nairobi due date, labels, description, then the property', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'created');
    assert.equal(await index.get(CASE_REF, 'lab'), 'LAB-101');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      [
        'POST /rest/api/3/search/jql',
        'POST /rest/api/3/issue',
        'PUT /rest/api/3/issue/LAB-101/properties/tabibu',
        'PUT /rest/api/3/issue/LAB-101',
      ],
    );
    const search = bodyRecord(fake.calls[0] as RecordedCall);
    assert.equal(
      search['jql'],
      `project = "LAB" AND issue.property[tabibu].ref = "${CASE_REF}" AND issue.property[tabibu].type = "lab"`,
    );
    assert.deepEqual(search['fields'], ['summary', 'status']);
    assert.equal(search['maxResults'], 2);
    const fields = fieldsOf(fake.calls[1] as RecordedCall);
    assert.deepEqual(fields['project'], { key: 'LAB' });
    assert.deepEqual(fields['issuetype'], { name: 'Task' });
    assert.equal(fields['summary'], `Histopathology examination · ${CASE_REF}`);
    assert.equal(fields['duedate'], '2026-12-15');
    assert.deepEqual(fields['labels'], ['tabibu', 'tabibu-demo', 'tabibu-urgent']);
    assert.equal(
      adfText(fields),
      'Mirrored from Tabibu. The case, the patient and every clinical detail stay in Tabibu; this item follows its stage.',
    );
    assert.deepEqual(bodyRecord(fake.calls[2] as RecordedCall), {
      ref: CASE_REF,
      type: 'lab',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: e.payload.history,
    });
    assert.ok(!('priority' in fields));
    assert.deepEqual(bodyRecord(fake.calls[3] as RecordedCall), {
      fields: { priority: { name: 'High' } },
    });
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('creates the lab item by the configured issue type id when the config carries one', async () => {
    const fake = new FakeJira();
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, new FakeIndex(), { ...CFG, issueTypeId: '10042' }, e), 'created');
    const create = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.ok(create);
    assert.deepEqual(fieldsOf(create)['issuetype'], { id: '10042' });
  });

  it('sets Medium priority on a routine lab create, after the create', async () => {
    const fake = new FakeJira();
    const e = stageEvent({ payload: { priority: 'Routine' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'created');
    const priorityPut = fake.calls.find(
      (call) =>
        call.method === 'PUT' &&
        call.path === '/rest/api/3/issue/LAB-101' &&
        isRecord((call.body as Record<string, unknown>)['fields']),
    );
    assert.ok(priorityPut);
    assert.deepEqual(bodyRecord(priorityPut), {
      fields: { priority: { name: 'Medium' } },
    });
  });

  it('still returns created when the priority PUT answers 400', async () => {
    const fake = new FakeJira();
    fake.failPriorityWith400 = true;
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'created');
    assert.equal(fake.issues.length, 1);
    assert.ok(
      fake.calls.some(
        (call) =>
          call.method === 'PUT' &&
          call.path === '/rest/api/3/issue/LAB-101' &&
          JSON.stringify(call.body).includes('"priority"'),
      ),
    );
  });

  it('updates property and due date and moves by status category when a match is older', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    fake.transitions = [
      { id: 'wait-id', toCategory: 'indeterminate', toName: 'Waiting' },
      { id: 'ind-id', toCategory: 'indeterminate', toName: 'In Progress' },
    ];
    const history: CaseStageChanged['history'] = [
      { stage: 'PathologistRequested', at: '2026-12-10T08:00:00.000Z' },
      { stage: 'ReportInProgress', at: '2026-12-10T09:00:00.000Z' },
    ];
    const e = stageEvent({ payload: { stage: 'ReportInProgress', history } });
    const index = new FakeIndex();
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'updated');
    assert.equal(await index.get(CASE_REF, 'lab'), 'LAB-1');
    const propertyPut = fake.calls.find((call) => call.method === 'PUT' && call.path.endsWith('/properties/tabibu'));
    assert.ok(propertyPut);
    assert.deepEqual(bodyRecord(propertyPut), {
      ref: CASE_REF,
      type: 'lab',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history,
    });
    const duePut = fake.calls.find((call) => call.method === 'PUT' && call.path === '/rest/api/3/issue/LAB-1');
    assert.ok(duePut);
    assert.deepEqual(fieldsOf(duePut), { duedate: '2026-12-15' });
    const transitionPost = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/transitions'));
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), {
      transition: { id: 'ind-id' },
    });
    const order = fake.calls.map((call) => `${call.method} ${call.path}`);
    assert.ok(
      order.indexOf('PUT /rest/api/3/issue/LAB-1/properties/tabibu') < order.indexOf('PUT /rest/api/3/issue/LAB-1'),
    );
    assert.ok(order.indexOf('PUT /rest/api/3/issue/LAB-1') < order.indexOf('POST /rest/api/3/issue/LAB-1/transitions'));
    assert.equal(fake.issues[0]?.statusCategory, 'indeterminate');
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('moves to Resolved rather than an earlier Canceled transition for a signed case', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    fake.transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'Resolved' },
    ];
    const e = stageEvent({ payload: { stage: 'ReportSigned' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'updated');
    const transitionPost = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/transitions'));
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), {
      transition: { id: 'resolved-id' },
    });
  });

  it('clears an app assignee the workflow set when it moved the item', async () => {
    const fake = new FakeJira();
    const issue = fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    fake.assignOnMove = { accountId: 'app-1', accountType: 'app' };
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'updated');
    assert.equal(issue.assignee, null);
    const release = fake.calls.find((call) => call.method === 'PUT' && call.path.endsWith('/assignee'));
    assert.ok(release);
    assert.deepEqual(bodyRecord(release), { accountId: null });
  });

  it('keeps a person the item is assigned to when it moves', async () => {
    const fake = new FakeJira();
    const issue = fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    issue.assignee = { accountId: 'person-1', accountType: 'atlassian' };
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'updated');
    assert.deepEqual(issue.assignee, {
      accountId: 'person-1',
      accountType: 'atlassian',
    });
    assert.equal(
      fake.calls.some((call) => call.method === 'PUT' && call.path.endsWith('/assignee')),
      false,
    );
  });

  it('returns stale and changes nothing when the stored property is newer', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-20T00:00:00.000Z',
    });
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'stale');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['POST /rest/api/3/search/jql', 'GET /rest/api/3/issue/LAB-1/properties/tabibu'],
    );
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('makes no transition call when already in the right category', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'indeterminate',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'updated');
    assert.ok(fake.calls.some((call) => call.method === 'PUT' && call.path.endsWith('/properties/tabibu')));
    assert.ok(!fake.calls.some((call) => call.method === 'POST' && call.path.endsWith('/transitions')));
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('makes no transition call when no transition leads to the category', async () => {
    const fake = new FakeJira();
    fake.transitions = [
      { id: 'new-id', toCategory: 'new' },
      { id: 'done-id', toCategory: 'done' },
    ];
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, new FakeIndex(), CFG, e), 'updated');
    assert.ok(!fake.calls.some((call) => call.method === 'POST' && call.path.endsWith('/transitions')));
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('throws on a ref that could escape the JQL, before any call', async () => {
    const fake = new FakeJira();
    const e = stageEvent({ payload: { caseRef: 'case_123" OR project = X' } });
    await assert.rejects(async () => {
      await applyCaseStage(fake, new FakeIndex(), CFG, e);
    }, /invalid case ref/);
    assert.equal(fake.calls.length, 0);
  });

  it('throws on a malformed project key, before any call', async () => {
    const fake = new FakeJira();
    await assert.rejects(async () => {
      await applyCaseStage(fake, new FakeIndex(), { projectKey: 'lab' }, stageEvent());
    }, /invalid project key/);
    assert.equal(fake.calls.length, 0);
  });

  it('finds the item through the index without searching', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    const index = new FakeIndex([[CASE_REF, 'lab', 'LAB-1']]);
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'updated');
    assert.equal(`${fake.calls[0]?.method} ${fake.calls[0]?.path}`, 'GET /rest/api/3/issue/LAB-1?fields=status');
    assert.ok(!fake.calls.some((call) => call.path === '/rest/api/3/search/jql'));
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('falls back to search when the indexed key is gone, and re-indexes the found item', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, {
      statusCategory: 'new',
      lastEventAt: '2026-12-01T00:00:00.000Z',
    });
    const index = new FakeIndex([[CASE_REF, 'lab', 'LAB-999']]);
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'updated');
    assert.equal(`${fake.calls[0]?.method} ${fake.calls[0]?.path}`, 'GET /rest/api/3/issue/LAB-999?fields=status');
    assert.ok(fake.calls.some((call) => call.method === 'POST' && call.path === '/rest/api/3/search/jql'));
    assert.equal(await index.get(CASE_REF, 'lab'), 'LAB-1');
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('falls back to search and creates when the indexed key is gone and search finds nothing', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex([[CASE_REF, 'lab', 'LAB-999']]);
    const e = stageEvent();
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'created');
    assert.ok(fake.calls.some((call) => call.method === 'POST' && call.path === '/rest/api/3/search/jql'));
    assert.equal(await index.get(CASE_REF, 'lab'), 'LAB-101');
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('indexes before the property PUT, so a retry after its failure updates instead of creating', async () => {
    const fake = new FakeJira();
    fake.failNextPropertyPut = true;
    const index = new FakeIndex();
    const e = stageEvent();
    await assert.rejects(
      async () => {
        await applyCaseStage(fake, index, CFG, e);
      },
      (error: unknown) => error instanceof JiraError && error.status === 500,
    );
    assert.equal(await index.get(CASE_REF, 'lab'), 'LAB-101');
    assert.equal(fake.issues[0]?.property, undefined);
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'updated');
    assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue').length, 1);
    assert.equal(fake.issues[0]?.property?.['lastEventAt'], e.occurredAt);
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });

  it('creates then transitions when the first event is already past the new category', async () => {
    const fake = new FakeJira();
    const index = new FakeIndex();
    const e = stageEvent({ payload: { stage: 'SampleReceived' } });
    assert.equal(await applyCaseStage(fake, index, CFG, e), 'created');
    const transitionPost = fake.calls.find((call) => call.method === 'POST' && call.path.endsWith('/transitions'));
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), {
      transition: { id: 'ind-id' },
    });
    assert.equal(fake.issues[0]?.statusCategory, 'indeterminate');
    const order = fake.calls.map((call) => `${call.method} ${call.path}`);
    assert.ok(
      order.indexOf('PUT /rest/api/3/issue/LAB-101/properties/tabibu') <
        order.indexOf('POST /rest/api/3/issue/LAB-101/transitions'),
    );
    assertBodiesCarryOnlyNamed(fake, stageForbidden(e));
  });
});

describe('applyPrereadCompared', () => {
  it('creates the QA item by the configured issue type id when the config carries one', async () => {
    const fake = new FakeJira();
    fake.seedLab(CASE_REF, { statusCategory: 'done' });
    const e = prereadEvent(false, 'High');
    assert.equal(await applyPrereadCompared(fake, new FakeIndex(), { ...CFG, issueTypeId: '10042' }, e), 'qa-opened');
    const create = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.ok(create);
    assert.deepEqual(fieldsOf(create)['issuetype'], { id: '10042' });
  });

  it('opens one linked QA item on disagreement, and a repeat creates nothing more', async () => {
    const fake = new FakeJira();
    const lab = fake.seedLab(CASE_REF, { statusCategory: 'done' });
    const index = new FakeIndex();
    const e = prereadEvent(false, 'High');
    assert.equal(await applyPrereadCompared(fake, index, CFG, e), 'qa-opened');
    assert.equal(await index.get(CASE_REF, 'qa'), 'LAB-101');
    const creates = fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    assert.equal(creates.length, 1);
    const fields = fieldsOf(creates[0] as RecordedCall);
    assert.deepEqual(fields['project'], { key: 'LAB' });
    assert.deepEqual(fields['issuetype'], { name: 'Task' });
    assert.equal(fields['summary'], `QA review · ${CASE_REF}`);
    assert.deepEqual(fields['labels'], ['tabibu', 'tabibu-qa', 'tabibu-demo']);
    assert.equal(
      adfText(fields),
      'The signed result disagreed with a High-confidence pre-read. Review it in the monthly QA review.',
    );
    const qa = fake.issues.find((issue) => issue.key !== lab.key);
    assert.ok(qa?.property);
    assert.deepEqual(qa.property, {
      ref: CASE_REF,
      type: 'qa',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });
    const labLabel = fake.calls.find((call) => call.method === 'PUT' && call.path === `/rest/api/3/issue/${lab.key}`);
    assert.ok(labLabel);
    assert.deepEqual(bodyRecord(labLabel), {
      update: { labels: [{ add: 'preread-disagreed' }] },
    });
    const qaPriority = fake.calls.find(
      (call) =>
        call.method === 'PUT' &&
        call.path === `/rest/api/3/issue/${qa.key}` &&
        JSON.stringify(call.body).includes('"priority"'),
    );
    assert.ok(qaPriority);
    assert.deepEqual(bodyRecord(qaPriority), {
      fields: { priority: { name: 'Medium' } },
    });
    const link = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issueLink');
    assert.ok(link);
    assert.deepEqual(bodyRecord(link), {
      type: { name: 'Relates' },
      inwardIssue: { key: qa.key },
      outwardIssue: { key: lab.key },
    });
    const qaSearch = fake.calls.filter((call) => call.path === '/rest/api/3/search/jql')[1];
    assert.ok(qaSearch);
    assert.equal(
      bodyRecord(qaSearch)['jql'],
      `project = "LAB" AND issue.property[tabibu].ref = "${CASE_REF}" AND issue.property[tabibu].type = "qa"`,
    );
    assertBodiesCarryOnlyNamed(fake, prereadForbidden(e));

    assert.equal(await applyPrereadCompared(fake, index, CFG, e), 'qa-opened');
    assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue').length, 1);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/api/3/issueLink').length, 1);
    assertBodiesCarryOnlyNamed(fake, prereadForbidden(e));
  });

  it('a retry after the disagreement label failed adds the label and the link, with no second QA item', async () => {
    const fake = new FakeJira();
    const lab = fake.seedLab(CASE_REF, { statusCategory: 'done' });
    const index = new FakeIndex();
    const e = prereadEvent(false, 'High');
    fake.failNextLabelPut = true;
    await assert.rejects(applyPrereadCompared(fake, index, CFG, e), JiraError);
    assert.ok(!lab.labels.includes('preread-disagreed'));
    assert.equal(fake.links.length, 0);

    assert.equal(await applyPrereadCompared(fake, index, CFG, e), 'qa-opened');
    assert.ok(lab.labels.includes('preread-disagreed'));
    assert.equal(fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue').length, 1);
    assert.deepEqual(fake.links, [{ inward: 'LAB-101', outward: lab.key }]);
    const qa = fake.issues.find((issue) => issue.key === 'LAB-101');
    assert.deepEqual(qa?.property, {
      ref: CASE_REF,
      type: 'qa',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });
  });

  it('only labels the lab item on agreement', async () => {
    const fake = new FakeJira();
    const lab = fake.seedLab(CASE_REF, { statusCategory: 'done' });
    const e = prereadEvent(true, 'Low');
    assert.equal(await applyPrereadCompared(fake, new FakeIndex(), CFG, e), 'agreed');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['POST /rest/api/3/search/jql', `PUT /rest/api/3/issue/${lab.key}`],
    );
    assert.deepEqual(bodyRecord(fake.calls[1] as RecordedCall), {
      update: { labels: [{ add: 'preread-agreed' }] },
    });
    assert.ok(!fake.calls.some((call) => call.method === 'POST' && call.path === '/rest/api/3/issue'));
    assertBodiesCarryOnlyNamed(fake, [...prereadForbidden(e), '"Low"']);
  });

  it('returns no-lab-item when no lab item matches', async () => {
    const fake = new FakeJira();
    const e = prereadEvent(false, 'Medium');
    assert.equal(await applyPrereadCompared(fake, new FakeIndex(), CFG, e), 'no-lab-item');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['POST /rest/api/3/search/jql'],
    );
    assertBodiesCarryOnlyNamed(fake, prereadForbidden(e));
  });

  it('throws on a bad ref, before any call', async () => {
    const fake = new FakeJira();
    const e = prereadEvent(false, 'High');
    const bad: Envelope<'case.prereadCompared'> = {
      ...e,
      payload: { ...e.payload, caseRef: 'case_123" OR project = X' },
    };
    await assert.rejects(async () => {
      await applyPrereadCompared(fake, new FakeIndex(), CFG, bad);
    }, /invalid case ref/);
    assert.equal(fake.calls.length, 0);
  });
});
