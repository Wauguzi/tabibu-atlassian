import { adminCopy, connectBodyText, createdReusedLine, demoStartedLine } from './admin-copy';

function check(actual: string, expected: string): void {
  if (actual !== expected) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

describe('createdReusedLine', () => {
  it('lists created and reused projects', () => {
    check(createdReusedLine(['TLAB', 'TOUT'], ['TSVC']), 'Ready. Created: TLAB, TOUT. Reused: TSVC.');
  });

  it('omits an empty list', () => {
    check(createdReusedLine(['TLAB'], []), 'Ready. Created: TLAB.');
    check(createdReusedLine([], ['TLAB', 'TOUT', 'TSVC']), 'Ready. Reused: TLAB, TOUT, TSVC.');
    check(createdReusedLine([], []), 'Ready.');
  });
});

describe('demoStartedLine', () => {
  it('reports the event count', () => {
    check(
      demoStartedLine(42),
      'Started: 42 events over about three minutes. Open Tabibu Lab to watch them arrive.',
    );
  });
});

describe('connectBodyText', () => {
  it('adds the paired note only when paired', () => {
    check(connectBodyText(false), adminCopy.connectBody);
    check(connectBodyText(true), `${adminCopy.connectBody} ${adminCopy.connectPairedNote}`);
  });
});
