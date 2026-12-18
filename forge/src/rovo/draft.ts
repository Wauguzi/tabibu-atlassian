// Turns an agent's plain text into Confluence storage format. Every character is escaped, so the
// agent can shape paragraphs and bullets but never inject markup, macros or links.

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
