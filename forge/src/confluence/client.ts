import api, { type Route } from '@forge/api';
import type { JiraClient } from '../jira/client';

// Same call shape as the Jira client, so the Rovo actions test against one kind of fake.
export type ConfluenceClient = JiraClient;

interface RequestInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

// The only module that talks to Confluence. Rovo actions run as the person chatting, so a draft
// is theirs and Confluence checks their rights.
export const asUserConfluence: ConfluenceClient = {
  async call(method, path: Route, body, extraHeaders) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (extraHeaders !== undefined) {
      Object.assign(headers, extraHeaders);
    }
    const res = await api.asUser().requestConfluence(path, init);
    if (res.status === 204) {
      return { status: res.status, body: null };
    }
    const text = await res.text();
    return { status: res.status, body: text.length === 0 ? null : (JSON.parse(text) as unknown) };
  },
};
