import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:bloc_concurrency/bloc_concurrency.dart';
import 'package:injectable/injectable.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/core/helpers/get_it_helper.dart';
import 'package:tabibu/core/services/analytics_service.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_state.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';

/// Response-checklist progress for one alert, read back from Jira. A
/// refresh supersedes the request still in flight.
@injectable
class ChecklistProgressBloc
    extends Bloc<ChecklistProgressEvent, ChecklistProgressState> {
  ChecklistProgressBloc(this._alerts, {AnalyticsService? analytics})
    : _analytics = analytics ?? getIt<AnalyticsService>(),
      super(const ChecklistProgressInitial()) {
    on<ChecklistProgressRequested>(_onRequested, transformer: restartable());
  }

  final AlertFirebase _alerts;
  final AnalyticsService _analytics;

  AppError _toAppError(Object e) => e is AppError ? e : .unknown;

  Future<void> _onRequested(
    ChecklistProgressRequested event,
    Emitter<ChecklistProgressState> emit,
  ) async {
    if (event.manual) {
      unawaited(_analytics.logChecklistProgressRefreshed());
    }
    emit(const ChecklistProgressLoadInProgress());
    // Only the newest read may emit, so overlapping reads can't land out of
    // order. A failed re-read keeps the last good progress on screen.
    var latest = 0;
    var shown = false;
    final reads = <Future<void>>[];
    void read() {
      final mine = ++latest;
      reads.add(() async {
        try {
          final progress = await _alerts.fetchChecklistProgress(event.alertUid);
          if (mine != latest || emit.isDone) return;
          shown = true;
          emit(ChecklistProgressLoadSuccess(progress: progress));
        } on Object catch (e) {
          if (mine != latest || emit.isDone || shown) return;
          emit(ChecklistProgressLoadFailure(error: _toAppError(e)));
        }
      }());
    }

    read();
    // The first signal re-reads too: a tick stored between the first read
    // and the listener attaching would otherwise be taken as already seen.
    String? lastAt;
    try {
      await emit.onEach<String>(
        _alerts.watchChecklistSignal(event.alertUid),
        onData: (at) {
          if (at.isEmpty || at == lastAt) return;
          lastAt = at;
          read();
        },
        onError: (_, _) {},
      );
    } on Object catch (_) {
      // The live signal is a bonus; Refresh still works without it.
    }
    // Every read finishes inside the handler, so none emits after it.
    await Future.wait(reads);
  }
}
