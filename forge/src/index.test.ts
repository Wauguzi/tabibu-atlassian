import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as entry from './index';

describe('index', () => {
  it('exports every handler the manifest names', () => {
    const manifest = readFileSync(join(__dirname, '..', 'manifest.yml'), 'utf8');
    const handlers = [...manifest.matchAll(/handler: index\.(\w+)/g)].map((m) => m[1]);
    assert.ok(handlers.length >= 3);
    for (const name of handlers) {
      assert.equal(typeof (entry as Record<string, unknown>)[name], 'function', name);
    }
  });
});
