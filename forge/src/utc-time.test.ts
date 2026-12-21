import assert from 'node:assert/strict';

import { formatUtc, utcTimeOf } from './utc-time';

describe('utc time', () => {
  it('formats a known instant exactly', () => {
    assert.equal(formatUtc(Date.parse('2026-12-19T00:21:30.096Z')), '19 Dec 2026, 00:21 UTC');
    assert.equal(utcTimeOf('2026-12-19T00:21:30.096Z'), '19 Dec 2026, 00:21 UTC');
  });

  it('pads a single-digit day, hour and minute', () => {
    assert.equal(utcTimeOf('2026-12-05T09:05:00Z'), '5 Dec 2026, 09:05 UTC');
  });

  it('gives undefined for a value that does not parse', () => {
    assert.equal(utcTimeOf('not-a-time'), undefined);
    assert.equal(utcTimeOf(''), undefined);
  });
});
