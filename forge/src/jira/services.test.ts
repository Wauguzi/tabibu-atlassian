import assert from 'node:assert/strict';

import type { Envelope } from '../contract';
import { serviceRequests } from '../data';
import type { JiraClient, JiraResponse, Route } from './client';
import type { IssueIndex } from './lab';
import { applyRequestCreated, applyRequestStatusChanged, preferredTransition, type RequestIndex } from './services';

const REQUEST_REF = 'req_0123456789abcdef';
const CASE_REF = 'case_0123456789abcdef';
const CFG = { serviceDeskId: '42', requestTypeId: '7', projectKey: 'SDP' };

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

interface StoredIssue {
  key: string;
  statusCategory: string;
  property: Record<string, unknown> | undefined;
  labels: string[];
  priority: string | undefined;
  links: string[];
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
  failPriorityWith400 = false;
  failNextLabelPut = false;
  failNextPropertyPut = false;
  createFailures: { status: number }[] = [];
  private seq = 100;

  constructor(private readonly log?: string[]) {}

  seedRequest(
    ref: string,
    options: { statusCategory?: string; lastEventAt?: string; key?: string } = {},
  ): StoredIssue {
    const issue: StoredIssue = {
      key: options.key ?? 'SD-1',
      statusCategory: options.statusCategory ?? 'new',
      property: {
        ref,
        type: 'request',
        synthetic: true,
        lastEventAt: options.lastEventAt ?? '2026-12-10T08:00:00.000Z',
        history: [],
      },
      labels: ['tabibu'],
      priority: undefined,
      links: [],
    };
    this.issues.push(issue);
    return issue;
  }

  async call(method: 'GET' | 'POST' | 'PUT', path: Route, body?: unknown): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body });
    this.log?.push(`jira ${method} ${path.value}`);
    const target = path.value;
    if (method === 'POST' && target === '/rest/api/3/search/jql') {
      return this.search(body);
    }
    if (method === 'POST' && target === '/rest/servicedeskapi/request') {
      return this.createServiceRequest(body);
    }
    if (method === 'POST' && target === '/rest/api/3/issueLink') {
      if (isRecord(body)) {
        const inward = isRecord(body['inwardIssue']) ? body['inwardIssue']['key'] : undefined;
        const outward = isRecord(body['outwardIssue']) ? body['outwardIssue']['key'] : undefined;
        const inwardIssue = typeof inward === 'string' ? this.issues.find((i) => i.key === inward) : undefined;
        const outwardIssue = typeof outward === 'string' ? this.issues.find((i) => i.key === outward) : undefined;
        if (inwardIssue && typeof outward === 'string') inwardIssue.links.push(outward);
        if (outwardIssue && typeof inward === 'string') outwardIssue.links.push(inward);
      }
      return { status: 201, body: {} };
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
    const finishReadPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=priority,labels,issuelinks$/.exec(target);
    if (finishReadPath && method === 'GET') {
      const issue = this.mustIssue(finishReadPath[1]);
      return {
        status: 200,
        body: {
          key: issue.key,
          fields: {
            ...(issue.priority !== undefined ? { priority: { name: issue.priority } } : {}),
            labels: [...issue.labels],
            issuelinks: issue.links.map((key) => ({ outwardIssue: { key } })),
          },
        },
      };
    }
    const labelsPath = /^\/rest\/api\/3\/issue\/([^/]+)\?fields=labels$/.exec(target);
    if (labelsPath && method === 'GET') {
      const issue = this.mustIssue(labelsPath[1]);
      return { status: 200, body: { key: issue.key, fields: { labels: [...issue.labels] } } };
    }
    const issuePath = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(target);
    if (issuePath && method === 'PUT') {
      const issue = this.mustIssue(issuePath[1]);
      if (this.failPriorityWith400 && isRecord(body) && isRecord(body['fields']) && 'priority' in body['fields']) {
        return { status: 400, body: { errorMessages: ['no such priority'] } };
      }
      if (
        isRecord(body) &&
        isRecord(body['fields']) &&
        isRecord(body['fields']['priority']) &&
        typeof body['fields']['priority']['name'] === 'string'
      ) {
        issue.priority = body['fields']['priority']['name'] as string;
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
      .map((issue) => ({ key: issue.key, status: { statusCategory: { key: issue.statusCategory } } }));
    return { status: 200, body: { issues } };
  }

  private createServiceRequest(body: unknown): JiraResponse {
    assert.ok(isRecord(body));
    const failure = this.createFailures.shift();
    if (failure) {
      return { status: failure.status, body: { errorMessages: ['create refused DO-NOT-LOG-MARKER'] } };
    }
    this.seq += 1;
    const key = `SD-${this.seq}`;
    this.issues.push({ key, statusCategory: 'new', property: undefined, labels: [], priority: undefined, links: [] });
    return { status: 201, body: { id: String(this.seq), issueId: String(this.seq), issueKey: key } };
  }
}

class FakeRequestIndex implements RequestIndex {
  gets = 0;
  private entries = new Map<string, string>();

  constructor(
    initial: [string, string][] = [],
    private readonly log?: string[],
  ) {
    for (const [ref, key] of initial) {
      this.entries.set(ref, key);
    }
  }

  async get(ref: string, type: 'request'): Promise<string | undefined> {
    this.gets += 1;
    assert.equal(type, 'request');
    this.log?.push(`index get ${ref}`);
    return this.entries.get(ref);
  }

  async set(ref: string, type: 'request', key: string): Promise<void> {
    assert.equal(type, 'request');
    this.log?.push(`index set ${key}`);
    this.entries.set(ref, key);
  }
}

class FakeLabIndex implements IssueIndex {
  gets = 0;
  private entries = new Map<string, string>();

  constructor(initial: [string, string][] = []) {
    for (const [ref, key] of initial) {
      this.entries.set(ref, key);
    }
  }

  async get(ref: string, type: 'lab' | 'qa'): Promise<string | undefined> {
    this.gets += 1;
    assert.equal(type, 'lab');
    return this.entries.get(ref);
  }

  async set(ref: string, type: 'lab' | 'qa', key: string): Promise<void> {
    assert.equal(type, 'lab');
    this.entries.set(ref, key);
  }
}

function bodyRecord(call: RecordedCall): Record<string, unknown> {
  assert.ok(isRecord(call.body), `${call.method} ${call.path} has no object body`);
  return call.body;
}

function assertBodyHygiene(fake: FakeJira, e: { eventId: string; facilityRef: string }): void {
  for (const call of fake.calls) {
    if (call.body === undefined) {
      continue;
    }
    const text = JSON.stringify(call.body);
    for (const forbidden of [e.eventId, e.facilityRef, CASE_REF]) {
      assert.ok(!text.includes(forbidden), `${call.method} ${call.path} leaked ${forbidden}`);
    }
  }
}

function templateFor(category: Envelope<'service.requestCreated'>['payload']['category']) {
  const found = serviceRequests.find((template) => template.category === category);
  assert.ok(found);
  return found;
}

function requestEvent(
  overrides: {
    category?: Envelope<'service.requestCreated'>['payload']['category'];
    text?: string;
    caseRef?: string | null;
    requestRef?: string;
  } = {},
): Envelope<'service.requestCreated'> {
  const category = overrides.category ?? 'ResultLate';
  const template = templateFor(category);
  return {
    v: 1,
    eventId: 'evt_service_1',
    type: 'service.requestCreated',
    occurredAt: '2026-12-10T08:00:00.000Z',
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: {
      requestRef: overrides.requestRef ?? REQUEST_REF,
      category,
      caseRef: overrides.caseRef === undefined ? CASE_REF : overrides.caseRef,
      text: overrides.text ?? template.text,
    },
  };
}

function statusEvent(status: 'Open' | 'Resolved', at: string): Envelope<'service.statusChanged'> {
  return {
    v: 1,
    eventId: 'evt_service_2',
    type: 'service.statusChanged',
    occurredAt: at,
    facilityRef: 'fac_0123456789abcdef',
    synthetic: true,
    source: 'demo-county',
    payload: { requestRef: REQUEST_REF, status, at },
  };
}

async function captureError(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail('expected a throw');
}

describe('preferredTransition', () => {
  it('picks Resolved over an earlier Canceled for done, case-insensitively', () => {
    const transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'resolved' },
    ];
    assert.equal(preferredTransition(transitions, 'done')?.id, 'resolved-id');
    assert.equal(
      preferredTransition([{ id: 'done-id', toCategory: 'done', toName: 'DONE' }], 'done')?.id,
      'done-id',
    );
  });

  it('picks Open or To Do for new, and falls back to the first in category', () => {
    const transitions = [
      { id: 'triage-id', toCategory: 'new', toName: 'Triaged' },
      { id: 'open-id', toCategory: 'new', toName: 'Open' },
    ];
    assert.equal(preferredTransition(transitions, 'new')?.id, 'open-id');
    const fallback = [
      { id: 'first-id', toCategory: 'new', toName: 'Triaged' },
      { id: 'second-id', toCategory: 'new', toName: 'Intake' },
    ];
    assert.equal(preferredTransition(fallback, 'new')?.id, 'first-id');
    assert.equal(preferredTransition(fallback, 'done'), undefined);
  });
});

describe('applyRequestCreated', () => {
  it('creates through the JSM endpoint, indexes before the property PUT, labels and links the lab item', async () => {
    const log: string[] = [];
    const fake = new FakeJira(log);
    const requests = new FakeRequestIndex([], log);
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'created');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      [
        'POST /rest/api/3/search/jql',
        'POST /rest/servicedeskapi/request',
        'GET /rest/api/3/issue/SD-101/properties/tabibu',
        'PUT /rest/api/3/issue/SD-101/properties/tabibu',
        'GET /rest/api/3/issue/SD-101?fields=priority,labels,issuelinks',
        'PUT /rest/api/3/issue/SD-101',
        'PUT /rest/api/3/issue/SD-101',
        'POST /rest/api/3/issueLink',
      ],
    );
    assert.equal(
      bodyRecord(fake.calls[0] as RecordedCall)['jql'],
      `project = "SDP" AND issue.property[tabibu].ref = "${REQUEST_REF}" AND issue.property[tabibu].type = "request"`,
    );
    assert.deepEqual(bodyRecord(fake.calls[1] as RecordedCall), {
      serviceDeskId: '42',
      requestTypeId: '7',
      requestFieldValues: {
        summary: `Result is late · ${REQUEST_REF}`,
        description: templateFor('ResultLate').text,
      },
    });
    assert.deepEqual(bodyRecord(fake.calls[3] as RecordedCall), {
      ref: REQUEST_REF,
      type: 'request',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });
    assert.deepEqual(bodyRecord(fake.calls[5] as RecordedCall), {
      update: { labels: [{ add: 'tabibu' }, { add: 'tabibu-service' }, { add: 'tabibu-demo' }] },
    });
    assert.deepEqual(bodyRecord(fake.calls[6] as RecordedCall), { fields: { priority: { name: 'Medium' } } });
    assert.deepEqual(bodyRecord(fake.calls[7] as RecordedCall), {
      type: { name: 'Relates' },
      inwardIssue: { key: 'SD-101' },
      outwardIssue: { key: 'LAB-1' },
    });
    assert.ok(log.indexOf('index set SD-101') < log.indexOf('jira PUT /rest/api/3/issue/SD-101/properties/tabibu'));
    assert.equal(await requests.get(REQUEST_REF, 'request'), 'SD-101');
    assertBodyHygiene(fake, e);
  });

  it('still returns created when the priority PUT answers 400', async () => {
    const fake = new FakeJira();
    fake.failPriorityWith400 = true;
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), CFG, e), 'created');
    assert.equal(fake.issues.length, 1);
    assertBodyHygiene(fake, e);
  });

  it('files a ResultLate request under the mapped request type id', async () => {
    const fake = new FakeJira();
    const cfg = { ...CFG, requestTypeIds: { ResultLate: '99' } };
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), cfg, e), 'created');
    const create = fake.calls.find((call) => call.method === 'POST' && call.path === '/rest/servicedeskapi/request');
    assert.ok(create);
    assert.equal(bodyRecord(create)['requestTypeId'], '99');
    assertBodyHygiene(fake, e);
  });

  it('retries a 400 on the mapped type once under the fallback type, logging category and status only', async () => {
    const fake = new FakeJira();
    fake.createFailures = [{ status: 400 }];
    const cfg = { ...CFG, requestTypeIds: { ResultLate: '99' } };
    const e = requestEvent();
    const logs: string[] = [];
    assert.equal(
      await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), cfg, e, (line) => logs.push(line)),
      'created',
    );
    const creates = fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/servicedeskapi/request');
    assert.equal(creates.length, 2);
    assert.equal(bodyRecord(creates[0] as RecordedCall)['requestTypeId'], '99');
    assert.deepEqual(bodyRecord(creates[1] as RecordedCall), {
      serviceDeskId: '42',
      requestTypeId: '7',
      requestFieldValues: {
        summary: `Result is late · ${REQUEST_REF}`,
        description: templateFor('ResultLate').text,
      },
    });
    assert.deepEqual(logs, [
      'request type for ResultLate refused the request (status 400); retrying under the fallback type',
    ]);
    assert.doesNotMatch(logs.join('\n'), /DO-NOT-LOG-MARKER|create refused/);
    assert.equal(fake.issues.length, 1);
    assertBodyHygiene(fake, e);
  });

  it('makes no retry on a 400 when no type is mapped for the category', async () => {
    const fake = new FakeJira();
    fake.createFailures = [{ status: 400 }];
    const error = await captureError(async () => {
      await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), CFG, requestEvent(), (line) => line);
    });
    assert.match(error.message, /create service request failed with status 400/);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 1);
  });

  it('makes no retry on a 500 on the mapped type', async () => {
    const fake = new FakeJira();
    fake.createFailures = [{ status: 500 }];
    const cfg = { ...CFG, requestTypeIds: { ResultLate: '99' } };
    const error = await captureError(async () => {
      await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), cfg, requestEvent(), (line) => line);
    });
    assert.match(error.message, /create service request failed with status 500/);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 1);
  });

  it('makes exactly two create calls when both attempts answer 400', async () => {
    const fake = new FakeJira();
    fake.createFailures = [{ status: 400 }, { status: 400 }];
    const cfg = { ...CFG, requestTypeIds: { ResultLate: '99' } };
    const error = await captureError(async () => {
      await applyRequestCreated(fake, new FakeRequestIndex(), new FakeLabIndex(), cfg, requestEvent(), (line) => line);
    });
    assert.match(error.message, /create service request failed with status 400/);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 2);
    assert.equal(fake.issues.length, 0);
  });

  it('refuses a bad mapped request type id before any call, even for another category', async () => {
    for (const requestTypeIds of [{ ResultLate: '99a' }, { Feedback: 'bad' }]) {
      const fake = new FakeJira();
      const requests = new FakeRequestIndex();
      const error = await captureError(async () => {
        await applyRequestCreated(fake, requests, new FakeLabIndex(), { ...CFG, requestTypeIds }, requestEvent());
      });
      assert.match(error.message, /invalid request type id/);
      assert.equal(fake.calls.length, 0);
      assert.equal(requests.gets, 0);
    }
  });

  it('creates without a link when no lab item is indexed for the caseRef', async () => {
    const fake = new FakeJira();
    const labs = new FakeLabIndex();
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, new FakeRequestIndex(), labs, CFG, e), 'created');
    assert.equal(labs.gets, 1);
    assert.ok(!fake.calls.some((call) => call.path === '/rest/api/3/issueLink'));
    assertBodyHygiene(fake, e);
  });

  it('creates without a link and without a lab lookup when caseRef is null', async () => {
    const fake = new FakeJira();
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent({ caseRef: null });
    assert.equal(await applyRequestCreated(fake, new FakeRequestIndex(), labs, CFG, e), 'created');
    assert.equal(labs.gets, 0);
    assert.ok(!fake.calls.some((call) => call.path === '/rest/api/3/issueLink'));
    assertBodyHygiene(fake, e);
  });

  it('creates nothing on a repeat event found through the index', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'created');
    const before = fake.calls.length;
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'exists');
    assert.deepEqual(
      fake.calls.slice(before).map((call) => `${call.method} ${call.path}`),
      [
        'GET /rest/api/3/issue/SD-101?fields=status',
        'GET /rest/api/3/issue/SD-101/properties/tabibu',
        'GET /rest/api/3/issue/SD-101?fields=priority,labels,issuelinks',
      ],
    );
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 1);
    assertBodyHygiene(fake, e);
  });

  it('a retry after the label PUT failed adds the tabibu-service label, with no second request', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent();
    fake.failNextLabelPut = true;
    const error = await captureError(async () => {
      await applyRequestCreated(fake, requests, labs, CFG, e);
    });
    assert.match(error.message, /status 500/);
    const stored = fake.issues[0];
    assert.ok(stored);
    assert.ok(!stored.labels.includes('tabibu-service'));

    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'exists');
    assert.ok(stored.labels.includes('tabibu-service'));
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 1);
  });

  it('a retry after the property PUT failed completes the request whole, with one link', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent();
    fake.failNextPropertyPut = true;
    const error = await captureError(async () => {
      await applyRequestCreated(fake, requests, labs, CFG, e);
    });
    assert.match(error.message, /status 500/);
    const stored = fake.issues[0];
    assert.ok(stored);
    assert.equal(stored.property, undefined);
    assert.equal(await requests.get(REQUEST_REF, 'request'), stored.key);

    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'exists');
    assert.deepEqual(stored.property, {
      ref: REQUEST_REF,
      type: 'request',
      synthetic: true,
      lastEventAt: e.occurredAt,
      history: [],
    });
    assert.ok(stored.labels.includes('tabibu'));
    assert.ok(stored.labels.includes('tabibu-service'));
    assert.equal(stored.priority, 'Medium');
    assert.deepEqual(stored.links, ['LAB-1']);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/servicedeskapi/request').length, 1);
    assert.equal(fake.calls.filter((call) => call.path === '/rest/api/3/issueLink').length, 1);

    // One more retry: still exactly one link, and no writes at all.
    const before = fake.calls.length;
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'exists');
    assert.deepEqual(stored.links, ['LAB-1']);
    assert.ok(fake.calls.slice(before).every((call) => call.method === 'GET'));
  });

  it('a retry of a complete request makes reads only', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const labs = new FakeLabIndex([[CASE_REF, 'LAB-1']]);
    const e = requestEvent();
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'created');
    const before = fake.calls.length;
    assert.equal(await applyRequestCreated(fake, requests, labs, CFG, e), 'exists');
    const retryCalls = fake.calls.slice(before);
    assert.ok(retryCalls.length > 0);
    assert.ok(
      retryCalls.every((call) => call.method === 'GET'),
      retryCalls.map((call) => `${call.method} ${call.path}`).join(', '),
    );
  });

  it('refuses text differing from every template by one character, leaking nothing', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const template = templateFor('ResultLate');
    const altered = `${template.text.slice(0, -1)}!`;
    const e = requestEvent({ text: altered });
    const error = await captureError(async () => {
      await applyRequestCreated(fake, requests, new FakeLabIndex(), CFG, e);
    });
    assert.equal(error.message, 'request text is not a known template');
    assert.ok(!error.message.includes(altered));
    assert.ok(!error.message.includes('more than a week'));
    assert.equal(fake.calls.length, 0);
    assert.equal(requests.gets, 0);
  });

  it('refuses a template text under the wrong category, leaking nothing', async () => {
    const fake = new FakeJira();
    const requests = new FakeRequestIndex();
    const feedback = templateFor('Feedback');
    const e = requestEvent({ category: 'ResultLate', text: feedback.text });
    const error = await captureError(async () => {
      await applyRequestCreated(fake, requests, new FakeLabIndex(), CFG, e);
    });
    assert.equal(error.message, 'request text is not a known template');
    assert.ok(!error.message.includes(feedback.text));
    assert.ok(!error.message.includes('reception team'));
    assert.equal(fake.calls.length, 0);
    assert.equal(requests.gets, 0);
  });

  it('refuses bad ids and refs before any call', async () => {
    const cases: { name: string; run: (fake: FakeJira, requests: FakeRequestIndex) => Promise<unknown> }[] = [
      {
        name: 'service desk id',
        run: (fake, requests) => applyRequestCreated(fake, requests, new FakeLabIndex(), { ...CFG, serviceDeskId: '42a' }, requestEvent()),
      },
      {
        name: 'request type id too long',
        run: (fake, requests) =>
          applyRequestCreated(fake, requests, new FakeLabIndex(), { ...CFG, requestTypeId: '12345678901' }, requestEvent()),
      },
      {
        name: 'request ref',
        run: (fake, requests) =>
          applyRequestCreated(fake, requests, new FakeLabIndex(), CFG, requestEvent({ requestRef: 'req_123" OR project = X' })),
      },
      {
        name: 'case ref',
        run: (fake, requests) =>
          applyRequestCreated(fake, requests, new FakeLabIndex(), CFG, requestEvent({ caseRef: 'case_bad' })),
      },
    ];
    for (const scenario of cases) {
      const fake = new FakeJira();
      const requests = new FakeRequestIndex();
      const error = await captureError(async () => {
        await scenario.run(fake, requests);
      });
      assert.ok(error.message.startsWith('invalid'), `${scenario.name}: ${error.message}`);
      assert.equal(fake.calls.length, 0, scenario.name);
      assert.equal(requests.gets, 0, scenario.name);
    }
  });
});

describe('applyRequestStatusChanged', () => {
  it('moves Resolved to done and updates lastEventAt, with no comment', async () => {
    const fake = new FakeJira();
    fake.seedRequest(REQUEST_REF, { statusCategory: 'new', lastEventAt: '2026-12-10T08:00:00.000Z' });
    const index = new FakeRequestIndex([[REQUEST_REF, 'SD-1']]);
    const e = statusEvent('Resolved', '2026-12-12T08:00:00.000Z');
    assert.equal(await applyRequestStatusChanged(fake, index, CFG, e), 'updated');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      [
        'GET /rest/api/3/issue/SD-1?fields=status',
        'GET /rest/api/3/issue/SD-1/properties/tabibu',
        'GET /rest/api/3/issue/SD-1/transitions',
        'POST /rest/api/3/issue/SD-1/transitions',
        'PUT /rest/api/3/issue/SD-1/properties/tabibu',
      ],
    );
    assert.deepEqual(bodyRecord(fake.calls[3] as RecordedCall), { transition: { id: 'done-id' } });
    assert.deepEqual(bodyRecord(fake.calls[4] as RecordedCall), {
      ref: REQUEST_REF,
      type: 'request',
      synthetic: true,
      lastEventAt: '2026-12-12T08:00:00.000Z',
      history: [],
    });
    assert.equal(fake.issues[0]?.statusCategory, 'done');
    assert.ok(!fake.calls.some((call) => call.path.endsWith('/comment')));
    assertBodyHygiene(fake, e);
  });

  it('moves Resolved to the Resolved transition rather than an earlier Canceled one', async () => {
    const fake = new FakeJira();
    fake.seedRequest(REQUEST_REF, { statusCategory: 'new', lastEventAt: '2026-12-10T08:00:00.000Z' });
    fake.transitions = [
      { id: 'cancel-id', toCategory: 'done', toName: 'Canceled' },
      { id: 'resolved-id', toCategory: 'done', toName: 'Resolved' },
    ];
    const index = new FakeRequestIndex([[REQUEST_REF, 'SD-1']]);
    const e = statusEvent('Resolved', '2026-12-12T08:00:00.000Z');
    assert.equal(await applyRequestStatusChanged(fake, index, CFG, e), 'updated');
    const transitionPost = fake.calls.find(
      (call) => call.method === 'POST' && call.path === '/rest/api/3/issue/SD-1/transitions',
    );
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), { transition: { id: 'resolved-id' } });
    assertBodyHygiene(fake, e);
  });

  it('moves Open to new', async () => {
    const fake = new FakeJira();
    fake.seedRequest(REQUEST_REF, { statusCategory: 'indeterminate', lastEventAt: '2026-12-10T08:00:00.000Z' });
    const index = new FakeRequestIndex([[REQUEST_REF, 'SD-1']]);
    const e = statusEvent('Open', '2026-12-12T08:00:00.000Z');
    assert.equal(await applyRequestStatusChanged(fake, index, CFG, e), 'updated');
    const transitionPost = fake.calls.find(
      (call) => call.method === 'POST' && call.path === '/rest/api/3/issue/SD-1/transitions',
    );
    assert.ok(transitionPost);
    assert.deepEqual(bodyRecord(transitionPost), { transition: { id: 'new-id' } });
    assert.equal(fake.issues[0]?.statusCategory, 'new');
    assertBodyHygiene(fake, e);
  });

  it('is stale and writes nothing when at is older than lastEventAt', async () => {
    const fake = new FakeJira();
    fake.seedRequest(REQUEST_REF, { statusCategory: 'new', lastEventAt: '2026-12-15T08:00:00.000Z' });
    const index = new FakeRequestIndex([[REQUEST_REF, 'SD-1']]);
    const e = statusEvent('Resolved', '2026-12-12T08:00:00.000Z');
    assert.equal(await applyRequestStatusChanged(fake, index, CFG, e), 'stale');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['GET /rest/api/3/issue/SD-1?fields=status', 'GET /rest/api/3/issue/SD-1/properties/tabibu'],
    );
    assertBodyHygiene(fake, e);
  });

  it('returns no-request and writes nothing for an unknown request', async () => {
    const fake = new FakeJira();
    const e = statusEvent('Resolved', '2026-12-12T08:00:00.000Z');
    assert.equal(await applyRequestStatusChanged(fake, new FakeRequestIndex(), CFG, e), 'no-request');
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['POST /rest/api/3/search/jql'],
    );
    assertBodyHygiene(fake, e);
  });
});
