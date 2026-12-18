export const TABIBU_WEB_URL = 'https://tabibu-atlassian.web.app/';

export const panelCopy = {
  titles: {
    lab: 'Lab case',
    qa: 'QA review',
    incident: 'Outbreak response',
    request: 'Patient request',
  },
  demoData: 'Demo data',
  mirroredNote: 'Mirrored from Tabibu. Patient details and clinical content stay in Tabibu.',
  emptyTimeline: "Tabibu keeps this item's history.",
  notMirrored: 'This work item is not mirrored from Tabibu.',
  openInTabibu: 'Open in Tabibu',
  months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  stageLabels: {
    PathologistRequested: 'Pathologist requested',
    PathologistAccepted: 'Pathologist accepted',
    PathologistRejected: 'Pathologist declined',
    SampleReceived: 'Sample received',
    SlidesUploaded: 'Slides uploaded',
    PrereadQueued: 'Pre-read queued',
    PrereadReady: 'Pre-read ready',
    PrereadFailed: 'Pre-read failed',
    ReportInProgress: 'Report in progress',
    ReportSigned: 'Report signed',
    DiscussionRequested: 'Discussion requested',
    DiscussionBooked: 'Discussion booked',
    ResultReleased: 'Result released',
    Completed: 'Completed',
    Cancelled: 'Cancelled',
  },
  otherStage: 'Other stage',
};

export function lastUpdateText(updated: string): string {
  return `Last update: ${updated}`;
}
