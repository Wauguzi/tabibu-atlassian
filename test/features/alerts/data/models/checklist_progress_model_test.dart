import 'package:flutter_test/flutter_test.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';

void main() {
  group('ChecklistProgressModel', () {
    test('parses a found progress and drops steps outside the eleven', () {
      final progress = ChecklistProgressModel.fromJson({
        'found': true,
        'total': 11,
        'doneCount': 1,
        'at': '2026-12-19T00:45:31.518Z',
        'steps': {
          'verify-confirm': {'done': true, 'at': '2026-12-19T00:45:31.518Z'},
          'not-a-step': {'done': true, 'at': '2026-12-19T00:45:31.518Z'},
        },
      });

      expect(progress.found, isTrue);
      expect(progress.total, 11);
      expect(progress.doneCount, 1);
      expect(progress.at, '2026-12-19T00:45:31.518Z');
      expect(progress.steps.keys, ['verify-confirm']);
      expect(progress.steps['verify-confirm']!.done, isTrue);
      expect(progress.steps['verify-confirm']!.at, '2026-12-19T00:45:31.518Z');
    });

    test('found false maps to the empty progress', () {
      expect(
        ChecklistProgressModel.fromJson({'found': false}),
        const ChecklistProgressModel(),
      );
    });

    test('missing fields read as the empty progress', () {
      expect(
        ChecklistProgressModel.fromJson({}),
        const ChecklistProgressModel(),
      );
    });
  });

  group('ChecklistStepModel', () {
    test('parses done and at', () {
      final step = ChecklistStepModel.fromJson({
        'done': false,
        'at': '2026-12-19T00:45:31.518Z',
      });

      expect(step.done, isFalse);
      expect(step.at, '2026-12-19T00:45:31.518Z');
    });
  });
}
