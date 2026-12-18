import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Turnaround targets come from the contract table, never the source TAT fields.
const TURNAROUND_HOURS: Readonly<Record<string, number>> = {
  '9f7bb98a-1df9-4730-88b6-2226ffced0a0': 120,
  '9f7bb98a-7d8c-4d92-93b0-9b451e0b0b64': 120,
  '9f7bb988-3a72-42f5-8f8c-2991403db489': 120,
  '9f7bb988-7068-4bc4-a7c5-08c690da9482': 72,
};

const forgeRoot = join(__dirname, '..');
const sourceDir = join(forgeRoot, '..', 'functions', 'data');
const outDir = join(forgeRoot, 'src', 'data');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label}: expected an array`);
  }
  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw new Error(`${label}: expected object entries`);
    }
    return entry;
  });
}

function stringField(record: Record<string, unknown>, field: string, label: string): string {
  const value = record[field];
  if (typeof value !== 'string') {
    throw new Error(`${label}: expected a string ${field}`);
  }
  return value;
}

function numberField(record: Record<string, unknown>, field: string, label: string): number {
  const value = record[field];
  if (typeof value !== 'number') {
    throw new Error(`${label}: expected a number ${field}`);
  }
  return value;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(join(sourceDir, name), 'utf8')) as unknown;
}

function writeJson(name: string, data: unknown): void {
  writeFileSync(join(outDir, name), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

mkdirSync(outDir, { recursive: true });

const counties = records(readJson('counties.json'), 'counties.json')
  .map((entry) => ({
    id: numberField(entry, 'id', 'counties.json'),
    name: stringField(entry, 'name', 'counties.json'),
  }))
  .sort((a, b) => a.id - b.id);
writeJson('counties.json', counties);

const guidance = records(readJson('public_health_guidance.json'), 'public_health_guidance.json');
const guidanceIds = new Set(guidance.map((entry) => stringField(entry, 'diseaseId', 'public_health_guidance.json')));

const diseases = records(readJson('notifiable_diseases.json'), 'notifiable_diseases.json')
  .map((entry) => ({
    id: stringField(entry, 'diseaseId', 'notifiable_diseases.json'),
    name: stringField(entry, 'nameEn', 'notifiable_diseases.json'),
    reportingCategory: stringField(entry, 'reportingCategory', 'notifiable_diseases.json'),
  }))
  .filter((disease) => guidanceIds.has(disease.id))
  .sort((a, b) => compareStrings(a.id, b.id));
writeJson('diseases.json', diseases);

const guidanceSources: Record<string, { title: string; publisher: string; url: string }[]> = {};
for (const entry of [...guidance].sort((a, b) =>
  compareStrings(
    stringField(a, 'diseaseId', 'public_health_guidance.json'),
    stringField(b, 'diseaseId', 'public_health_guidance.json'),
  ),
)) {
  const diseaseId = stringField(entry, 'diseaseId', 'public_health_guidance.json');
  const sources = records(entry['sources'], 'public_health_guidance.json sources').flatMap((source) => {
    const url = source['url'];
    if (typeof url !== 'string' || url.length === 0) {
      return [];
    }
    return [
      {
        title: stringField(source, 'title', 'public_health_guidance.json sources'),
        publisher: stringField(source, 'publisher', 'public_health_guidance.json sources'),
        url,
      },
    ];
  });
  guidanceSources[diseaseId] = sources;
}
writeJson('guidance-sources.json', guidanceSources);

const labTests = records(readJson('lab_tests.json'), 'lab_tests.json')
  .filter((entry) => {
    const id = entry['labTestId'];
    return typeof id === 'string' && id in TURNAROUND_HOURS;
  })
  .map((entry) => {
    const id = stringField(entry, 'labTestId', 'lab_tests.json');
    const turnaroundHours = TURNAROUND_HOURS[id];
    if (turnaroundHours === undefined) {
      throw new Error(`lab_tests.json: no turnaround target for ${id}`);
    }
    return {
      id,
      name: stringField(entry, 'name', 'lab_tests.json'),
      type: stringField(entry, 'testTypeName', 'lab_tests.json'),
      turnaroundHours,
    };
  })
  .sort((a, b) => compareStrings(a.id, b.id));
if (labTests.length !== Object.keys(TURNAROUND_HOURS).length) {
  throw new Error('lab_tests.json: expected exactly the four contracted tests');
}
writeJson('lab-tests.json', labTests);
