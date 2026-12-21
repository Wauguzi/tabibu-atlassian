import assert from 'node:assert/strict';

import { JiraError, ok, type JiraResponse } from './client';

describe('ok', () => {
  it('passes 200 and 204 responses through', () => {
    const requests: JiraResponse[] = [
      { status: 200, body: { key: 'LAB-1' } },
      { status: 204, body: null },
    ];
    for (const res of requests) {
      assert.equal(ok(res, 'create issue'), res);
    }
  });

  it('throws JiraError with the status on 400 and 503', () => {
    for (const status of [400, 503]) {
      assert.throws(
        () => ok({ status, body: null }, 'create issue'),
        (error: unknown) => error instanceof JiraError && error.status === status && error.message.includes('create issue'),
      );
    }
  });
});
