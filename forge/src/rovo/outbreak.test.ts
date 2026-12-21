import assert from 'node:assert/strict';

import type { JiraClient, JiraResponse, Route } from '../jira/client';
import { IDSR_RESPONSE_STEPS } from '../data/checklist';
import { plainTextToStorage } from './draft';
import { draftSituationReport, getIdsrGuidance, getIncidentContext, issueKeyOf } from './outbreak';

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

function incident(labels: string[] = ['tabibu', 'tabibu-outbreak']): JiraResponse {
  return {
    status: 200,
    body: {
      key: 'TOUT-1',
      fields: {
        summary: 'Ebola virus disease · Kajiado · 2026-W51',
        status: { name: 'To Do' },
        priority: { name: 'High' },
        created: '2026-12-18T09:00:00.000+0000',
        labels,
        description: adf('Alert text in English.', 'Maandishi ya tahadhari.'),
        subtasks: [
          { fields: { summary: 'Verify and confirm', status: { name: 'Done', statusCategory: { key: 'done' } } } },
          { fields: { summary: 'Notify the next level', status: { name: 'To Do', statusCategory: { key: 'new' } } } },
        ],
        comment: {
          comments: [
            { author: { accountType: 'app' }, created: '2026-12-18T10:00:00.000+0000', body: adf('Delivered to 12 people.') },
            { author: { accountType: 'atlassian' }, created: '2026-12-18T11:00:00.000+0000', body: adf('A person wrote this.') },
          ],
        },
      },
    },
  };
}

const incidentJira = (res: JiraResponse = incident()) =>
  new Fake((method, path) => (method === 'GET' && path.startsWith('/rest/api/3/issue/TOUT-1?') ? res : undefined));

function confluence(spaceFound = true, pageStatus = 200): Fake {
  return new Fake((method, path) => {
    if (method === 'GET' && path.startsWith('/wiki/api/v2/spaces?')) {
      return { status: 200, body: { results: spaceFound ? [{ id: '42', key: 'TABIBU' }] : [] } };
    }
    if (method === 'POST' && path === '/wiki/api/v2/pages') {
      return { status: pageStatus, body: { id: '9001', _links: { base: 'https://example.test/wiki', editui: '/pages/edit-v2/9001' } } };
    }
    if (method === 'POST' && path === '/wiki/rest/api/content/9001/label') {
      return { status: 200, body: {} };
    }
    return undefined;
  });
}

const report = { issueKey: 'TOUT-1', title: 'Situation report, week 51', content: 'Cases rose.\n\n- Teams deployed' };

describe('outbreak coordinator actions', () => {
  it('takes the input key first, then the work item in context, and rejects anything else', () => {
    assert.equal(issueKeyOf({ issueKey: 'tout-7', context: { jira: { issueKey: 'TOUT-1' } } }), 'TOUT-7');
    assert.equal(issueKeyOf({ context: { jira: { issueKey: 'TOUT-1' } } }), 'TOUT-1');
    assert.equal(issueKeyOf({ issueKey: 'TOUT-1 OR 1=1' }), undefined);
    assert.equal(issueKeyOf({}), undefined);
  });

  it('reads the incident, its checklist and only the app-written updates', async () => {
    const out = JSON.parse(await getIncidentContext(incidentJira(), { issueKey: 'TOUT-1' })) as Record<string, unknown>;
    assert.equal(out['stepsDone'], 1);
    assert.equal(out['stepsTotal'], 2);
    assert.match(String(out['alert']), /Maandishi/);
    assert.deepEqual(out['updates'], [{ at: '2026-12-18T10:00:00.000+0000', text: 'Delivered to 12 people.' }]);
    assert.doesNotMatch(JSON.stringify(out), /A person wrote this/);
  });

  it('refuses a work item that is not a Tabibu outbreak response', async () => {
    const out = await getIncidentContext(incidentJira(incident(['tabibu'])), { issueKey: 'TOUT-1' });
    assert.match(out, /not a Tabibu outbreak response/);
  });

  it('lists open responses when no work item is given', async () => {
    const jira = new Fake((method, path) =>
      method === 'POST' && path === '/rest/api/3/search/jql'
        ? { status: 200, body: { issues: [{ key: 'TOUT-1', fields: { summary: 's', status: { name: 'To Do' }, created: 'c' } }] } }
        : undefined,
    );
    const out = JSON.parse(await getIncidentContext(jira, {})) as { openResponses: { key: string }[] };
    assert.deepEqual(out.openResponses.map((r) => r.key), ['TOUT-1']);
    assert.match(String((jira.calls[0]?.body as { jql: string }).jql), /labels = "tabibu-outbreak"/);
  });

  it('gives every IDSR step with its source', () => {
    const out = JSON.parse(getIdsrGuidance()) as { steps: { url: string }[] };
    assert.equal(out.steps.length, IDSR_RESPONSE_STEPS.length);
    for (const step of out.steps) assert.match(step.url, /^https:\/\//);
  });

  it('saves the situation report as an unpublished, labelled draft', async () => {
    const pages = confluence();
    const out = JSON.parse(await draftSituationReport(incidentJira(), pages, report)) as Record<string, unknown>;
    const create = pages.calls.find((c) => c.path === '/wiki/api/v2/pages');
    const body = create?.body as { status: string; title: string; spaceId: string; body: { value: string } };
    assert.equal(body.status, 'draft');
    assert.equal(body.spaceId, '42');
    assert.match(body.title, /^\[Rovo draft\] /);
    assert.match(body.body.value, /^<ac:structured-macro ac:name="info">.*Drafted by Rovo from Tabibu Outbreaks TOUT-1/);
    assert.deepEqual(pages.calls.find((c) => c.path.endsWith('/label'))?.body, [{ prefix: 'global', name: 'rovo-draft' }]);
    assert.equal(out['published'], false);
    assert.equal(out['link'], 'https://example.test/wiki/pages/edit-v2/9001');
  });

  it('marks a report on demo data as demo in the banner and labels, whatever the agent wrote', async () => {
    const pages = confluence();
    await draftSituationReport(incidentJira(incident(['tabibu', 'tabibu-outbreak', 'tabibu-demo'])), pages, report);
    const body = pages.calls.find((c) => c.path === '/wiki/api/v2/pages')?.body as { body: { value: string } };
    assert.match(body.body.value, /^<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Demo data, not a real event\. Drafted by Rovo/);
    assert.deepEqual(pages.calls.find((c) => c.path.endsWith('/label'))?.body, [
      { prefix: 'global', name: 'rovo-draft' },
      { prefix: 'global', name: 'tabibu-demo' },
    ]);
  });

  it('writes nothing when the work item is not an outbreak response', async () => {
    const pages = confluence();
    const out = await draftSituationReport(incidentJira(incident(['tabibu'])), pages, report);
    assert.match(out, /not a Tabibu outbreak response/);
    assert.equal(pages.calls.length, 0);
  });

  it('asks for a space instead of guessing when TABIBU is missing', async () => {
    const pages = confluence(false);
    const out = await draftSituationReport(incidentJira(), pages, report);
    assert.match(out, /no Confluence space with the key TABIBU/);
    assert.equal(pages.calls.some((c) => c.method === 'POST'), false);
  });

  it('needs a key, a title and text, and caps the length', async () => {
    assert.match(await draftSituationReport(incidentJira(), confluence(), { title: 't', content: 'c' }), /which outbreak response/);
    assert.match(await draftSituationReport(incidentJira(), confluence(), { issueKey: 'TOUT-1', title: '', content: 'c' }), /title/);
    const long = { ...report, content: 'x'.repeat(20001) };
    assert.match(await draftSituationReport(incidentJira(), confluence(), long), /too long/);
  });
});

describe('plain text to a Confluence draft', () => {
  it('escapes every character, so the agent cannot inject markup or macros', () => {
    const out = plainTextToStorage('<script>x</script> & <ac:structured-macro ac:name="html"/> \'q\'');
    assert.doesNotMatch(out, /<script|<ac:/);
    assert.match(out, /&lt;script&gt;x&lt;\/script&gt; &amp; &lt;ac:structured-macro ac:name=&quot;html&quot;\/&gt; &#39;q&#39;/);
  });

  it('keeps paragraphs, bullets and headings', () => {
    assert.equal(
      plainTextToStorage('## Summary\n\nLine one\nline two\n\n- a\n* b'),
      '<h2>Summary</h2><p>Line one<br/>line two</p><ul><li>a</li><li>b</li></ul>',
    );
  });

  it('reads a heading with its text straight below it, as the agent writes them', () => {
    assert.equal(
      plainTextToStorage('## Summary\nA case.\n\n## Steps open\n- Verify\n- Notify'),
      '<h2>Summary</h2><p>A case.</p><h2>Steps open</h2><ul><li>Verify</li><li>Notify</li></ul>',
    );
  });
});
