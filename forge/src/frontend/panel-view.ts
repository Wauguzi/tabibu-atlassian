import { panelCopy } from './panel-copy';

export type PanelView =
  | { kind: 'none' }
  | { kind: 'item'; title: string; synthetic: boolean; updated: string; timeline: { label: string; when: string }[] };

type PropertyType = 'lab' | 'qa' | 'incident' | 'request';

const PROPERTY_TYPES: readonly PropertyType[] = ['lab', 'qa', 'incident', 'request'];
const STAGE_LABELS: Readonly<Record<string, string>> = panelCopy.stageLabels;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPropertyType(value: unknown): value is PropertyType {
  return typeof value === 'string' && (PROPERTY_TYPES as readonly string[]).includes(value);
}

function parseTime(value: unknown): number {
  if (typeof value !== 'string') {
    return Number.NaN;
  }
  return Date.parse(value);
}

function formatUtc(timeMs: number): string {
  const date = new Date(timeMs);
  const day = date.getUTCDate();
  const month = panelCopy.months[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hours}:${minutes} UTC`;
}

export function panelView(property: unknown, now: Date): PanelView {
  void now;
  if (!isRecord(property)) {
    return { kind: 'none' };
  }
  const ref: unknown = property['ref'];
  const type: unknown = property['type'];
  const synthetic: unknown = property['synthetic'];
  const lastEventAt = parseTime(property['lastEventAt']);
  const history: unknown = property['history'];
  if (
    typeof ref !== 'string' ||
    ref.length === 0 ||
    !isPropertyType(type) ||
    typeof synthetic !== 'boolean' ||
    Number.isNaN(lastEventAt) ||
    !Array.isArray(history)
  ) {
    return { kind: 'none' };
  }
  const timeline: { label: string; when: string }[] = [];
  for (const entry of history) {
    if (!isRecord(entry)) {
      continue;
    }
    const at = parseTime(entry['at']);
    if (Number.isNaN(at)) {
      continue;
    }
    const stage: unknown = entry['stage'];
    const label = typeof stage === 'string' && Object.hasOwn(STAGE_LABELS, stage) ? (STAGE_LABELS[stage] ?? panelCopy.otherStage) : panelCopy.otherStage;
    timeline.push({ label, when: formatUtc(at) });
  }
  return {
    kind: 'item',
    title: panelCopy.titles[type],
    synthetic,
    updated: formatUtc(lastEventAt),
    timeline,
  };
}
