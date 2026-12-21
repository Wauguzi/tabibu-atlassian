import assert from 'node:assert/strict';

import type { JiraClient, JiraResponse, Route } from '../jira/client';
import { draftQaReview, listTurnaroundRisk, summariseAgreement } from './lab-qa';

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

const CFG = { projectKey: 'TLAB' };
const NOW = new Date('2026-12-18T13:27:00.000Z');

const adf = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

function labIssue(key: string, summary: string, statusName: string, duedate: string): unknown {
  return { key, fields: { summary, status: { name: statusName }, duedate, labels: ['tabibu'] } };
}

function qaIssue(key: string, statusName: string, band: string | undefined): unknown {
  return {
    key,
    fields: {
      summary: `QA review · case_0123456789abcdef`,
      status: { name: statusName },
      description: adf(
        band === undefined
          ? 'The signed result disagreed with the pre-read.'
          : `The signed result disagreed with a ${band}-confidence pre-read. Review it in the monthly QA review.`,
      ),
      created: '2026-12-10T10:00:00.000Z',
    },
  };
}

function jqlOf(fake: Fake, index: number): string {
  return String((fake.calls[index]?.body as { jql: string }).jql);
}

function turnaroundFake(): Fake {
  return new Fake((method, path) =>
    method === 'POST' && path === '/rest/api/3/search/jql'
      ? {
          status: 200,
          body: {
            issues: [
              labIssue('TLAB-11', 'Histopathology examination · case_0123456789abcdef', 'In Progress', '2026-12-15'),
              labIssue('TLAB-12', 'Basic microscopy panel · case_fedcba9876543210', 'To Do', '2026-12-18'),
              labIssue('TLAB-13', 'Haematology · case_0123456789abcde1', 'To Do', '2026-12-19'),
            ],
          },
        }
      : undefined,
  );
}

function confluence(spaceFound = true): Fake {
  return new Fake((method, path) => {
    if (method === 'GET' && path.startsWith('/wiki/api/v2/spaces?')) {
      return { status: 200, body: { results: spaceFound ? [{ id: '42', key: 'TABIBU' }] : [] } };
    }
    if (method === 'POST' && path === '/wiki/api/v2/pages') {
      return { status: 200, body: { id: '9001', _links: { base: 'https://example.test/wiki', editui: '/pages/edit-v2/9001' } } };
    }
    if (method === 'POST' && path === '/wiki/rest/api/content/9001/label') {
      return { status: 200, body: {} };
    }
    return undefined;
  });
}

describe('listTurnaroundRisk', () => {
  it('lists lab items in the window with risk wording and no case reference in test', async () => {
    const fake = turnaroundFake();
    const out = JSON.parse(await listTurnaroundRisk(fake, CFG, {}, NOW)) as {
      asOf: string;
      withinDays: number;
      items: { key: string; test: string; status: string; due: string; risk: string }[];
    };
    assert.equal(out.asOf, '2026-12-18');
    assert.equal(out.withinDays, 2);
    assert.deepEqual(out.items, [
      { key: 'TLAB-11', test: 'Histopathology examination', status: 'In Progress', due: '2026-12-15', risk: 'overdue by 3 days' },
      { key: 'TLAB-12', test: 'Basic microscopy panel', status: 'To Do', due: '2026-12-18', risk: 'due today' },
      { key: 'TLAB-13', test: 'Haematology', status: 'To Do', due: '2026-12-19', risk: 'due in 1 day' },
    ]);
    for (const item of out.items) {
      assert.doesNotMatch(item.test, /case_/);
    }
    const jql = jqlOf(fake, 0);
    assert.match(jql, /project = "TLAB"/);
    assert.match(jql, /labels = "tabibu"/);
    assert.match(jql, /labels != "tabibu-qa"/);
    assert.match(jql, /statusCategory != Done/);
    assert.match(jql, /duedate <= "2026-12-20"/);
    assert.match(jql, /ORDER BY duedate ASC/);
    assert.equal((fake.calls[0]?.body as { maxResults: number }).maxResults, 50);
  });

  it('counts today in Nairobi, not UTC', async () => {
    // 22:00 UTC is 01:00 the next day in Nairobi.
    const now = new Date('2026-12-19T22:00:00.000Z');
    const fake = new Fake((method, path) =>
      method === 'POST' && path === '/rest/api/3/search/jql'
        ? {
            status: 200,
            body: {
              issues: [
                labIssue('TLAB-31', 'Histopathology examination · case_0123456789abcdef', 'To Do', '2026-12-20'),
              ],
            },
          }
        : undefined,
    );
    const out = JSON.parse(await listTurnaroundRisk(fake, CFG, {}, now)) as {
      asOf: string;
      items: { risk: string }[];
    };
    assert.equal(out.asOf, '2026-12-20');
    assert.equal(out.items[0]?.risk, 'due today');
    assert.match(jqlOf(fake, 0), /duedate <= "2026-12-22"/);
  });

  it('says when the turnaround window is capped at fifty', async () => {
    const fake = new Fake((method, path) =>
      method === 'POST' && path === '/rest/api/3/search/jql'
        ? {
            status: 200,
            body: {
              issues: Array.from({ length: 50 }, (_, i) =>
                labIssue(`TLAB-4${i}`, 'Histopathology examination · case_x', 'To Do', '2026-12-18'),
              ),
            },
          }
        : undefined,
    );
    const out = JSON.parse(await listTurnaroundRisk(fake, CFG, {}, NOW)) as Record<string, unknown>;
    assert.equal(out['note'], 'showing the first 50');
  });

  it('refuses a bad withinDays before any call', async () => {
    for (const withinDays of [15, -1, 1.5, 'abc']) {
      const fake = turnaroundFake();
      const out = await listTurnaroundRisk(fake, CFG, { withinDays }, NOW);
      assert.match(out, /withinDays/);
      assert.equal(fake.calls.length, 0, String(withinDays));
    }
  });

  it('answers not set up and calls nothing when there is no config', async () => {
    const fake = turnaroundFake();
    assert.equal(await listTurnaroundRisk(fake, undefined, {}, NOW), 'Tabibu is not set up on this site yet.');
    assert.equal(fake.calls.length, 0);
  });
});

function agreementFake(agreed: number, qa: unknown[]): Fake {
  return new Fake((method, path, body) => {
    if (method === 'GET' && path.startsWith('/rest/api/3/issue/') && path.endsWith('/properties/tabibu')) {
      return {
        status: 200,
        body: {
          value: {
            ref: 'case_0123456789abcdef',
            type: 'lab',
            synthetic: true,
            lastEventAt: '2026-12-05T09:00:00.000Z',
            history: [
              { stage: 'PathologistRequested', at: '2026-11-20T08:00:00.000Z' },
              { stage: 'ReportSigned', at: '2026-12-05T09:00:00.000Z' },
            ],
          },
        },
      };
    }
    if (method !== 'POST' || path !== '/rest/api/3/search/jql') {
      return undefined;
    }
    const jql = String((body as { jql: string }).jql);
    if (jql.includes('preread-agreed')) {
      return {
        status: 200,
        body: {
          issues: Array.from({ length: agreed }, (_, i) => ({
            key: `TLAB-A${i}`,
            fields: { created: '2026-11-20T08:00:00.000Z' },
          })),
        },
      };
    }
    if (jql.includes('tabibu-qa')) {
      return { status: 200, body: { issues: qa } };
    }
    return undefined;
  });
}

describe('summariseAgreement', () => {
  it('counts agreement, rates it, and bands the QA items including Not stated', async () => {
    const fake = agreementFake(2, [
      qaIssue('TLAB-21', 'In Progress', 'High'),
      qaIssue('TLAB-22', 'Done', 'Low'),
      qaIssue('TLAB-23', 'To Do', undefined),
    ]);
    const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2026-12' }, NOW)) as Record<string, unknown>;
    // The agreed cases were created in November but compared in December;
    // disagreements are the QA items, so they match the band sum.
    assert.deepEqual(out, {
      month: '2026-12',
      compared: 5,
      agreed: 2,
      disagreed: 3,
      agreementRate: 40,
      byBand: { Low: 1, Medium: 0, High: 1, 'Not stated': 1 },
      qaItems: [
        { key: 'TLAB-21', status: 'In Progress', band: 'High' },
        { key: 'TLAB-22', status: 'Done', band: 'Low' },
        { key: 'TLAB-23', status: 'To Do', band: 'Not stated' },
      ],
    });
    assert.match(jqlOf(fake, 0), /created >= "2026-12-01" AND created < "2027-01-01"/);
  });

  it('counts every page, not a total the search does not return', async () => {
    const agreedPage = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        key: `TLAB-A${from + i}`,
        fields: { created: '2026-11-20T08:00:00.000Z' },
      }));
    const fake = new Fake((method, path, body) => {
      if (method === 'GET' && path.endsWith('/properties/tabibu')) {
        return {
          status: 200,
          body: { value: { history: [{ stage: 'ReportSigned', at: '2026-12-05T09:00:00.000Z' }] } },
        };
      }
      if (method !== 'POST' || path !== '/rest/api/3/search/jql') return undefined;
      const req = body as { jql: string; nextPageToken?: string };
      if (req.jql.includes('preread-agreed')) {
        return req.nextPageToken === 'p2'
          ? { status: 200, body: { issues: agreedPage(100, 30) } }
          : { status: 200, body: { issues: agreedPage(0, 100), nextPageToken: 'p2' } };
      }
      return { status: 200, body: { issues: [] } };
    });
    const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2026-12' }, NOW)) as Record<string, unknown>;
    assert.equal(out['agreed'], 130);
    assert.equal(out['compared'], 130);
  });

  it('defaults to the current Nairobi month and gives a null rate at zero compared', async () => {
    const fake = agreementFake(0, []);
    const out = JSON.parse(await summariseAgreement(fake, CFG, {}, NOW)) as Record<string, unknown>;
    assert.equal(out['month'], '2026-12');
    assert.equal(out['compared'], 0);
    assert.equal(out['agreementRate'], null);
    assert.deepEqual(out['byBand'], { Low: 0, Medium: 0, High: 0, 'Not stated': 0 });
    assert.deepEqual(out['qaItems'], []);
  });

  it('says when the QA search is capped at a hundred', async () => {
    const qa = Array.from({ length: 101 }, (_, i) => qaIssue(`TLAB-Q${i}`, 'To Do', 'Low'));
    const fake = agreementFake(0, qa);
    const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2026-12' }, NOW)) as Record<string, unknown>;
    assert.equal(out['note'], 'showing the first 100 QA items');
    assert.equal(out['disagreed'], 101);
    assert.equal((out['qaItems'] as unknown[]).length, 100);
  });

  it('counts disagreements past the first hundred, over every QA page', async () => {
    const qaPage = (from: number, bands: string[]) =>
      bands.map((band, i) => qaIssue(`TLAB-Q${from + i}`, 'To Do', band));
    const fake = new Fake((method, path, body) => {
      if (method === 'GET' && path.endsWith('/properties/tabibu')) {
        return { status: 200, body: { value: { history: [{ stage: 'ReportSigned', at: '2026-12-05T09:00:00.000Z' }] } } };
      }
      if (method !== 'POST' || path !== '/rest/api/3/search/jql') return undefined;
      const req = body as { jql: string; nextPageToken?: string };
      if (req.jql.includes('preread-agreed')) {
        return {
          status: 200,
          body: {
            issues: Array.from({ length: 100 }, (_, i) => ({
              key: `TLAB-A${i}`,
              fields: { created: '2026-11-20T08:00:00.000Z' },
            })),
          },
        };
      }
      if (req.jql.includes('tabibu-qa')) {
        return req.nextPageToken === 'q2'
          ? { status: 200, body: { issues: qaPage(100, [...Array(50).fill('Medium'), ...Array(50).fill('High')]) } }
          : { status: 200, body: { issues: qaPage(0, Array(100).fill('Low')), nextPageToken: 'q2' } };
      }
      return undefined;
    });
    const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2026-12' }, NOW)) as Record<string, unknown>;
    assert.equal(out['agreed'], 100);
    assert.equal(out['disagreed'], 200);
    assert.equal(out['compared'], 300);
    assert.equal(out['agreementRate'], 33.3);
    assert.deepEqual(out['byBand'], { Low: 100, Medium: 50, High: 50, 'Not stated': 0 });
    assert.equal((out['qaItems'] as unknown[]).length, 100);
    assert.equal(out['note'], 'showing the first 100 QA items');
  });

  it('gives no rate when either count stops at its page limit', async () => {
    for (const cappedLabel of ['preread-agreed', 'tabibu-qa']) {
      const fake = new Fake((method, path, body) => {
        if (method === 'GET' && path.endsWith('/properties/tabibu')) {
          return { status: 200, body: { value: { history: [{ stage: 'ReportSigned', at: '2026-12-05T09:00:00.000Z' }] } } };
        }
        if (method !== 'POST' || path !== '/rest/api/3/search/jql') return undefined;
        const req = body as { jql: string };
        const isAgreed = req.jql.includes('preread-agreed');
        const issue = isAgreed
          ? { key: 'TLAB-A1', fields: { created: '2026-11-20T08:00:00.000Z' } }
          : qaIssue('TLAB-Q1', 'To Do', 'Low');
        const more = req.jql.includes(cappedLabel) ? { nextPageToken: 'more' } : {};
        return { status: 200, body: { issues: [issue], ...more } };
      });
      const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2026-12' }, NOW)) as Record<string, unknown>;
      assert.equal(out['agreementRate'], null, cappedLabel);
      assert.match(String(out['note']), /stops at 2000/, cappedLabel);
      assert.match(String(out['note']), /no rate, as a count is incomplete/, cappedLabel);
    }
  });

  it('counts a signing near midnight in its Nairobi month, not its UTC month', async () => {
    const cases: [string, string][] = [
      ['2026-12-31T22:00:00.000Z', '2027-01'],
      ['2026-12-31T20:59:59.000Z', '2026-12'],
    ];
    for (const [signedAt, month] of cases) {
      const fake = new Fake((method, path, body) => {
        if (method === 'GET' && path.endsWith('/properties/tabibu')) {
          return { status: 200, body: { value: { history: [{ stage: 'ReportSigned', at: signedAt }] } } };
        }
        if (method !== 'POST' || path !== '/rest/api/3/search/jql') return undefined;
        const jql = String((body as { jql: string }).jql);
        if (jql.includes('preread-agreed')) {
          return { status: 200, body: { issues: [{ key: 'TLAB-A0', fields: { created: '2026-11-20T08:00:00.000Z' } }] } };
        }
        return { status: 200, body: { issues: [] } };
      });
      const out = JSON.parse(await summariseAgreement(fake, CFG, { month }, NOW)) as Record<string, unknown>;
      assert.equal(out['agreed'], 1, `${signedAt} counts in ${month}`);
    }
  });

  it('counts by the Nairobi month of created when no signing time is stored', async () => {
    const fake = new Fake((method, path, body) => {
      if (method === 'GET' && path.endsWith('/properties/tabibu')) {
        return { status: 404, body: {} };
      }
      if (method !== 'POST' || path !== '/rest/api/3/search/jql') return undefined;
      const jql = String((body as { jql: string }).jql);
      if (jql.includes('preread-agreed')) {
        return { status: 200, body: { issues: [{ key: 'TLAB-A0', fields: { created: '2026-12-31T22:00:00.000Z' } }] } };
      }
      return { status: 200, body: { issues: [] } };
    });
    const out = JSON.parse(await summariseAgreement(fake, CFG, { month: '2027-01' }, NOW)) as Record<string, unknown>;
    assert.equal(out['agreed'], 1);
  });

  it('refuses a bad month before any call', async () => {
    for (const month of ['2026-13', '2026-1', 42]) {
      const fake = agreementFake(0, []);
      const out = await summariseAgreement(fake, CFG, { month }, NOW);
      assert.match(out, /YYYY-MM/);
      assert.equal(fake.calls.length, 0, String(month));
    }
  });

  it('answers not set up and calls nothing when there is no config', async () => {
    const fake = agreementFake(0, []);
    assert.equal(await summariseAgreement(fake, undefined, {}, NOW), 'Tabibu is not set up on this site yet.');
    assert.equal(fake.calls.length, 0);
  });
});

function demoJira(count: number): Fake {
  return new Fake((method, path) =>
    method === 'POST' && path === '/rest/api/3/search/jql'
      ? { status: 200, body: { total: count, issues: count > 0 ? [{}] : [] } }
      : undefined,
  );
}

const reviewPayload = {
  month: '2026-12',
  title: 'QA review, December 2026',
  content: 'Agreement was 66.7 percent.\n\n- One QA item remains open',
  demo: false,
};

describe('draftQaReview', () => {
  it('saves an unpublished labelled draft, demo taken from Jira not the payload', async () => {
    const jira = demoJira(1);
    const pages = confluence();
    const out = JSON.parse(await draftQaReview(jira, pages, CFG, reviewPayload)) as Record<string, unknown>;
    const create = pages.calls.find((c) => c.path === '/wiki/api/v2/pages');
    const body = create?.body as { status: string; title: string; body: { value: string } };
    assert.equal(body.status, 'draft');
    assert.match(body.title, /^\[Rovo draft\] /);
    assert.match(
      body.body.value,
      /^<ac:structured-macro ac:name="info">.*Demo data, not a real event\. Drafted by Rovo from Tabibu Lab, 2026-12/,
    );
    assert.deepEqual(pages.calls.find((c) => c.path.endsWith('/label'))?.body, [
      { prefix: 'global', name: 'rovo-draft' },
      { prefix: 'global', name: 'tabibu-demo' },
    ]);
    assert.equal(out['published'], false);
    assert.equal(out['link'], 'https://example.test/wiki/pages/edit-v2/9001');
    assert.match(jqlOf(jira, 0), /labels = "tabibu-demo"/);
  });

  it('answers without a POST when there is no Confluence space', async () => {
    const jira = demoJira(0);
    const pages = confluence(false);
    const out = await draftQaReview(jira, pages, CFG, reviewPayload);
    assert.match(out, /no Confluence space with the key TABIBU/);
    assert.equal(pages.calls.some((c) => c.method === 'POST'), false);
  });

  it('checks title, content and length before any call', async () => {
    const cases: Record<string, unknown>[] = [
      { month: '2026-12', title: '', content: 'text' },
      { month: '2026-12', title: 'QA review', content: '' },
      { month: '2026-12', title: 'QA review', content: 'x'.repeat(20001) },
      { month: '2026-13', title: 'QA review', content: 'text' },
      { title: 'QA review', content: 'text' },
    ];
    for (const payload of cases) {
      const jira = demoJira(1);
      const pages = confluence();
      const out = await draftQaReview(jira, pages, CFG, payload);
      assert.ok(out.length > 0);
      assert.equal(jira.calls.length, 0, JSON.stringify(payload).slice(0, 60));
      assert.equal(pages.calls.length, 0);
    }
  });

  it('answers not set up and calls nothing when there is no config', async () => {
    const jira = demoJira(1);
    const pages = confluence();
    assert.equal(await draftQaReview(jira, pages, undefined, reviewPayload), 'Tabibu is not set up on this site yet.');
    assert.equal(jira.calls.length, 0);
    assert.equal(pages.calls.length, 0);
  });
});
