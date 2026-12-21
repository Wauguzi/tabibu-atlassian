import assert from 'node:assert/strict';

import type { JiraClient, JiraResponse, Route } from '../jira/client';
import type { ServicesConfig } from '../jira/services';
import { getRequestContext, suggestReply } from './services-triage';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Handler = (method: string, path: string, body: unknown) => JiraResponse | undefined;

class Fake implements JiraClient {
  calls: Call[] = [];
  constructor(private readonly handler: Handler) {}
  async call(method: 'GET' | 'POST' | 'PUT', path: Route, body?: unknown): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body });
    const res = this.handler(method, path.value, body);
    if (!res) throw new Error(`unexpected call ${method} ${path.value}`);
    return res;
  }
}

const adf = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })),
});

const CONFIG: ServicesConfig = { serviceDeskId: '2', requestTypeId: '10', projectKey: 'TSVC' };
const REQUEST_REF = 'req_0123456789abcdef';

function requestIssue(labels: string[] = ['tabibu', 'tabibu-service'], linked = true): JiraResponse {
  return {
    status: 200,
    body: {
      key: 'TSVC-3',
      fields: {
        summary: `Result is late · ${REQUEST_REF}`,
        status: { name: 'Waiting for customer' },
        created: '2026-12-18T09:00:00.000+0000',
        labels,
        description: adf('My lab result is taking longer than expected.'),
        issuelinks: linked ? [{ outwardIssue: { key: 'TLAB-7' } }] : [],
        comment: { comments: [{ body: adf('A comment the agent must never see.') }] },
      },
    },
  };
}

function labIssue(): JiraResponse {
  return {
    status: 200,
    body: {
      key: 'TLAB-7',
      fields: {
        status: { name: 'In Progress' },
        duedate: '2026-12-20',
        summary: 'A lab summary the agent must never see',
        description: adf('Lab description the agent must never see.'),
      },
    },
  };
}

function requestJira(res: JiraResponse = requestIssue(), withLab = true): Fake {
  return new Fake((method, path) => {
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/TSVC-3?')) return res;
    if (withLab && method === 'GET' && path.startsWith('/rest/api/3/issue/TLAB-7?')) return labIssue();
    if (method === 'POST' && path === '/rest/servicedeskapi/request/TSVC-3/comment') return { status: 201, body: {} };
    return undefined;
  });
}

describe('patient services triage actions', () => {
  it('returns the request context with only the lab status and due date', async () => {
    const jira = requestJira();
    const out = JSON.parse(await getRequestContext(jira, CONFIG, { issueKey: 'TSVC-3' })) as {
      request: Record<string, string>;
      labItem: Record<string, string> | null;
    };
    assert.equal(out.request['key'], 'TSVC-3');
    assert.equal(out.request['category'], 'Result is late');
    assert.equal(out.request['status'], 'Waiting for customer');
    assert.match(String(out.request['text']), /taking longer than expected/);
    assert.deepEqual(out.labItem, { status: 'In Progress', due: '2026-12-20' });
    const labCall = jira.calls.find((c) => c.path.startsWith('/rest/api/3/issue/TLAB-7?'));
    assert.equal(labCall?.path, '/rest/api/3/issue/TLAB-7?fields=status,duedate');
    const json = JSON.stringify(out);
    assert.doesNotMatch(json, new RegExp(REQUEST_REF));
    assert.doesNotMatch(json, /must never see/);
    assert.doesNotMatch(json, /comment/i);
  });

  it('caps the request text at 1000 characters', async () => {
    const res = requestIssue();
    const fields = (res.body as { fields: Record<string, unknown> }).fields;
    fields['description'] = adf('x'.repeat(1500));
    fields['issuelinks'] = [];
    const out = JSON.parse(await getRequestContext(requestJira(res, false), CONFIG, { issueKey: 'TSVC-3' })) as {
      request: { text: string };
      labItem: unknown;
    };
    assert.equal(out.request.text.length, 1000);
    assert.equal(out.labItem, null);
  });

  it('blocks a work item that is not a Tabibu patient request, with no further call', async () => {
    const jira = requestJira(requestIssue(['tabibu']));
    const out = await getRequestContext(jira, CONFIG, { issueKey: 'TSVC-3' });
    assert.match(out, /is not a Tabibu patient request/);
    assert.equal(jira.calls.length, 1);
  });

  it('lists the open requests when no work item is given', async () => {
    const jira = new Fake((method, path) =>
      method === 'POST' && path === '/rest/api/3/search/jql'
        ? {
            status: 200,
            body: {
              issues: [
                { key: 'TSVC-3', fields: { summary: `Result is late · ${REQUEST_REF}`, status: { name: 'Open' }, created: 'c1' } },
                { key: 'TSVC-4', fields: { summary: 'Feedback · req_fedcba9876543210', status: { name: 'Open' }, created: 'c2' } },
              ],
            },
          }
        : undefined,
    );
    const out = JSON.parse(await getRequestContext(jira, CONFIG, {})) as {
      openRequests: { key: string; category: string }[];
    };
    assert.deepEqual(
      out.openRequests.map((r) => [r.key, r.category]),
      [
        ['TSVC-3', 'Result is late'],
        ['TSVC-4', 'Feedback'],
      ],
    );
    const body = jira.calls[0]?.body as { jql: string; maxResults: number };
    assert.match(body.jql, /project = "TSVC" AND labels = "tabibu-service"/);
    assert.equal(body.maxResults, 10);
    assert.doesNotMatch(JSON.stringify(out), /req_[0-9a-f]{16}/);
  });

  it('answers not set up and calls nothing without a config', async () => {
    const jira = requestJira();
    assert.match(await getRequestContext(jira, undefined, { issueKey: 'TSVC-3' }), /not set up/);
    assert.equal(jira.calls.length, 0);
  });

  it('saves the reply as an internal comment with the fixed first line, whatever the payload says', async () => {
    const jira = requestJira();
    const out = JSON.parse(
      await suggestReply(jira, { issueKey: 'TSVC-3', reply: 'We are sorry for the wait.', public: true }),
    ) as Record<string, unknown>;
    const comment = jira.calls.find((c) => c.path === '/rest/servicedeskapi/request/TSVC-3/comment');
    assert.equal(comment?.method, 'POST');
    assert.deepEqual(comment?.body, {
      body: 'AI suggestion, drafted by Rovo. Not sent to the patient: a staff member checks it and writes the reply.\n\nWe are sorry for the wait.',
      public: false,
    });
    assert.equal(out['saved'], 'internal-comment');
    assert.equal(out['public'], false);
    assert.equal(out['next'], 'A staff member reviews it and replies to the patient.');
  });

  it('writes no comment when the work item is not a Tabibu patient request', async () => {
    const jira = requestJira(requestIssue(['tabibu']));
    const out = await suggestReply(jira, { issueKey: 'TSVC-3', reply: 'We are sorry for the wait.' });
    assert.match(out, /is not a Tabibu patient request/);
    assert.equal(jira.calls.some((c) => c.method === 'POST'), false);
  });

  it('needs a key and reply text, and caps the reply at 2000 characters', async () => {
    const jira = requestJira();
    assert.match(await suggestReply(jira, { reply: 'Hello.' }), /which patient request/);
    assert.match(await suggestReply(jira, { issueKey: 'TSVC-3', reply: '  ' }), /needs its text/);
    assert.match(await suggestReply(jira, { issueKey: 'TSVC-3', reply: 'x'.repeat(2001) }), /too long/);
    assert.match(await suggestReply(jira, { issueKey: 'TSVC-3 OR 1=1', reply: 'Hello.' }), /which patient request/);
    assert.equal(jira.calls.length, 0);
  });
});
