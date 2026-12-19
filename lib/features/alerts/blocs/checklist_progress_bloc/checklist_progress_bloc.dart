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
    }
  }
}
