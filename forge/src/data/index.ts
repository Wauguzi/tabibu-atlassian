import countiesJson from './counties.json';
import diseasesJson from './diseases.json';
import guidanceSourcesJson from './guidance-sources.json';
import labTestsJson from './lab-tests.json';
import serviceRequestsJson from './service-requests.json';

export interface County {
  id: number;
  name: string;
}

export interface Disease {
  id: string;
  name: string;
  reportingCategory: string;
}

export interface GuidanceSource {
  title: string;
  publisher: string;
  url: string;
}

export interface LabTest {
  id: string;
  name: string;
  type: string;
  turnaroundHours: number;
}

export type RequestCategory = 'ResultLate' | 'CannotBook' | 'Feedback' | 'AccountHelp';

export interface ServiceRequestTemplate {
  category: RequestCategory;
  text: string;
}

export const counties: readonly County[] = countiesJson;
export const diseases: readonly Disease[] = diseasesJson;
export const labTests: readonly LabTest[] = labTestsJson;
export const serviceRequests: readonly ServiceRequestTemplate[] =
  serviceRequestsJson as ServiceRequestTemplate[];

const sourcesByDisease: Readonly<Record<string, readonly GuidanceSource[]>> = guidanceSourcesJson;

export function guidanceSources(diseaseId: string): readonly GuidanceSource[] {
  return sourcesByDisease[diseaseId] ?? [];
}

export function countyById(id: number): County | undefined {
  return counties.find((county) => county.id === id);
}

export function diseaseById(id: string): Disease | undefined {
  return diseases.find((disease) => disease.id === id);
}
