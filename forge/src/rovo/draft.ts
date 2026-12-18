// Turns an agent's plain text into Confluence storage format. Every character is escaped, so the
// agent can shape paragraphs and bullets but never inject markup, macros or links.

import type { ConfluenceClient } from '../confluence/client';
import { DEMO_LABEL } from '../contract';
import { route } from '../jira/client';

export const DRAFT_LABEL = 'rovo-draft';
export const DRAFT_TITLE_PREFIX = '[Rovo draft] ';
export const MAX_TITLE = 200;
export const MAX_CONTENT = 20000;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BULLET = /^\s*[-*]\s+/;
const HEADING = /^#{1,3}\s+(.+)$/;

// Read line by line, so a heading works with or without a blank line after it.
export function plainTextToStorage(content: string): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  let bullets: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) out.push(`<p>${paragraph.map(escapeXml).join('<br/>')}</p>`);
    if (bullets.length > 0) out.push(`<ul>${bullets.map((b) => `<li>${escapeXml(b)}</li>`).join('')}</ul>`);
    paragraph = [];
    bullets = [];
  };
  for (const raw of content.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = HEADING.exec(line);
    if (line.length === 0) {
      flush();
    } else if (heading) {
      flush();
      out.push(`<h2>${escapeXml(heading[1] ?? '')}</h2>`);
    } else if (BULLET.test(line)) {
      if (paragraph.length > 0) flush();
      bullets.push(line.replace(BULLET, ''));
    } else {
      if (bullets.length > 0) flush();
      paragraph.push(line);
    }
  }
  flush();
  return out.join('');
}

export function draftBanner(source: string, demo: boolean): string {
  const text =
    (demo ? 'Demo data, not a real event. ' : '') +
    `Drafted by Rovo from ${source}. Not reviewed: a person checks every statement ` +
    'and publishes this page.';
  return (
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>' +
    `<p>${escapeXml(text)}</p>` +
    '</ac:rich-text-body></ac:structured-macro>'
  );
}

export function draftTitle(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE - DRAFT_TITLE_PREFIX.length);
  return `${DRAFT_TITLE_PREFIX}${clean}`;
}

const SPACE_KEY = /^[A-Za-z0-9~]{1,255}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    current = isRecord(current) ? current[key] : undefined;
  }
  return current;
}

async function spaceIdOf(confluence: ConfluenceClient, spaceKey: string): Promise<string | undefined> {
  const res = await confluence.call('GET', route`/wiki/api/v2/spaces?keys=${spaceKey}&limit=1`);
  if (res.status >= 300) {
    return undefined;
  }
  const results = field(res.body, 'results');
  const first: unknown = Array.isArray(results) ? results[0] : undefined;
  const id = field(first, 'id');
  return typeof id === 'string' ? id : undefined;
}

export interface SaveDraftPageInput {
  spaceKey: string;
  title: string;
  content: string;
  source: string;
  demo: boolean;
}

export async function saveDraftPage(confluence: ConfluenceClient, input: SaveDraftPageInput): Promise<string> {
  const { spaceKey, title, content, source, demo } = input;
  if (!SPACE_KEY.test(spaceKey)) {
    return `${spaceKey} is not a Confluence space key.`;
  }
  const spaceId = await spaceIdOf(confluence, spaceKey);
  if (spaceId === undefined) {
    return `There is no Confluence space with the key ${spaceKey} that you can see. Create one, or tell me which space to use.`;
  }
  const created = await confluence.call('POST', route`/wiki/api/v2/pages`, {
    spaceId,
    status: 'draft',
    title: draftTitle(title),
    body: { representation: 'storage', value: draftBanner(source, demo) + plainTextToStorage(content) },
  });
  if (created.status >= 300) {
    return `Confluence could not save the draft (status ${created.status}).`;
  }
  const pageId = field(created.body, 'id');
  if (typeof pageId === 'string') {
    // The banner and title already mark the draft; a missing label must not lose it.
    await confluence.call('POST', route`/wiki/rest/api/content/${pageId}/label`, [
      { prefix: 'global', name: DRAFT_LABEL },
      ...(demo ? [{ prefix: 'global', name: DEMO_LABEL }] : []),
    ]);
  }
  const base = field(created.body, '_links', 'base');
  const edit = field(created.body, '_links', 'editui');
  const webui = field(created.body, '_links', 'webui');
  const linkPath = typeof edit === 'string' && edit.length > 0 ? edit : typeof webui === 'string' ? webui : '';
  return JSON.stringify({
    saved: 'draft',
    published: false,
    title: draftTitle(title),
    space: spaceKey,
    link: linkPath.length > 0 ? `${typeof base === 'string' ? base : ''}${linkPath}` : undefined,
    next: 'A person reviews the draft and publishes it from Confluence.',
  });
}
