import 'package:equatable/equatable.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';

sealed class ChecklistProgressState extends Equatable {
  const ChecklistProgressState();

  @override
  List<Object?> get props => [];
}

final class ChecklistProgressInitial extends ChecklistProgressState {
  const ChecklistProgressInitial();
}

final class ChecklistProgressLoadInProgress extends ChecklistProgressState {
  const ChecklistProgressLoadInProgress();
}

final class ChecklistProgressLoadSuccess extends ChecklistProgressState {
  const ChecklistProgressLoadSuccess({required this.progress});

  final ChecklistProgressModel progress;

  @override
  List<Object?> get props => [progress];
}

final class ChecklistProgressLoadFailure extends ChecklistProgressState {
  const ChecklistProgressLoadFailure({required this.error});

  final AppError error;

  @override
  List<Object?> get props => [error];
}
