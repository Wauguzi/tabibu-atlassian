import assert from 'node:assert/strict';

import { InvocationErrorCode } from '@forge/events';

import type { JiraClient, JiraResponse, Route } from '../jira/client';
import { IDSR_RESPONSE_STEPS } from '../data/checklist';
import { onIssueUpdated, type IssueUpdatedEvent, type WriteBackDeps } from './write-back';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Handler = (
  method: string,
  path: string,
  body: unknown,
) => JiraResponse | undefined | Promise<JiraResponse | undefined>;

class Fake implements JiraClient {
  calls: Call[] = [];
  constructor(private readonly handler: Handler) {}
  async call(method: 'GET' | 'POST' | 'PUT', path: Route, body?: unknown): Promise<JiraResponse> {
    this.calls.push({ method, path: path.value, body });
    const res = await this.handler(method, path.value, body);
    if (!res) throw new Error(`unexpected call ${method} ${path.value}`);
    return res;
  }
}

const ALERT_REF = 'alert_0123456789abcdef';
const STEP_KEY = 'verify-confirm';
const NOW = new Date('2026-12-19T10:00:00.000Z');
const titleOf = (index: number): string => IDSR_RESPONSE_STEPS[index]?.title ?? '';

function subtask(title: string, category: string): unknown {
  return { fields: { summary: title, status: { statusCategory: { key: category } } } };
}

interface FixtureOptions {
  stepProperty?: JiraResponse;
  issueStatus?: number;
  parentStatus?: number;
  parentProperty?: JiraResponse;
  itemCategory?: string;
  subtasks?: unknown[];
  subtasksGate?: Promise<void>;
  onSubtasksRead?: () => void;
}

function fixture(options: FixtureOptions = {}): Fake {
  const subtasks = options.subtasks ?? [
    subtask(titleOf(0), 'done'),
    subtask(titleOf(1), 'new'),
    subtask(titleOf(2), 'done'),
    subtask('Book the venue', 'done'),
  ];
  return new Fake(async (method, path) => {
    if (method !== 'GET') return undefined;
    if (path === '/rest/api/3/issue/TOUT-5/properties/tabibu-step') {
      return (
        options.stepProperty ?? {
          status: 200,
          body: { value: { alertRef: ALERT_REF, stepKey: STEP_KEY } },
        }
      );
    }
    if (path === '/rest/api/3/issue/TOUT-5?fields=parent,status') {
      return {
        status: options.issueStatus ?? 200,
        body: {
          fields: {
            parent: { key: 'TOUT-1' },
            status: { statusCategory: { key: options.itemCategory ?? 'done' } },
          },
        },
      };
    }
    if (path === '/rest/api/3/issue/TOUT-1?fields=subtasks') {
      options.onSubtasksRead?.();
      await options.subtasksGate;
      return { status: options.parentStatus ?? 200, body: { fields: { subtasks } } };
    }
    if (path === '/rest/api/3/issue/TOUT-1/properties/tabibu') {
      return (
        options.parentProperty ?? {
          status: 200,
          body: {
            value: {
              ref: ALERT_REF,
              type: 'incident',
              synthetic: false,
              lastEventAt: '2026-12-18T00:00:00.000Z',
              history: [],
            },
          },
        }
      );
    }
    return undefined;
  });
}

function sentBody(property: Record<string, unknown>): JiraResponse {
  return { status: 200, body: { value: property } };
}

function setup(
  jira: Fake,
  sendStatus = 200,
  sendThrows = false,
  outbreakKey: string | null = 'TOUT',
) {
  const sent: string[] = [];
  const logs: string[] = [];
  const deps: WriteBackDeps = {
    jira,
    send: async (body: string) => {
      if (sendThrows) throw new Error('remote unreachable');
      sent.push(body);
      return sendStatus;
    },
    now: () => NOW,
    log: (line) => logs.push(line),
    outbreakProjectKey: async () => outbreakKey ?? undefined,
  };
  return { deps, sent, logs };
}

// InvocationError's constructor returns toJSON() rather than this, so the retry
// signal is a plain {_retry, retryOptions} object, never an instance.
function isInvocationError(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { _retry?: unknown; retryOptions?: unknown };
  return candidate._retry === true && typeof candidate.retryOptions === 'object' && candidate.retryOptions !== null;
}

function retryReasonOf(value: unknown): string | undefined {
  if (!isInvocationError(value)) return undefined;
  return (value as { retryOptions: { retryReason?: string } }).retryOptions.retryReason;
}

const EVENT: IssueUpdatedEvent = {
  issue: { key: 'TOUT-5' },
  changelog: { items: [{ field: 'status', fromString: 'To Do', toString: 'Done' }] },
};

describe('checklist write-back', () => {
  it('sends exactly the seven keys on a tick, counting only checklist steps', async () => {
    const { deps, sent } = setup(fixture());
    await onIssueUpdated(EVENT, deps);
    assert.equal(sent.length, 1);
    const raw = sent[0] ?? '';
    assert.match(raw, /^\{"op":"checklist\.progress","alertRef":"alert_[0-9a-f]{16}","stepKey":"verify-confirm","done":true,"doneCount":2,"total":3,"at":"2026-12-19T10:00:00\.000Z"\}$/);
    const body = JSON.parse(raw) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body), ['op', 'alertRef', 'stepKey', 'done', 'doneCount', 'total', 'at']);
    assert.doesNotMatch(raw, /TOUT-5|TOUT-1|Verify and confirm|Mobilize/);
  });

  it('sends done false on an untick, with the counts as they now stand', async () => {
    const { deps, sent } = setup(
      fixture({
        itemCategory: 'indeterminate',
        subtasks: [subtask(titleOf(0), 'new'), subtask(titleOf(1), 'new'), subtask(titleOf(2), 'done')],
      }),
    );
    await onIssueUpdated(EVENT, deps);
    const body = JSON.parse(sent[0] ?? '{}') as Record<string, unknown>;
    assert.equal(body['done'], false);
    assert.equal(body['doneCount'], 1);
    assert.equal(body['total'], 3);
  });

  it('does nothing, not even a read, when the changelog has no status item', async () => {
    const jira = fixture();
    const { deps, sent } = setup(jira);
    await onIssueUpdated(
      { issue: { key: 'TOUT-5' }, changelog: { items: [{ field: 'summary' }] } },
      deps,
    );
    assert.equal(jira.calls.length, 0);
    assert.equal(sent.length, 0);
  });

  it('ignores another project entirely: no call, no send, no log', async () => {
    const jira = fixture();
    const { deps, sent, logs } = setup(jira);
    await onIssueUpdated(
      {
        issue: { key: 'TLAB-12' },
        changelog: { items: [{ field: 'status', fromString: 'To Do', toString: 'Done' }] },
      },
      deps,
    );
    assert.equal(jira.calls.length, 0);
    assert.equal(sent.length, 0);
    assert.deepEqual(logs, []);
  });

  it('does nothing when there is no outbreak config', async () => {
    const jira = fixture();
    const { deps, sent, logs } = setup(jira, 200, false, null);
    await onIssueUpdated(EVENT, deps);
    assert.equal(jira.calls.length, 0);
    assert.equal(sent.length, 0);
    assert.deepEqual(logs, []);
  });

  it('matches a lower-case stored project key', async () => {
    const { deps, sent } = setup(fixture(), 200, false, 'tout');
    await onIssueUpdated(EVENT, deps);
    assert.equal(sent.length, 1);
  });

  it('stops when there is no tabibu-step property', async () => {
    const { deps, sent } = setup(fixture({ stepProperty: { status: 404, body: {} } }));
    const result = await onIssueUpdated(EVENT, deps);
    assert.equal(result, undefined);
    assert.equal(sent.length, 0);
  });

  for (const [name, optionsFor] of [
    ['the step property', (status: number): FixtureOptions => ({ stepProperty: { status, body: {} } })],
    ['the issue', (status: number): FixtureOptions => ({ issueStatus: status })],
    ['the parent', (status: number): FixtureOptions => ({ parentStatus: status })],
    ['the parent property', (status: number): FixtureOptions => ({ parentProperty: { status, body: {} } })],
  ] as const) {
    it(`retries a 503 reading ${name} and sends nothing`, async () => {
      const { deps, sent, logs } = setup(fixture(optionsFor(503)));
      const result = await onIssueUpdated(EVENT, deps);
      assert.ok(isInvocationError(result), `reading ${name}`);
      assert.equal(retryReasonOf(result), InvocationErrorCode.FUNCTION_RETRY_REQUEST);
      assert.equal(sent.length, 0);
      assert.match(logs[0] ?? '', /could not read/);
      assert.match(logs[0] ?? '', /retry requested/);
    });

    it(`returns the rate-limited code on a 429 reading ${name} and sends nothing`, async () => {
      const { deps, sent, logs } = setup(fixture(optionsFor(429)));
      const result = await onIssueUpdated(EVENT, deps);
      assert.ok(isInvocationError(result), `reading ${name}`);
      assert.equal(retryReasonOf(result), InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED);
      assert.equal(sent.length, 0);
      assert.match(logs[0] ?? '', /retry requested/);
    });
  }

  it('stops on a malformed tabibu-step property or one with extra keys', async () => {
    for (const property of [
      { alertRef: ALERT_REF },
      { alertRef: ALERT_REF, stepKey: STEP_KEY, summary: 'Verify and confirm' },
      { alertRef: ALERT_REF, stepKey: STEP_KEY, extra: 1 },
    ]) {
      const { deps, sent } = setup(fixture({ stepProperty: sentBody(property) }));
      await onIssueUpdated(EVENT, deps);
      assert.equal(sent.length, 0, JSON.stringify(property));
    }
  });

  it('stops on a bad alert reference or step key', async () => {
    for (const property of [
      { alertRef: 'alert_ZZZZ', stepKey: STEP_KEY },
      { alertRef: 'case_0123456789abcdef', stepKey: STEP_KEY },
      { alertRef: ALERT_REF, stepKey: 'Verify Confirm' },
      { alertRef: ALERT_REF, stepKey: '-leading-dash' },
      { alertRef: ALERT_REF, stepKey: '' },
    ]) {
      const { deps, sent } = setup(fixture({ stepProperty: sentBody(property) }));
      await onIssueUpdated(EVENT, deps);
      assert.equal(sent.length, 0, JSON.stringify(property));
    }
  });

  it('stops unless the parent property is the incident for this alert reference', async () => {
    for (const value of [
      { ref: 'alert_fedcba9876543210', type: 'incident', synthetic: false },
      { ref: ALERT_REF, type: 'lab', synthetic: false },
      { ref: ALERT_REF, synthetic: false },
    ]) {
      const { deps, sent } = setup(fixture({ parentProperty: sentBody(value) }));
      await onIssueUpdated(EVENT, deps);
      assert.equal(sent.length, 0, JSON.stringify(value));
    }
  });

  // Live alerts on this project are marked synthetic too, so a synthetic
  // incident must still write back.
  it('still sends for a synthetic incident', async () => {
    const { deps, sent } = setup(
      fixture({ parentProperty: sentBody({ ref: ALERT_REF, type: 'incident', synthetic: true }) }),
    );
    await onIssueUpdated(EVENT, deps);
    assert.equal(sent.length, 1);
  });

  it('stops when the parent has no checklist steps, or more than a hundred', async () => {
    const many = Array.from({ length: 101 }, () => subtask(titleOf(0), 'done'));
    for (const subtasks of [[subtask('Book the venue', 'done')], many]) {
      const { deps, sent } = setup(fixture({ subtasks }));
      await onIssueUpdated(EVENT, deps);
      assert.equal(sent.length, 0, `${subtasks.length} sub-tasks`);
    }
  });

  it('logs a 4xx send as refused, with no body and no retry', async () => {
    const { deps, sent, logs } = setup(fixture(), 400);
    const result = await onIssueUpdated(EVENT, deps);
    assert.equal(result, undefined);
    assert.equal(sent.length, 1);
    assert.equal(logs.length, 1);
    assert.match(logs[0] ?? '', /TOUT-5/);
    assert.match(logs[0] ?? '', /send refused \(status 400\)/);
    assert.doesNotMatch(logs[0] ?? '', /alert_|Verify|checklist\.progress/);
  });

  it('returns an InvocationError retry on a 429 or 5xx send, logging no body', async () => {
    for (const status of [429, 500, 503]) {
      const { deps, sent, logs } = setup(fixture(), status);
      const result = await onIssueUpdated(EVENT, deps);
      assert.ok(isInvocationError(result), `status ${status}`);
      assert.equal(sent.length, 1);
      assert.equal(logs.length, 1);
      assert.match(logs[0] ?? '', /TOUT-5/);
      assert.match(logs[0] ?? '', new RegExp(`send failed \\(status ${status}\\); retry requested`));
      assert.doesNotMatch(logs[0] ?? '', /alert_|Verify|checklist\.progress/);
    }
  });

  it('returns an InvocationError retry when the send itself throws', async () => {
    const { deps, logs } = setup(fixture(), 200, true);
    const result = await onIssueUpdated(EVENT, deps);
    assert.ok(isInvocationError(result));
    assert.match(logs.join('\n'), /TOUT-5/);
    assert.match(logs.join('\n'), /send failed \(Error\); retry requested/);
  });

  it('takes at before the reads, so a slow earlier tick cannot overtake a later one', async () => {
    let releaseReads!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    let markRead!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      markRead = resolve;
    });
    let clock = Date.parse('2026-12-19T10:00:00.000Z');
    const sent: { who: string; body: Record<string, unknown> }[] = [];
    const depsFor = (jira: Fake, who: string): WriteBackDeps => ({
      jira,
      send: async (body: string) => {
        sent.push({ who, body: JSON.parse(body) as Record<string, unknown> });
        return 200;
      },
      now: () => new Date((clock += 1000)),
      log: () => undefined,
      outbreakProjectKey: async () => 'TOUT',
    });
    const slow = fixture({
      subtasks: [subtask(titleOf(0), 'done'), subtask(titleOf(1), 'new'), subtask(titleOf(2), 'new')],
      subtasksGate: gate,
      onSubtasksRead: () => markRead(),
    });
    const fast = fixture({
      subtasks: [subtask(titleOf(0), 'done'), subtask(titleOf(1), 'done'), subtask(titleOf(2), 'new')],
    });

    const slowRun = onIssueUpdated(EVENT, depsFor(slow, 'slow'));
    await readStarted;
    await onIssueUpdated(EVENT, depsFor(fast, 'fast'));
    releaseReads();
    await slowRun;

    const slowBody = sent.find((entry) => entry.who === 'slow')?.body;
    const fastBody = sent.find((entry) => entry.who === 'fast')?.body;
    assert.equal(slowBody?.['doneCount'], 1);
    assert.equal(fastBody?.['doneCount'], 2);
    assert.ok(String(slowBody?.['at']) < String(fastBody?.['at']));
  });
});
