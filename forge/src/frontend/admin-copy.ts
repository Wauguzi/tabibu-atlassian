export const adminCopy = {
  intro:
    'Brings the lab queue, outbreak response and patient services desk into Jira. Patient details and clinical content stay in Tabibu.',
  setUpHeading: 'Set up',
  setUpBody:
    'Creates the three projects, or reuses them if they exist: Tabibu Lab, Tabibu Outbreaks and Tabibu Patient Services.',
  setUpButton: 'Set up Tabibu',
  setUpAgainButton: 'Run Set up again',
  demoHeading: 'Start the demo county',
  demoBody:
    'Sends about three minutes of synthetic cases, an outbreak alert and two patient requests through the same checks as live events. No real records are involved.',
  demoButton: 'Start the demo county',
  demoRunningWarning: 'A demo is already running. Try again in a few minutes.',
  connectHeading: 'Connect Tabibu',
  connectBody: 'Pairs this site with a Tabibu Firebase project. Only the Tabibu team needs this.',
  connectPairedNote: 'This site is paired. Connecting again replaces the secret, so Firebase must be paired again.',
  connectButton: 'Connect Tabibu',
  connectSecretWarning: 'Copy these now; the secret is not shown again.',
  urlLabel: 'Web trigger URL',
  cloudIdLabel: 'Cloud id',
  secretLabel: 'Secret',
  notAdminError: 'Only a Jira administrator can do this.',
  genericError: 'Something went wrong. Try again in a minute.',
};

export function createdReusedLine(created: readonly string[], reused: readonly string[]): string {
  const parts = ['Ready.'];
  if (created.length > 0) {
    parts.push(`Created: ${created.join(', ')}.`);
  }
  if (reused.length > 0) {
    parts.push(`Reused: ${reused.join(', ')}.`);
  }
  return parts.join(' ');
}

export function demoStartedLine(events: number): string {
  return `Started: ${events} events over about three minutes. Open Tabibu Lab to watch them arrive.`;
}

export function connectBodyText(paired: boolean): string {
  return paired ? `${adminCopy.connectBody} ${adminCopy.connectPairedNote}` : adminCopy.connectBody;
}
