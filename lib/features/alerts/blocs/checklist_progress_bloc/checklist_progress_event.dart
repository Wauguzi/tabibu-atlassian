import 'package:equatable/equatable.dart';

sealed class ChecklistProgressEvent extends Equatable {
  const ChecklistProgressEvent();

  @override
  List<Object?> get props => [];
}

final class ChecklistProgressRequested extends ChecklistProgressEvent {
  const ChecklistProgressRequested({
    required this.alertUid,
    this.manual = false,
  });

  final String alertUid;

  /// True only for a person's Refresh or Retry, never for an automatic load.
  final bool manual;

  @override
  List<Object?> get props => [alertUid, manual];
}
