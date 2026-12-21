import assert from 'node:assert/strict';

import { IDSR_RESPONSE_STEPS } from './checklist';

describe('IDSR response checklist', () => {
  it('has unique, write-back-safe keys', () => {
    const keys = IDSR_RESPONSE_STEPS.map((s) => s.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const key of keys) assert.match(key, /^[a-z0-9][a-z0-9-]{0,63}$/);
  });

  it('cites a numbered section of the guidelines over https for every step', () => {
    for (const s of IDSR_RESPONSE_STEPS) {
      assert.match(s.source.url, /^https:\/\//, s.key);
      assert.match(s.source.title, /, §[4-7]\.\d+ /, s.key);
    }
  });
});
