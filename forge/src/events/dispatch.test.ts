import assert from 'node:assert/strict';

import type { AnyEnvelope } from '../contract';
import { dispatcher } from './dispatch';

const stage = { type: 'case.stageChanged' } as AnyEnvelope;
const alert = { type: 'alert.approved' } as AnyEnvelope;

describe('dispatcher', () => {
  it('sends each event to its own mirror', async () => {
    const seen: string[] = [];
    const apply = dispatcher({ 'case.stageChanged': async (e) => seen.push(e.type) }, () => undefined);
    await apply(stage);
    assert.deepEqual(seen, ['case.stageChanged']);
  });

  it('acknowledges a type with no mirror, and says so', async () => {
    const logs: string[] = [];
    await dispatcher({}, (l) => logs.push(l))(alert);
    assert.deepEqual(logs, ['no mirror for alert.approved']);
  });

  it('lets a mirror failure through, so the claim is released', async () => {
    const apply = dispatcher({ 'case.stageChanged': async () => Promise.reject(new Error('Jira down')) }, () => undefined);
    await assert.rejects(apply(stage), /Jira down/);
  });
});
