import assert from 'node:assert/strict';

import {
  counties,
  countyById,
  diseaseById,
  diseases,
  guidanceSources,
  labTests,
  serviceRequests,
} from './index';

describe('counties', () => {
  it('has ids 1 to 47, each once', () => {
    assert.equal(counties.length, 47);
    const ids = counties.map((county) => county.id).sort((a, b) => a - b);
    assert.deepEqual(ids, Array.from({ length: 47 }, (_, index) => index + 1));
    assert.equal(new Set(ids).size, 47);
  });

  it('looks up a county by id', () => {
    assert.equal(countyById(1)?.name, 'Mombasa');
    assert.equal(countyById(999), undefined);
  });
});

describe('diseases and guidance sources', () => {
  it('gives every disease at least one guidance source', () => {
    assert.ok(diseases.length > 0);
    for (const disease of diseases) {
      assert.ok(guidanceSources(disease.id).length > 0, disease.id);
    }
  });

  it('only cites https guidance sources', () => {
    for (const disease of diseases) {
      for (const source of guidanceSources(disease.id)) {
        assert.ok(source.url.startsWith('https://'), source.url);
      }
    }
  });

  it('looks up a disease by id and returns no sources for an unknown id', () => {
    const first = diseases[0];
    assert.ok(first);
    assert.equal(diseaseById(first.id)?.id, first.id);
    assert.equal(diseaseById('not_a_disease'), undefined);
    assert.deepEqual(guidanceSources('not_a_disease'), []);
  });
});

describe('lab tests', () => {
  it('has exactly the four contracted tests with their turnaround hours', () => {
    const expected: Readonly<Record<string, number>> = {
      '9f7bb98a-1df9-4730-88b6-2226ffced0a0': 120,
      '9f7bb98a-7d8c-4d92-93b0-9b451e0b0b64': 120,
      '9f7bb988-3a72-42f5-8f8c-2991403db489': 120,
      '9f7bb988-7068-4bc4-a7c5-08c690da9482': 72,
    };
    assert.equal(labTests.length, 4);
    assert.deepEqual(new Set(labTests.map((test) => test.id)), new Set(Object.keys(expected)));
    for (const test of labTests) {
      assert.equal(test.turnaroundHours, expected[test.id], test.id);
    }
  });
});

describe('service request templates', () => {
  it('covers all four categories', () => {
    assert.deepEqual(
      new Set(serviceRequests.map((request) => request.category)),
      new Set(['ResultLate', 'CannotBook', 'Feedback', 'AccountHelp']),
    );
  });

  it('carries no digit sequence, address sign or clinical word', () => {
    const forbidden = ['diagnos', 'cancer', 'tumour', 'positive', 'negative', 'biopsy', 'symptom'];
    for (const request of serviceRequests) {
      assert.ok(!/\d{4,}/.test(request.text), request.text);
      assert.ok(!request.text.includes('@'), request.text);
      const lower = request.text.toLowerCase();
      for (const word of forbidden) {
        assert.ok(!lower.includes(word), `${word}: ${request.text}`);
      }
    }
  });
});
