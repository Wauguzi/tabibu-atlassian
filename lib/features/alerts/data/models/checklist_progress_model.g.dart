// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'checklist_progress_model.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

_ChecklistStepModel _$ChecklistStepModelFromJson(Map<String, dynamic> json) =>
    _ChecklistStepModel(
      done: json['done'] as bool? ?? false,
      at: json['at'] as String? ?? '',
    );

Map<String, dynamic> _$ChecklistStepModelToJson(_ChecklistStepModel instance) =>
    <String, dynamic>{'done': instance.done, 'at': instance.at};
