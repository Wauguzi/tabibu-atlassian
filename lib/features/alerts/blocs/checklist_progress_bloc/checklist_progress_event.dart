import 'package:equatable/equatable.dart';

sealed class ChecklistProgressEvent extends Equatable {
  const ChecklistProgressEvent();

  @override
  List<Object?> get props => [];
}

final class ChecklistProgressRequested extends ChecklistProgressEvent {
  const ChecklistProgressRequested({required this.alertUid});

  final String alertUid;

  @override
  List<Object?> get props => [alertUid];
}
