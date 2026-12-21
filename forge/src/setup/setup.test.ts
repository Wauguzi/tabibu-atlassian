import assert from 'node:assert/strict';

import { JiraError, type JiraClient, type JiraResponse, type Route } from '../jira/client';
import { setUp } from './setup';

const LEAD = 'lead-123';
const CORE_TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking';
const PROJECT_TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-project-management';
const SERVICE_TEMPLATES = [
  'com.atlassian.servicedesk:simplified-it-service-management',
  'com.atlassian.servicedesk:company-managed-general-service-project',
  'com.atlassian.servicedesk:team-managed-general-service-project',
];

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string> | undefined;
}

interface StoredProject {
  key: string;
  name: string;
  projectTypeKey: string;
}

interface FakeIssueType {
  id?: string | number;
  name: string;
  subtask: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class FakeJira implements JiraClient {
  calls: RecordedCall[] = [];
  projects = new Map<string, StoredProject>();
  issueTypes: Record<string, FakeIssueType[]> = {
    TLAB: [
      { name: 'Bug', subtask: false },
      { name: 'Task', subtask: false },
    ],
    TOUT: [
      { name: 'Incident', subtask: false },
      { name: 'Checklist', subtask: true },
    ],
    TSVC: [
      { id: '500', name: 'Task', subtask: false },
      { id: '501', name: 'Service Request', subtask: false },
    ],
  };
  desks: { id: string | number; projectKey: string }[] = [
    { id: 101, projectKey: 'OTHER' },
    { id: 202, projectKey: 'TSVC' },
  ];
  deskPageSize = 100;
  requestTypes: { id: string | number; name: string }[] = [
    { id: '11', name: 'IT help' },
    { id: '12', name: 'General question' },
  ];
  failTemplateStatuses = new Map<string, number>();
  failCreateStatus: number | undefined = undefined;
  failRequestTypeCreateStatus: number | undefined = undefined;
  requestTypePageSize = 100;
  private nextRequestTypeId = 21;

  seedProject(key: string, projectTypeKey: string): void {
    this.projects.set(key, { key, name: `${key} name`, projectTypeKey });
  }

  seedAllProjects(): void {
    this.seedProject('TLAB', 'business');
    this.seedProject('TOUT', 'business');
    this.seedProject('TSVC', 'service_desk');
  }

  async call(
    method: 'GET' | 'POST' | 'PUT',
    path: Route,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body, headers });
    const target = path.value;
    const projectPath = /^\/rest\/api\/3\/project\/([^/]+)$/.exec(target);
    if (projectPath && method === 'GET') {
      const project = this.projects.get(projectPath[1] as string);
      return project
        ? { status: 200, body: { id: '10001', ...project } }
        : { status: 404, body: { errorMessages: ['no such project'] } };
    }
    if (method === 'POST' && target === '/rest/api/3/project') {
      return this.createProject(body);
    }
    const createmetaPath = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/.exec(target);
    if (createmetaPath && method === 'GET') {
      const types = this.issueTypes[createmetaPath[1] as string] ?? [];
      return { status: 200, body: { issueTypes: types } };
    }
    const desksPath = /^\/rest\/servicedeskapi\/servicedesk(?:\?start=(\d+))?$/.exec(target);
    if (desksPath && method === 'GET') {
      const start = Number(desksPath[1] ?? '0');
      const values = this.desks.slice(start, start + this.deskPageSize);
      return {
        status: 200,
        body: { values, start, limit: this.deskPageSize, isLastPage: start + values.length >= this.desks.length },
      };
    }
    const requestTypePath = /^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype(?:\?start=(\d+))?$/.exec(target);
    if (requestTypePath && method === 'GET') {
      const desk = this.desks.find((candidate) => String(candidate.id) === requestTypePath[1]);
      if (!desk) {
        return { status: 404, body: { errorMessages: ['no such desk'] } };
      }
      const start = Number(requestTypePath[2] ?? '0');
      const values = this.requestTypes.slice(start, start + this.requestTypePageSize);
      return {
        status: 200,
        body: {
          values,
          start,
          limit: this.requestTypePageSize,
          isLastPage: start + values.length >= this.requestTypes.length,
        },
      };
    }
    if (requestTypePath && method === 'POST') {
      return this.createRequestType(body);
    }
    throw new Error(`unexpected call ${method} ${target}`);
  }

  private createRequestType(body: unknown): JiraResponse {
    assert.ok(isRecord(body));
    if (this.failRequestTypeCreateStatus !== undefined) {
      return {
        status: this.failRequestTypeCreateStatus,
        body: { errorMessages: ['request type create failed', 'DO-NOT-LOG-MARKER'] },
      };
    }
    const id = String(this.nextRequestTypeId);
    this.nextRequestTypeId += 1;
    this.requestTypes.push({ id, name: body['name'] as string });
    return { status: 201, body: { id, name: body['name'], description: body['description'], helpText: '' } };
  }

  private createProject(body: unknown): JiraResponse {
    assert.ok(isRecord(body));
    if (this.failCreateStatus !== undefined) {
      return { status: this.failCreateStatus, body: { errorMessages: ['create failed'] } };
    }
    const template = body['projectTemplateKey'];
    const failure = typeof template === 'string' ? this.failTemplateStatuses.get(template) : undefined;
    if (failure !== undefined) {
      return { status: failure, body: { errorMessages: ['template refused'] } };
    }
    const project: StoredProject = {
      key: body['key'] as string,
      name: body['name'] as string,
      projectTypeKey: body['projectTypeKey'] as string,
    };
    this.projects.set(project.key, project);
    return { status: 201, body: { id: '10001', ...project } };
  }
}

function bodyRecord(call: RecordedCall): Record<string, unknown> {
  assert.ok(isRecord(call.body), `${call.method} ${call.path} has no object body`);
  return call.body;
}

function createBodies(fake: FakeJira): Record<string, unknown>[] {
  return fake.calls
    .filter((call) => call.method === 'POST' && call.path === '/rest/api/3/project')
    .map((call) => bodyRecord(call));
}

describe('setUp', () => {
  it('creates three projects with exact bodies and fills every config on a fresh site', async () => {
    const fake = new FakeJira();
    const result = await setUp(fake, LEAD);
    assert.deepEqual(result.created, ['TLAB', 'TOUT', 'TSVC']);
    assert.deepEqual(result.reused, []);
    assert.deepEqual(result.lab, { projectKey: 'TLAB' });
    assert.deepEqual(result.outbreak, { projectKey: 'TOUT', issueType: 'Incident', subtaskType: 'Checklist' });
    assert.deepEqual(result.services, {
      serviceDeskId: '202',
      requestTypeId: '12',
      requestTypeIds: { ResultLate: '21', CannotBook: '22', Feedback: '23', AccountHelp: '24' },
      projectKey: 'TSVC',
    });
    assert.deepEqual(createBodies(fake), [
      {
        key: 'TLAB',
        name: 'Tabibu Lab',
        projectTypeKey: 'business',
        projectTemplateKey: PROJECT_TEMPLATE,
        leadAccountId: LEAD,
        assigneeType: 'UNASSIGNED',
      },
      {
        key: 'TOUT',
        name: 'Tabibu Outbreaks',
        projectTypeKey: 'business',
        projectTemplateKey: CORE_TEMPLATE,
        leadAccountId: LEAD,
        assigneeType: 'UNASSIGNED',
      },
      {
        key: 'TSVC',
        name: 'Tabibu Patient Services',
        projectTypeKey: 'service_desk',
        projectTemplateKey: SERVICE_TEMPLATES[0],
        leadAccountId: LEAD,
        assigneeType: 'UNASSIGNED',
      },
    ]);
    const requestTypeCreates = fake.calls.filter(
      (call) => call.method === 'POST' && call.path === '/rest/servicedeskapi/servicedesk/202/requesttype',
    );
    assert.deepEqual(
      requestTypeCreates.map((call) => bodyRecord(call)),
      [
        {
          issueTypeId: '501',
          name: 'Result is late',
          description: 'My lab result is taking longer than expected.',
          helpText: '',
        },
        {
          issueTypeId: '501',
          name: 'Cannot book',
          description: 'I cannot book a visit or a discussion of my result.',
          helpText: '',
        },
        { issueTypeId: '501', name: 'Feedback', description: 'Feedback about the service.', helpText: '' },
        {
          issueTypeId: '501',
          name: 'Account help',
          description: 'I cannot sign in or need help with my account.',
          helpText: '',
        },
      ],
    );
    for (const call of requestTypeCreates) {
      assert.deepEqual(call.headers, { 'X-ExperimentalApi': 'opt-in' });
    }
  });

  it('stores the id of the lab issue type it chose when TLAB has no Task', async () => {
    const fake = new FakeJira();
    fake.issueTypes['TLAB'] = [{ id: '10042', name: 'Story', subtask: false }];
    const result = await setUp(fake, LEAD);
    assert.deepEqual(result.lab, { projectKey: 'TLAB', issueTypeId: '10042' });
  });

  it('prefers Task for the outbreak issue type when present', async () => {
    const fake = new FakeJira();
    fake.issueTypes['TOUT'] = [
      { name: 'Incident', subtask: false },
      { name: 'Task', subtask: false },
      { name: 'Checklist', subtask: true },
    ];
    const result = await setUp(fake, LEAD);
    assert.equal(result.outbreak.issueType, 'Task');
  });

  it('makes no POST on a second run and reuses all three projects', async () => {
    const fake = new FakeJira();
    await setUp(fake, LEAD);
    const before = fake.calls.length;
    const second = await setUp(fake, LEAD);
    assert.deepEqual(second.created, []);
    assert.deepEqual(second.reused, ['TLAB', 'TOUT', 'TSVC']);
    assert.deepEqual(second.services, {
      serviceDeskId: '202',
      requestTypeId: '12',
      requestTypeIds: { ResultLate: '21', CannotBook: '22', Feedback: '23', AccountHelp: '24' },
      projectKey: 'TSVC',
    });
    assert.ok(!fake.calls.slice(before).some((call) => call.method === 'POST'));
  });

  it('moves to the next service-desk template only on a 400', async () => {
    const fake = new FakeJira();
    fake.failTemplateStatuses.set(SERVICE_TEMPLATES[0] as string, 400);
    const result = await setUp(fake, LEAD);
    assert.deepEqual(result.created, ['TLAB', 'TOUT', 'TSVC']);
    const serviceTemplates = createBodies(fake)
      .filter((body) => body['key'] === 'TSVC')
      .map((body) => body['projectTemplateKey']);
    assert.deepEqual(serviceTemplates, [SERVICE_TEMPLATES[0], SERVICE_TEMPLATES[1]]);
  });

  it('names the project when Jira refuses every service-desk template', async () => {
    const fake = new FakeJira();
    for (const template of SERVICE_TEMPLATES) {
      fake.failTemplateStatuses.set(template, 400);
    }
    await assert.rejects(
      async () => {
        await setUp(fake, LEAD);
      },
      {
        message:
          'Jira accepted no project template for TSVC; check that Tabibu Patient Services can be created on this site',
      },
    );
    const serviceTemplates = createBodies(fake)
      .filter((body) => body['key'] === 'TSVC')
      .map((body) => body['projectTemplateKey']);
    assert.deepEqual(serviceTemplates, SERVICE_TEMPLATES);
  });

  it('throws at once on a 403 project create', async () => {
    const fake = new FakeJira();
    fake.failCreateStatus = 403;
    await assert.rejects(
      async () => {
        await setUp(fake, LEAD);
      },
      (error: unknown) => error instanceof JiraError && error.status === 403,
    );
    assert.equal(createBodies(fake).length, 1);
  });

  it('throws the type error before creating anything else', async () => {
    const fake = new FakeJira();
    fake.seedProject('TLAB', 'software');
    await assert.rejects(async () => {
      await setUp(fake, LEAD);
    }, /project TLAB exists with another type/);
    assert.deepEqual(
      fake.calls.map((call) => `${call.method} ${call.path}`),
      ['GET /rest/api/3/project/TLAB'],
    );
  });

  it('throws when TOUT has no sub-task type', async () => {
    const fake = new FakeJira();
    fake.seedAllProjects();
    fake.issueTypes['TOUT'] = [{ name: 'Task', subtask: false }];
    await assert.rejects(async () => {
      await setUp(fake, LEAD);
    }, /TOUT has no sub-task type/);
    assert.ok(!fake.calls.some((call) => call.method === 'POST'));
  });

  it('finds the TSVC service desk on a later page', async () => {
    const fake = new FakeJira();
    fake.seedAllProjects();
    fake.desks = [
      { id: 1, projectKey: 'AAA' },
      { id: 2, projectKey: 'BBB' },
      { id: 99, projectKey: 'TSVC' },
    ];
    fake.deskPageSize = 1;
    const result = await setUp(fake, LEAD);
    assert.equal(result.services.serviceDeskId, '99');
    assert.deepEqual(
      fake.calls
        .filter((call) => call.path.startsWith('/rest/servicedeskapi/servicedesk?'))
        .map((call) => `${call.method} ${call.path}`),
      [
        'GET /rest/servicedeskapi/servicedesk?start=0',
        'GET /rest/servicedeskapi/servicedesk?start=1',
        'GET /rest/servicedeskapi/servicedesk?start=2',
      ],
    );
  });

  it('reuses request types whose exact name already exists', async () => {
    const fake = new FakeJira();
    fake.requestTypes = [
      { id: '71', name: 'Feedback' },
      { id: '72', name: 'Result is late' },
    ];
    const result = await setUp(fake, LEAD);
    assert.deepEqual(result.services.requestTypeIds, {
      ResultLate: '72',
      CannotBook: '21',
      Feedback: '71',
      AccountHelp: '22',
    });
    const createdNames = fake.calls
      .filter((call) => call.method === 'POST' && call.path === '/rest/servicedeskapi/servicedesk/202/requesttype')
      .map((call) => bodyRecord(call)['name']);
    assert.deepEqual(createdNames, ['Cannot book', 'Account help']);
  });

  it('falls back to the general request type, with no map, when a request type create fails', async () => {
    const fake = new FakeJira();
    fake.failRequestTypeCreateStatus = 403;
    const result = await setUp(fake, LEAD);
    assert.deepEqual(result.created, ['TLAB', 'TOUT', 'TSVC']);
    assert.deepEqual(result.services, { serviceDeskId: '202', requestTypeId: '12', projectKey: 'TSVC' });
    assert.ok(!('requestTypeIds' in result.services));
    assert.equal(
      fake.calls.filter((call) => call.method === 'POST' && call.path === '/rest/servicedeskapi/servicedesk/202/requesttype')
        .length,
      1,
    );
  });

  it('logs a failed request type create with its name and status, never the response body', async () => {
    const fake = new FakeJira();
    fake.failRequestTypeCreateStatus = 403;
    const logs: string[] = [];
    await setUp(fake, LEAD, (line) => logs.push(line));
    assert.deepEqual(logs, ['creating request type "Result is late" failed (status 403)']);
    assert.doesNotMatch(logs.join('\n'), /DO-NOT-LOG-MARKER|request type create failed/);
  });

  it('prefers Ask a question over Get IT help, the help type when no general type exists, then the first type', async () => {
    const cases: { types: { id: string; name: string }[]; expected: string }[] = [
      {
        types: [
          { id: '11', name: 'Get IT help' },
          { id: '12', name: 'Ask a question' },
        ],
        expected: '12',
      },
      {
        types: [
          { id: '11', name: 'Get IT help' },
          { id: '13', name: 'Something else' },
        ],
        expected: '11',
      },
      {
        types: [
          { id: '21', name: 'Alpha' },
          { id: '22', name: 'Beta' },
        ],
        expected: '21',
      },
    ];
    for (const { types, expected } of cases) {
      const fake = new FakeJira();
      fake.requestTypes = types;
      fake.failRequestTypeCreateStatus = 403;
      const logs: string[] = [];
      const result = await setUp(fake, LEAD, (line) => logs.push(line));
      assert.equal(result.services.requestTypeId, expected, JSON.stringify(types));
      assert.ok(!('requestTypeIds' in result.services));
    }
  });

  it('falls back to a native type even when creating the four types succeeds', async () => {
    const fake = new FakeJira();
    fake.requestTypes = [
      { id: '11', name: 'Alpha' },
      { id: '12', name: 'Beta' },
    ];
    const result = await setUp(fake, LEAD);
    // Not the just-created "Account help": its form is Summary-only, so a
    // request filed under it can be refused.
    assert.equal(result.services.requestTypeId, '11');
    assert.ok(result.services.requestTypeIds);
  });

  it('refuses a bad leadAccountId before any call', async () => {
    for (const lead of ['', 'has space', 'bad!id']) {
      const fake = new FakeJira();
      await assert.rejects(async () => {
        await setUp(fake, lead);
      }, /invalid lead account id/);
      assert.equal(fake.calls.length, 0, lead);
    }
  });
});
