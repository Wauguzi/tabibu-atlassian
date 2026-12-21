import type { RequestCategory } from '../contract';
import type { LabConfig } from '../jira/lab';
import { ok, route, type JiraClient, type Route } from '../jira/client';
import type { OutbreakConfig } from '../jira/outbreak';
import type { ServicesConfig } from '../jira/services';

export interface SetUpResult {
  lab: LabConfig;
  outbreak: OutbreakConfig;
  services: ServicesConfig;
  created: string[];
  reused: string[];
}

const LEAD_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;

const CORE_TASK_TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking';
// Task tracking has no In Progress status, which the lab queue needs for cases under way.
const CORE_PROJECT_TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-project-management';

interface ProjectSpec {
  key: string;
  name: string;
  projectTypeKey: string;
  templates: readonly string[];
}

const PROJECTS: readonly ProjectSpec[] = [
  {
    key: 'TLAB',
    name: 'Tabibu Lab',
    projectTypeKey: 'business',
    templates: [CORE_PROJECT_TEMPLATE, CORE_TASK_TEMPLATE],
  },
  {
    key: 'TOUT',
    name: 'Tabibu Outbreaks',
    projectTypeKey: 'business',
    templates: [CORE_TASK_TEMPLATE],
  },
  {
    key: 'TSVC',
    name: 'Tabibu Patient Services',
    projectTypeKey: 'service_desk',
    // A new site can lack the IT template; the general service project is on every site with Jira Service Management.
    templates: [
      'com.atlassian.servicedesk:simplified-it-service-management',
      'com.atlassian.servicedesk:company-managed-general-service-project',
      'com.atlassian.servicedesk:team-managed-general-service-project',
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function callOk(
  jira: JiraClient,
  method: 'GET' | 'POST' | 'PUT',
  path: Route,
  what: string,
  body?: unknown,
): Promise<unknown> {
  const res = body === undefined ? await jira.call(method, path) : await jira.call(method, path, body);
  return ok(res, what).body;
}

async function ensureProject(
  jira: JiraClient,
  spec: ProjectSpec,
  leadAccountId: string,
  created: string[],
  reused: string[],
): Promise<void> {
  const res = await jira.call('GET', route`/rest/api/3/project/${spec.key}`);
  if (res.status !== 404) {
    ok(res, `get project ${spec.key}`);
    const body = res.body;
    const actualType = isRecord(body) ? body['projectTypeKey'] : undefined;
    if (actualType !== spec.projectTypeKey) {
      throw new Error(`project ${spec.key} exists with another type`);
    }
    reused.push(spec.key);
    return;
  }
  for (const projectTemplateKey of spec.templates) {
    const createRes = await jira.call('POST', route`/rest/api/3/project`, {
      key: spec.key,
      name: spec.name,
      projectTypeKey: spec.projectTypeKey,
      projectTemplateKey,
      leadAccountId,
      assigneeType: 'UNASSIGNED',
    });
    if (createRes.status === 400) {
      continue;
    }
    ok(createRes, `create project ${spec.key}`);
    created.push(spec.key);
    return;
  }
  throw new Error(`Jira accepted no project template for ${spec.key}; check that ${spec.name} can be created on this site`);
}

interface IssueTypeInfo {
  id: string | undefined;
  name: string;
  subtask: boolean;
}

function parseIssueTypes(body: unknown, what: string): IssueTypeInfo[] {
  const list: unknown = Array.isArray(body)
    ? body
    : isRecord(body)
      ? (body['issueTypes'] ?? body['issuetypes'])
      : undefined;
  if (!Array.isArray(list)) {
    throw new Error(`${what}: malformed issue types response`);
  }
  const types: IssueTypeInfo[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') {
      continue;
    }
    const id: unknown = entry['id'];
    types.push({
      id: typeof id === 'string' || typeof id === 'number' ? String(id) : undefined,
      name: entry['name'],
      subtask: entry['subtask'] === true,
    });
  }
  return types;
}

async function issueTypesFor(jira: JiraClient, projectKey: string): Promise<IssueTypeInfo[]> {
  const body = await callOk(
    jira,
    'GET',
    route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
    `get issue types for ${projectKey}`,
  );
  return parseIssueTypes(body, `get issue types for ${projectKey}`);
}

function issueTypeFor(types: readonly IssueTypeInfo[], projectKey: string): IssueTypeInfo {
  const task = types.find((type) => type.name === 'Task');
  if (task) {
    return task;
  }
  const first = types.find((type) => !type.subtask);
  if (!first) {
    throw new Error(`${projectKey} has no issue type`);
  }
  return first;
}

async function serviceDeskIdFor(jira: JiraClient): Promise<string> {
  let start = 0;
  for (;;) {
    const body = await callOk(
      jira,
      'GET',
      route`/rest/servicedeskapi/servicedesk?start=${start}`,
      'list service desks',
    );
    if (!isRecord(body) || !Array.isArray(body['values'])) {
      throw new Error('list service desks: malformed service desks response');
    }
    const values = body['values'];
    for (const entry of values) {
      if (isRecord(entry) && entry['projectKey'] === 'TSVC') {
        const id: unknown = entry['id'];
        if (typeof id === 'string' || typeof id === 'number') {
          return String(id);
        }
        throw new Error('list service desks: malformed service desks response');
      }
    }
    if (body['isLastPage'] === true || values.length === 0) {
      throw new Error('service desk not found for TSVC');
    }
    const pageStart = typeof body['start'] === 'number' ? body['start'] : start;
    start = pageStart + values.length;
  }
}

function parseRequestTypes(body: unknown): { id: string; name: string }[] {
  const list: unknown = Array.isArray(body)
    ? body
    : isRecord(body)
      ? (body['values'] ?? body['requestTypes'])
      : undefined;
  if (!Array.isArray(list)) {
    throw new Error('get request types: malformed request types response');
  }
  const types: { id: string; name: string }[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') {
      continue;
    }
    const id: unknown = entry['id'];
    if (typeof id === 'string' || typeof id === 'number') {
      types.push({ id: String(id), name: entry['name'] });
    }
  }
  return types;
}

interface RequestTypeInfo {
  id: string;
  name: string;
}

interface RequestTypeSpec {
  category: RequestCategory;
  name: string;
  description: string;
}

const REQUEST_TYPE_SPECS: readonly RequestTypeSpec[] = [
  {
    category: 'ResultLate',
    name: 'Result is late',
    description: 'My lab result is taking longer than expected.',
  },
  {
    category: 'CannotBook',
    name: 'Cannot book',
    description: 'I cannot book a visit or a discussion of my result.',
  },
  {
    category: 'Feedback',
    name: 'Feedback',
    description: 'Feedback about the service.',
  },
  {
    category: 'AccountHelp',
    name: 'Account help',
    description: 'I cannot sign in or need help with my account.',
  },
];

async function listRequestTypes(jira: JiraClient, serviceDeskId: string): Promise<RequestTypeInfo[]> {
  const types: RequestTypeInfo[] = [];
  let start = 0;
  for (;;) {
    const body = await callOk(
      jira,
      'GET',
      route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype?start=${start}`,
      'get request types',
    );
    const page = parseRequestTypes(body);
    types.push(...page);
    if (!isRecord(body) || body['isLastPage'] === true || page.length === 0) {
      break;
    }
    const pageStart = typeof body['start'] === 'number' ? body['start'] : start;
    start = pageStart + page.length;
  }
  return types;
}

function fallbackRequestTypeId(types: readonly RequestTypeInfo[]): string {
  const byGeneral = types.find((type) => {
    const name = type.name.toLowerCase();
    return name.includes('general') || name.includes('question');
  });
  const byHelp = types.find((type) => type.name.toLowerCase().includes('help'));
  const chosen = byGeneral ?? byHelp ?? types[0];
  if (!chosen) {
    throw new Error('no request type for TSVC service desk');
  }
  return chosen.id;
}

function serviceRequestIssueTypeId(types: readonly IssueTypeInfo[]): string {
  const preferred = types.find((type) => type.name.toLowerCase().includes('service request'));
  const chosen = preferred ?? types.find((type) => !type.subtask);
  if (!chosen || chosen.id === undefined) {
    throw new Error('TSVC has no service request issue type');
  }
  return chosen.id;
}

async function ensureRequestTypes(
  jira: JiraClient,
  serviceDeskId: string,
  existing: RequestTypeInfo[],
  log: (line: string) => void,
): Promise<Partial<Record<RequestCategory, string>> | undefined> {
  const map: Partial<Record<RequestCategory, string>> = {};
  let issueTypeId: string | undefined;
  for (const spec of REQUEST_TYPE_SPECS) {
    const found = existing.find((type) => type.name === spec.name);
    if (found) {
      map[spec.category] = found.id;
      continue;
    }
    issueTypeId ??= serviceRequestIssueTypeId(await issueTypesFor(jira, 'TSVC'));
    const res = await jira.call(
      'POST',
      route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype`,
      {
        issueTypeId,
        name: spec.name,
        description: spec.description,
        helpText: '',
      },
      { 'X-ExperimentalApi': 'opt-in' },
    );
    if (res.status >= 300) {
      // The type's name and the status only: the response body is never logged.
      log(`creating request type "${spec.name}" failed (status ${res.status})`);
      return undefined;
    }
    const createdId: unknown = isRecord(res.body) ? res.body['id'] : undefined;
    if (typeof createdId !== 'string' && typeof createdId !== 'number') {
      return undefined;
    }
    map[spec.category] = String(createdId);
    existing.push({ id: String(createdId), name: spec.name });
  }
  return map;
}

export async function setUp(
  jira: JiraClient,
  leadAccountId: string,
  log: (line: string) => void = (line) => console.log(line),
): Promise<SetUpResult> {
  if (!LEAD_ACCOUNT_ID_PATTERN.test(leadAccountId)) {
    throw new Error('invalid lead account id');
  }
  const created: string[] = [];
  const reused: string[] = [];
  for (const spec of PROJECTS) {
    await ensureProject(jira, spec, leadAccountId, created, reused);
  }
  const labTypes = await issueTypesFor(jira, 'TLAB');
  const labType = issueTypeFor(labTypes, 'TLAB');
  const outbreakTypes = await issueTypesFor(jira, 'TOUT');
  const subtask = outbreakTypes.find((type) => type.subtask);
  if (!subtask) {
    throw new Error('TOUT has no sub-task type');
  }
  const serviceDeskId = await serviceDeskIdFor(jira);
  const existingTypes = await listRequestTypes(jira, serviceDeskId);
  // The fallback must be a native type: ensureRequestTypes appends the
  // types it creates (Summary-only forms) to this same list.
  const nativeTypes = [...existingTypes];
  const requestTypeIds = await ensureRequestTypes(jira, serviceDeskId, existingTypes, log);
  const requestTypeId = fallbackRequestTypeId(nativeTypes);
  return {
    lab: { projectKey: 'TLAB', ...(labType.id !== undefined ? { issueTypeId: labType.id } : {}) },
    outbreak: {
      projectKey: 'TOUT',
      issueType: issueTypeFor(outbreakTypes, 'TOUT').name,
      subtaskType: subtask.name,
    },
    services: {
      serviceDeskId,
      requestTypeId,
      ...(requestTypeIds ? { requestTypeIds } : {}),
      projectKey: 'TSVC',
    },
    created,
    reused,
  };
}
