import api, { route, type Route } from '@forge/api';

export { route };
export type { Route };

export interface JiraResponse {
  status: number;
  body: unknown;
}

export interface JiraClient {
  call(
    method: 'GET' | 'POST' | 'PUT',
    path: Route,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<JiraResponse>;
}

export class JiraError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'JiraError';
  }
}

export function ok(res: JiraResponse, what: string): JiraResponse {
  if (res.status >= 300) {
    throw new JiraError(res.status, `${what} failed with status ${res.status}`);
  }
  return res;
}

interface JiraRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

interface JiraRequestResult {
  status: number;
  text(): Promise<string>;
}

type JiraRequest = (path: Route, init: JiraRequestInit) => Promise<JiraRequestResult>;

function jiraClient(request: JiraRequest): JiraClient {
  return {
    async call(method, path, body, extraHeaders) {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const init: JiraRequestInit = { method, headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      if (extraHeaders !== undefined) {
        Object.assign(headers, extraHeaders);
      }
      const res = await request(path, init);
      if (res.status === 204) {
        return { status: res.status, body: null };
      }
      const text = await res.text();
      return { status: res.status, body: text.length === 0 ? null : (JSON.parse(text) as unknown) };
    },
  };
}

// The only module that talks to Jira; call sites build paths with `route`, never strings.
export const asAppJira: JiraClient = jiraClient((path, init) => api.asApp().requestJira(path, init));

export const asUserJira: JiraClient = jiraClient((path, init) => api.asUser().requestJira(path, init));
