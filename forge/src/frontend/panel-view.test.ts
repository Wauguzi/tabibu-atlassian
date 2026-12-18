import { panelView, type PanelView } from './panel-view';

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function checkEqual(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function checkDeepEqual(actual: unknown, expected: unknown, message: string): void {
  checkEqual(JSON.stringify(actual), JSON.stringify(expected), message);
}

type ItemView = Extract<PanelView, { kind: 'item' }>;

function asItem(view: PanelView): ItemView {
  check(view.kind === 'item', 'expected an item view');
  return view as ItemView;
}

function validProperty(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ref: 'case_0123456789abcdef',
    type: 'lab',
    synthetic: true,
    lastEventAt: '2026-12-18T13:27:00.000Z',
    history: [{ stage: 'PathologistRequested', at: '2026-12-17T09:05:00.000Z' }],
    ...overrides,
  };
}

const NOW = new Date('2026-12-18T14:00:00.000Z');

describe('panelView titles', () => {
  it('gives each type its title and passes synthetic through', () => {
    checkEqual(asItem(panelView(validProperty({ type: 'lab', synthetic: true }), NOW)).title, 'Lab case', 'lab');
    checkEqual(asItem(panelView(validProperty({ type: 'qa', synthetic: false }), NOW)).title, 'QA review', 'qa');
    checkEqual(
      asItem(panelView(validProperty({ type: 'incident', synthetic: true }), NOW)).title,
      'Outbreak response',
      'incident',
    );
    checkEqual(
      asItem(panelView(validProperty({ type: 'request', synthetic: false }), NOW)).title,
      'Patient request',
      'request',
    );
    checkEqual(asItem(panelView(validProperty({ synthetic: false }), NOW)).synthetic, false, 'synthetic false');
    checkEqual(asItem(panelView(validProperty({ synthetic: true }), NOW)).synthetic, true, 'synthetic true');
  });
});

describe('panelView timeline', () => {
  it('maps every stage code to its label, oldest first in stored order', () => {
    const expected: [string, string][] = [
      ['PathologistRequested', 'Pathologist requested'],
      ['PathologistAccepted', 'Pathologist accepted'],
      ['PathologistRejected', 'Pathologist declined'],
      ['SampleReceived', 'Sample received'],
      ['SlidesUploaded', 'Slides uploaded'],
      ['PrereadQueued', 'Pre-read queued'],
      ['PrereadReady', 'Pre-read ready'],
      ['PrereadFailed', 'Pre-read failed'],
      ['ReportInProgress', 'Report in progress'],
      ['ReportSigned', 'Report signed'],
      ['DiscussionRequested', 'Discussion requested'],
      ['DiscussionBooked', 'Discussion booked'],
      ['ResultReleased', 'Result released'],
      ['Completed', 'Completed'],
      ['Cancelled', 'Cancelled'],
    ];
    const history = expected.map(([stage], index) => ({
      stage,
      at: `2026-12-${String(index + 1).padStart(2, '0')}T10:00:00.000Z`,
    }));
    const view = asItem(panelView(validProperty({ history }), NOW));
    checkDeepEqual(
      view.timeline.map((row) => row.label),
      expected.map(([, label]) => label),
      'labels',
    );
  });

  it('shows Other stage for an unknown code and skips entries with a bad at', () => {
    const history: unknown[] = [
      { stage: 'PathologistRequested', at: '2026-12-17T09:05:00.000Z' },
      { stage: 'SomethingElse', at: '2026-12-17T10:05:00.000Z' },
      { stage: 'SampleReceived', at: 'not-a-date' },
      { stage: 'SlidesUploaded' },
      null,
      { at: '2026-12-17T11:05:00.000Z' },
      { stage: 'constructor', at: '2026-12-17T12:05:00.000Z' },
    ];
    const view = asItem(panelView(validProperty({ history }), NOW));
    checkDeepEqual(
      view.timeline.map((row) => row.label),
      ['Pathologist requested', 'Other stage', 'Other stage', 'Other stage'],
      'labels',
    );
  });
});

describe('panelView dates', () => {
  it('formats UTC by hand, including single-digit days and midnight', () => {
    const view = asItem(panelView(validProperty({ lastEventAt: '2026-01-05T00:04:00.000Z' }), NOW));
    checkEqual(view.updated, '5 Jan 2026, 00:04 UTC', 'updated');
    const other = asItem(
      panelView(validProperty({ lastEventAt: '2026-12-18T13:27:45.000Z' }), new Date('2030-01-01T00:00:00.000Z')),
    );
    checkEqual(other.updated, '18 Dec 2026, 13:27 UTC', 'updated ignores now');
  });
});

describe('panelView malformed properties', () => {
  it('gives none for null, a string, a missing field, a wrong type and a non-array history', () => {
    const missing = validProperty();
    delete missing['synthetic'];
    const cases: unknown[] = [
      null,
      'a string',
      missing,
      validProperty({ type: 'project' }),
      validProperty({ history: 'nope' }),
      validProperty({ ref: 42 }),
      validProperty({ lastEventAt: 'not-a-date' }),
    ];
    for (const [index, property] of cases.entries()) {
      checkEqual(panelView(property, NOW).kind, 'none', `case ${index}`);
    }
  });
});

describe('panelView confidentiality', () => {
  it('never carries the ref, a ref prefix or a 16-hex run in any string', () => {
    const ref = 'case_0123456789abcdef';
    const stages = [
      'PathologistRequested',
      'PathologistAccepted',
      'SampleReceived',
      'SlidesUploaded',
      'PrereadQueued',
      'PrereadReady',
      'ReportInProgress',
      'ReportSigned',
      'ResultReleased',
    ];
    const history = stages.map((stage, index) => ({
      stage,
      at: `2026-12-${String(index + 1).padStart(2, '0')}T10:00:00.000Z`,
    }));
    const view = asItem(panelView(validProperty({ ref, history }), NOW));
    checkEqual(view.timeline.length, stages.length, 'timeline length');
    const json = JSON.stringify(view);
    check(!json.includes(ref), 'ref leaked');
    for (const prefix of ['case_', 'alert_', 'req_']) {
      check(!json.includes(prefix), `${prefix} leaked`);
    }
    check(!/[0-9a-f]{16}/.test(json), '16-hex run leaked');
  });
});
