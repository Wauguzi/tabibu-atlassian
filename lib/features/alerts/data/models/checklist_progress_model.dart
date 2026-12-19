import 'package:freezed_annotation/freezed_annotation.dart';
import 'package:tabibu/core/constants/enums.dart';

part 'checklist_progress_model.freezed.dart';
part 'checklist_progress_model.g.dart';

/// One response step as the county team ticked it in Jira.
@freezed
abstract class ChecklistStepModel with _$ChecklistStepModel {
  const factory ChecklistStepModel({
    @JsonKey(name: 'done') @Default(false) bool done,
    @JsonKey(name: 'at') @Default('') String at,
  }) = _ChecklistStepModel;

  const ChecklistStepModel._();

  factory ChecklistStepModel.fromJson(Map<String, dynamic> json) =>
      _$ChecklistStepModelFromJson(json);
}

/// IDSR checklist progress read back from Jira. `found: false` is the
/// empty progress: nothing has been ticked there yet.
@freezed
abstract class ChecklistProgressModel with _$ChecklistProgressModel {
  const factory ChecklistProgressModel({
    @JsonKey(name: 'found') @Default(false) bool found,
    @JsonKey(name: 'total') @Default(0) int total,
    @JsonKey(name: 'doneCount') @Default(0) int doneCount,
    @JsonKey(name: 'at') @Default('') String at,
    @JsonKey(name: 'steps')
    @Default(<String, ChecklistStepModel>{})
    Map<String, ChecklistStepModel> steps,
  }) = _ChecklistProgressModel;

  const ChecklistProgressModel._();

  factory ChecklistProgressModel.fromJson(Map<String, dynamic> json) {
    if (json['found'] != true) {
      return const ChecklistProgressModel();
    }
    final known = IdsrResponseStep.values.map((step) => step.value).toSet();
    final rawSteps = json['steps'];
    return ChecklistProgressModel(
      found: true,
      total: json['total'] is num ? (json['total'] as num).toInt() : 0,
      doneCount: json['doneCount'] is num
          ? (json['doneCount'] as num).toInt()
          : 0,
      at: json['at'] is String ? json['at'] as String : '',
      steps: {
        if (rawSteps is Map)
          for (final entry in rawSteps.entries)
            if (entry.key is String &&
                known.contains(entry.key) &&
                entry.value is Map)
              entry.key as String: ChecklistStepModel.fromJson(
                Map<String, dynamic>.from(entry.value as Map),
              ),
      },
    );
  }
}
