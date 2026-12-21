import type { ChecklistStep } from '../jira/outbreak';

// Each step is a numbered heading of IDSR Booklet Three (sections 4 to 7), in response order. The
// guidelines say "district"; in Kenya the county health management team holds that role.
const BOOKLET_THREE = {
  title: 'Technical Guidelines for Integrated Disease Surveillance and Response in the WHO African Region, third edition, Booklet Three: Sections 4, 5, 6 and 7',
  url: 'https://iris.who.int/bitstream/handle/10665/312362/WHO-AF-WHE-CPI-03.2019-eng.pdf',
};

const step = (key: string, title: string, section: string): ChecklistStep => ({
  key,
  title,
  source: { title: `${BOOKLET_THREE.title}, §${section}`, url: BOOKLET_THREE.url },
});

export const IDSR_RESPONSE_STEPS: readonly ChecklistStep[] = [
  step('verify-confirm', 'Verify and confirm the outbreak or event', '4.2 Verify and confirm the outbreak or event'),
  step('notify-next-level', 'Notify the next level and alert neighbouring counties', '6.1 Declaring an outbreak and activating the response structures'),
  step('mobilize-rapid-response', 'Mobilize the rapid response team', '6.2 Mobilize Public Health Emergency Rapid Response Teams (PHERRT) for immediate action'),
  step('define-search-cases', 'Define a case and search for additional cases', '4.3 Define and search for additional cases'),
  step('line-list', 'Keep a line list of the additional cases', '4.4 Develop a line list and record information about the additional cases'),
  step('analyse-data', 'Analyse the outbreak data by time, place and person', '4.5 Analyse data about the outbreak'),
  step('control-measures', 'Implement prevention and control measures', '4.7 Implement prevention and control measures'),
  step('intensify-surveillance', 'Maintain and intensify surveillance', '4.9 Maintain and intensify surveillance'),
  step('situation-reports', 'Send regular situation reports', '6.4 Provide regular situation reports on the outbreak and events'),
  step('risk-communication', 'Communicate with the community during the outbreak', '7.4 Communicating before, during and after the outbreak'),
  step('document-response', 'Document the response', '6.5 Document the response'),
];
