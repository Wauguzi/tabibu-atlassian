import assert from 'node:assert/strict';

import type { AnyEnvelope } from '../contract';
import { JiraError } from '../jira/client';
import type { Claim, EventLedger } from '../store/kvs';
import { handleEvent, type HandleDeps } from './handle';
import { sign, WINDOW_MS } from './verify';

const SECRET = 'a-pairing-secret-for-tests';
const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const event = {
  v: 1,
  eventId: 'evt_0123456789abcdef0123456789abcdef',
  type: 'case.stageChanged',
  occurredAt: '2026-12-18T11:59:00.000Z',
  facilityRef: 'fac_0123456789abcdef',
  synthetic: true,
  source: 'tabibu',
  payload: {
    caseRef: 'case_0123456789abcdef',
    test: { id: 't1', name: 'Histopathology examination', type: 'Histopathology and Cytology' },
    priority: 'Routine',
    stage: 'PathologistAccepted',
    stageAt: '2026-12-18T11:59:00.000Z',
    history: [{ stage: 'PathologistRequested', at: '2026-12-18T10:00:00.000Z' }],
    turnaroundHours: 120,
    dueAt: '2026-12-23T10:00:00.000Z',
    pathologist: { displayName: 'Dr. Example', role: 'Pathologist' },
  },
};

class MemoryLedger implements EventLedger {
  readonly state = new Map<string, 'pending' | 'done'>();
  async claim(id: string): Promise<Claim> {
    const s = this.state.get(id);
    if (s === 'done') return 'done';
    if (s === 'pending') return 'busy';
    this.state.set(id, 'pending');
    return 'claimed';
  }
  async complete(id: string): Promise<void> {
    this.state.set(id, 'done');
  }
  async release(id: string): Promise<void> {
    this.state.delete(id);
  }
}

function setup(over: Partial<HandleDeps> = {}) {
  const applied: AnyEnvelope[] = [];
  const logs: string[] = [];
  const ledger = new MemoryLedger();
  const locks = new Set<string>();
  const deps: HandleDeps = {
    secret: async () => SECRET,
    ledger,
    lockSubject: async (subject) => {
      if (locks.has(subject)) return false;
      locks.add(subject);
      return true;
    },
    unlockSubject: async (subject) => {
      locks.delete(subject);
    },
    apply: async (e) => {
      applied.push(e);
    },
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
  return { deps, applied, logs, ledger, locks };
}

function request(body: unknown, opts: { ts?: number; secret?: string; headerCase?: 'lower' | 'upper' } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const ts = String(opts.ts ?? NOW);
  const sig = sign(opts.secret ?? SECRET, ts, raw);
  const [t, s] = opts.headerCase === 'upper' ? ['X-Tabibu-Timestamp', 'X-Tabibu-Signature'] : ['x-tabibu-timestamp', 'x-tabibu-signature'];
  return { body: raw, headers: { [t]: [ts], [s]: [sig] } };
}

const withPayload = (p: Record<string, unknown>) => ({ ...event, payload: { ...event.payload, ...p } });

describe('handleEvent', () => {
  it('applies a signed, fresh, well-formed event once', async () => {
    const { deps, applied, ledger } = setup();
    const res = await handleEvent(request(event), deps);
    assert.equal(res.statusCode, 200);
    assert.equal(applied.length, 1);
    assert.equal(ledger.state.get(event.eventId), 'done');
  });

  it('treats a repeat as a duplicate and applies nothing', async () => {
    const { deps, applied } = setup();
    await handleEvent(request(event), deps);
    const res = await handleEvent(request(event), deps);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body), { duplicate: true });
    assert.equal(applied.length, 1);
  });

  it('reads header names in any case', async () => {
    const { deps } = setup();
    assert.equal((await handleEvent(request(event, { headerCase: 'upper' }), deps)).statusCode, 200);
  });

  for (const [name, req] of [
    ['a wrong secret', request(event, { secret: 'not-the-secret' })],
    ['a stale timestamp', request(event, { ts: NOW - WINDOW_MS - 1 })],
    ['a future timestamp', request(event, { ts: NOW + WINDOW_MS + 1 })],
    ['no headers', { body: JSON.stringify(event) }],
    ['a body changed after signing', { ...request(event), body: JSON.stringify({ ...event, synthetic: false }) }],
  ] as const) {
    it(`refuses ${name} with 401 before parsing`, async () => {
      const { deps, applied, logs } = setup();
      const res = await handleEvent(req, deps);
      assert.equal(res.statusCode, 401);
      assert.equal(res.body, '{}');
      assert.equal(applied.length, 0);
      assert.equal(logs.length, 0);
    });
  }

  it('refuses everything while unpaired', async () => {
    const { deps } = setup({ secret: async () => undefined });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 401);
  });

  it('refuses a body over 64 KB', async () => {
    const { deps } = setup();
    const big = request(withPayload({ test: { id: 't', name: 'x'.repeat(70_000), type: 't' } }));
    assert.equal((await handleEvent(big, deps)).statusCode, 413);
  });

  for (const [name, body] of [
    ['a field the contract does not name', withPayload({ patientName: 'Amina' })],
    ['an extra envelope field', { ...event, patient: 'x' }],
    ['a nested extra field', withPayload({ pathologist: { displayName: 'x', role: 'Pathologist', phone: '1' } })],
    ['a ref that is not a ref', withPayload({ caseRef: 'case_123" OR project = X' })],
    ['an unknown stage', withPayload({ stage: 'Diagnosed' })],
    ['an unknown type', { ...event, type: 'case.deleted' }],
    ['another version', { ...event, v: 2 }],
    ['an event id unfit for a key', { ...event, eventId: 'x'.repeat(600) }],
    ['malformed JSON', '{"v":1,'],
  ] as const) {
    it(`refuses ${name} with 400, signed or not`, async () => {
      const { deps, applied } = setup();
      const res = await handleEvent(request(body), deps);
      assert.equal(res.statusCode, 400);
      assert.equal(applied.length, 0);
    });
  }

  it('refuses a guidance link that is not https', async () => {
    const { deps } = setup();
    const alert = {
      ...event,
      type: 'alert.approved',
      payload: {
        alertRef: 'alert_0123456789abcdef',
        disease: { id: 'ebola_virus_disease', name: 'Ebola virus disease' },
        county: { id: 47, name: 'Nairobi' },
        epiWeek: '2026-W51',
        count: 1,
        audience: 'Clinicians',
        approvedText: { en: 'a', sw: 'b' },
        guidance: [{ title: 'WHO', url: 'http://example.com' }],
      },
    };
    assert.equal((await handleEvent(request(alert), deps)).statusCode, 400);
    alert.payload.guidance[0].url = 'https://www.who.int/';
    assert.equal((await handleEvent(request(alert), deps)).statusCode, 200);
  });

  it('answers 503 to a Jira 5xx, frees the claim, so the retry applies it', async () => {
    let fail = true;
    const { deps, applied, ledger } = setup({
      apply: async (e) => {
        if (fail) throw new JiraError(503, 'Jira said 503');
        applied.push(e);
      },
    });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 503);
    assert.equal(ledger.state.has(event.eventId), false);
    fail = false;
    assert.equal((await handleEvent(request(event), deps)).statusCode, 200);
    assert.equal(applied.length, 1);
  });

  it('answers 422 to a permanent Jira 4xx and frees the claim', async () => {
    const { deps, ledger } = setup({
      apply: async () => Promise.reject(new JiraError(400, 'create refused')),
    });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 422);
    assert.equal(ledger.state.has(event.eventId), false);
  });

  it('answers 422 to a failure a retry will not fix, and logs no event content', async () => {
    const { deps, logs } = setup({ apply: async () => Promise.reject(new Error('invalid project key')) });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 422);
    assert.ok(logs.every((l) => !l.includes('invalid project key')));
  });

  it('answers 503 to a network failure', async () => {
    const { deps } = setup({
      apply: async () => Promise.reject(new TypeError('fetch failed')),
    });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 503);
  });

  it('serialises events for one case while another case runs, and the retry applies after', async () => {
    let releaseApply!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const second = { ...event, eventId: 'evt_ffffffffffffffffffffffffffffffff' };
    const otherCase = {
      ...event,
      eventId: 'evt_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      payload: { ...event.payload, caseRef: 'case_fedcba9876543210' },
    };
    const { deps, applied, ledger } = setup({
      apply: async (e) => {
        if (e.eventId === event.eventId) {
          markEntered();
          await gate;
        }
        applied.push(e);
      },
    });
    const first = handleEvent(request(event), deps);
    await entered;
    const blocked = await handleEvent(request(second), deps);
    assert.equal(blocked.statusCode, 503);
    assert.equal(ledger.state.has(second.eventId), false);
    assert.equal((await handleEvent(request(otherCase), deps)).statusCode, 200);
    releaseApply();
    assert.equal((await first).statusCode, 200);
    assert.equal((await handleEvent(request(second), deps)).statusCode, 200);
    assert.deepEqual(
      applied.map((e) => e.eventId),
      [otherCase.eventId, event.eventId, second.eventId],
    );
  });

  it('frees the subject lock when apply throws, so the next event for the case runs', async () => {
    let fail = true;
    const { deps, locks } = setup({
      apply: async () => {
        if (fail) throw new JiraError(503, 'Jira said 503');
      },
    });
    assert.equal((await handleEvent(request(event), deps)).statusCode, 503);
    assert.equal(locks.size, 0);
    fail = false;
    const second = { ...event, eventId: 'evt_dddddddddddddddddddddddddddddddd' };
    assert.equal((await handleEvent(request(second), deps)).statusCode, 200);
    assert.equal(locks.size, 0);
  });

  it('answers 503 while another delivery holds the claim', async () => {
    const { deps, ledger } = setup();
    ledger.state.set(event.eventId, 'pending');
    assert.equal((await handleEvent(request(event), deps)).statusCode, 503);
  });
});
