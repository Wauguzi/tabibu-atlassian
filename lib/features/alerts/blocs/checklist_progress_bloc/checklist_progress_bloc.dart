import 'package:bloc/bloc.dart';
import 'package:bloc_concurrency/bloc_concurrency.dart';
import 'package:injectable/injectable.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_state.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';

/// Response-checklist progress for one alert, read back from Jira. A
/// refresh supersedes the request still in flight.
@injectable
class ChecklistProgressBloc
    extends Bloc<ChecklistProgressEvent, ChecklistProgressState> {
  ChecklistProgressBloc(this._alerts)
    : super(const ChecklistProgressInitial()) {
    on<ChecklistProgressRequested>(_onRequested, transformer: restartable());
  }

  final AlertFirebase _alerts;

  AppError _toAppError(Object e) => e is AppError ? e : .unknown;

  Future<void> _onRequested(
    ChecklistProgressRequested event,
    Emitter<ChecklistProgressState> emit,
  ) async {
    emit(const ChecklistProgressLoadInProgress());
    try {
      final progress = await _alerts.fetchChecklistProgress(event.alertUid);
      emit(ChecklistProgressLoadSuccess(progress: progress));
    } on Object catch (e) {
      emit(ChecklistProgressLoadFailure(error: _toAppError(e)));
      return;
    }
    // Watch for the next tick: each new signal time re-reads the progress,
    // keeping the last good one on screen while it reloads. The first
    // snapshot only sets the baseline. A stream error ends the watch and
    // leaves the current state alone; the manual refresh still works.
    var first = true;
    String? lastAt;
    try {
      await emit.onEach<String>(
        _alerts.watchChecklistSignal(event.alertUid),
        onData: (at) async {
          if (first) {
            first = false;
            lastAt = at;
            return;
          }
          if (at.isEmpty || at == lastAt) return;
          lastAt = at;
          try {
            final progress = await _alerts.fetchChecklistProgress(
              event.alertUid,
            );
            emit(ChecklistProgressLoadSuccess(progress: progress));
          } on Object catch (_) {
            // Keep the last good progress on screen.
          }
        },
        onError: (_, _) {
          // Keep the last good progress on screen; the manual refresh works.
        },
      );
    } on Object catch (_) {
      // The signal stream ended; what is on screen stays on screen.
    }
  }
}
