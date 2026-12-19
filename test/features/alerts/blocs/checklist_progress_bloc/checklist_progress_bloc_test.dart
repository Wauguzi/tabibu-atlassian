import 'dart:async';

import 'package:bloc_test/bloc_test.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_bloc.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_state.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';

class _MockAlerts extends Mock implements AlertFirebase {}

const _progress = ChecklistProgressModel(
  found: true,
  total: 11,
  doneCount: 1,
  at: '2026-12-19T00:45:31.518Z',
);

const _progressLater = ChecklistProgressModel(
  found: true,
  total: 11,
  doneCount: 2,
  at: '2026-12-19T00:50:31.518Z',
);

Future<void> _flush() async {
  for (var i = 0; i < 10; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  late _MockAlerts alerts;

  ChecklistProgressBloc build() => ChecklistProgressBloc(alerts);

  setUp(() {
    alerts = _MockAlerts();
  });

  group('ChecklistProgressBloc', () {
    test('starts initial', () {
      expect(build().state, const ChecklistProgressInitial());
    });

    blocTest<ChecklistProgressBloc, ChecklistProgressState>(
      'loading then success',
      build: build,
      setUp: () {
        when(
          () => alerts.fetchChecklistProgress('a1'),
        ).thenAnswer((_) async => _progress);
      },
      act: (bloc) => bloc.add(const ChecklistProgressRequested(alertUid: 'a1')),
      expect: () => [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progress),
      ],
      verify: (_) {
        verify(() => alerts.fetchChecklistProgress('a1')).called(1);
      },
    );

    blocTest<ChecklistProgressBloc, ChecklistProgressState>(
      'loading then failure',
      build: build,
      setUp: () {
        when(
          () => alerts.fetchChecklistProgress('a1'),
        ).thenThrow(AppError.unknown);
      },
      act: (bloc) => bloc.add(const ChecklistProgressRequested(alertUid: 'a1')),
      expect: () => [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadFailure(error: AppError.unknown),
      ],
    );

    blocTest<ChecklistProgressBloc, ChecklistProgressState>(
      'a second request restarts the first',
      build: build,
      setUp: () {
        final slow = Completer<ChecklistProgressModel>();
        when(
          () => alerts.fetchChecklistProgress('a1'),
        ).thenAnswer((_) => slow.future);
        when(
          () => alerts.fetchChecklistProgress('a2'),
        ).thenAnswer((_) async => _progress);
      },
      act: (bloc) async {
        bloc
          ..add(const ChecklistProgressRequested(alertUid: 'a1'))
          ..add(const ChecklistProgressRequested(alertUid: 'a2'));
      },
      expect: () => [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progress),
      ],
      verify: (_) {
        verify(() => alerts.fetchChecklistProgress('a1')).called(1);
        verify(() => alerts.fetchChecklistProgress('a2')).called(1);
      },
    );

    test(
      'a signal tick re-fetches once; the first snapshot never does',
      () async {
        final controller = StreamController<String>();
        addTearDown(controller.close);
        var fetches = 0;
        when(() => alerts.fetchChecklistProgress('a1')).thenAnswer((_) async {
          fetches += 1;
          return fetches == 1 ? _progress : _progressLater;
        });
        when(
          () => alerts.watchChecklistSignal('a1'),
        ).thenAnswer((_) => controller.stream);
        final bloc = build();
        final states = <ChecklistProgressState>[];
        final sub = bloc.stream.listen(states.add);
        addTearDown(sub.cancel);
        addTearDown(bloc.close);

        bloc.add(const ChecklistProgressRequested(alertUid: 'a1'));
        await _flush();
        expect(fetches, 1);

        controller.add('2026-12-19T00:45:31.518Z');
        await _flush();
        expect(fetches, 1);

        controller.add('2026-12-19T00:45:31.518Z');
        await _flush();
        expect(fetches, 1);

        controller.add('2026-12-19T00:50:31.518Z');
        await _flush();
        expect(fetches, 2);
        expect(states, [
          const ChecklistProgressLoadInProgress(),
          const ChecklistProgressLoadSuccess(progress: _progress),
          const ChecklistProgressLoadSuccess(progress: _progressLater),
        ]);
      },
    );

    test('a signal stream error keeps the last progress', () async {
      final controller = StreamController<String>();
      addTearDown(controller.close);
      when(
        () => alerts.fetchChecklistProgress('a1'),
      ).thenAnswer((_) async => _progress);
      when(
        () => alerts.watchChecklistSignal('a1'),
      ).thenAnswer((_) => controller.stream);
      final bloc = build();
      addTearDown(bloc.close);

      bloc.add(const ChecklistProgressRequested(alertUid: 'a1'));
      await _flush();
      expect(
        bloc.state,
        const ChecklistProgressLoadSuccess(progress: _progress),
      );

      controller.addError(AppError.unknown);
      await _flush();

      expect(
        bloc.state,
        const ChecklistProgressLoadSuccess(progress: _progress),
      );
      verify(() => alerts.fetchChecklistProgress('a1')).called(1);
    });
  });
}
