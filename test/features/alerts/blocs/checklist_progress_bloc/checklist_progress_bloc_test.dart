import 'dart:async';

import 'package:bloc_test/bloc_test.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/core/services/analytics_service.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_bloc.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_state.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';

class _MockAlerts extends Mock implements AlertFirebase {}

class _MockAnalytics extends Mock implements AnalyticsService {}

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
  late _MockAnalytics analytics;

  ChecklistProgressBloc build() =>
      ChecklistProgressBloc(alerts, analytics: analytics);

  setUp(() {
    alerts = _MockAlerts();
    analytics = _MockAnalytics();
    when(
      () => analytics.logChecklistProgressRefreshed(),
    ).thenAnswer((_) async {});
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
      'a manual request logs one refresh event',
      build: build,
      setUp: () {
        when(
          () => alerts.fetchChecklistProgress('a1'),
        ).thenAnswer((_) async => _progress);
      },
      act: (bloc) => bloc.add(
        const ChecklistProgressRequested(alertUid: 'a1', manual: true),
      ),
      expect: () => [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progress),
      ],
      verify: (_) {
        verify(() => analytics.logChecklistProgressRefreshed()).called(1);
      },
    );

    blocTest<ChecklistProgressBloc, ChecklistProgressState>(
      'an automatic request logs nothing',
      build: build,
      setUp: () {
        when(
          () => alerts.fetchChecklistProgress('a1'),
        ).thenAnswer((_) async => _progress);
      },
      act: (bloc) => bloc.add(const ChecklistProgressRequested(alertUid: 'a1')),
      verify: (_) {
        verifyNever(() => analytics.logChecklistProgressRefreshed());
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

    test('reads at once, re-reads on the first signal and on each new one, '
        'and never on a repeat', () async {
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

      // A tick stored before the listener attached arrives as the first
      // signal, so it is read rather than taken as already seen.
      controller.add('2026-12-19T00:45:31.518Z');
      await _flush();
      expect(fetches, 2);

      controller.add('2026-12-19T00:45:31.518Z');
      await _flush();
      expect(fetches, 2);

      controller.add('2026-12-19T00:50:31.518Z');
      await _flush();
      expect(fetches, 3);
      expect(states, [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progress),
        const ChecklistProgressLoadSuccess(progress: _progressLater),
      ]);
    });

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
      controller.add('2026-12-19T00:45:31.518Z');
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
      verify(() => alerts.fetchChecklistProgress('a1')).called(2);
    });

    test('only the newest read emits when reads land out of order', () async {
      final controller = StreamController<String>();
      addTearDown(controller.close);
      final reads = [
        Completer<ChecklistProgressModel>(),
        Completer<ChecklistProgressModel>(),
        Completer<ChecklistProgressModel>(),
      ];
      var calls = 0;
      when(
        () => alerts.fetchChecklistProgress('a1'),
      ).thenAnswer((_) => reads[calls++].future);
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
      controller.add('2026-12-19T00:45:31.518Z');
      await _flush();
      controller.add('2026-12-19T00:50:31.518Z');
      await _flush();
      expect(calls, 3);

      reads[2].complete(_progressLater);
      await _flush();
      reads[1].complete(_progress);
      reads[0].complete(_progress);
      await _flush();

      expect(states, [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progressLater),
      ]);
    });

    test('a read in flight when the signal closes still lands, inside the '
        'handler', () async {
      final controller = StreamController<String>();
      final pending = Completer<ChecklistProgressModel>();
      var calls = 0;
      when(() => alerts.fetchChecklistProgress('a1')).thenAnswer((_) {
        calls += 1;
        return calls == 1 ? Future.value(_progress) : pending.future;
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
      controller.add('2026-12-19T00:50:31.518Z');
      await _flush();
      expect(calls, 2);

      await controller.close();
      pending.complete(_progressLater);
      await _flush();

      expect(states, [
        const ChecklistProgressLoadInProgress(),
        const ChecklistProgressLoadSuccess(progress: _progress),
        const ChecklistProgressLoadSuccess(progress: _progressLater),
      ]);
    });
  });
}
