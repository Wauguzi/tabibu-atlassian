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
  });
}
