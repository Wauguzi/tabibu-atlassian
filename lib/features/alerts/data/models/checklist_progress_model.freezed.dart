// GENERATED CODE - DO NOT MODIFY BY HAND
// coverage:ignore-file
// ignore_for_file: type=lint, type=warning, deprecated_member_use, deprecated_member_use_from_same_package
// ignore_for_file: unused_element, deprecated_member_use, deprecated_member_use_from_same_package, use_function_type_syntax_for_parameters, unnecessary_const, avoid_init_to_null, invalid_override_different_default_values_named, prefer_expression_function_bodies, annotate_overrides, invalid_annotation_target, unnecessary_question_mark

part of 'checklist_progress_model.dart';

// **************************************************************************
// FreezedGenerator
// **************************************************************************

// GENERATED CODE - DO NOT MODIFY BY HAND
// dart format off
T _$identity<T>(T value) => value;

/// @nodoc
mixin _$ChecklistStepModel {

@JsonKey(name: 'done') bool get done;@JsonKey(name: 'at') String get at;
/// Create a copy of ChecklistStepModel
/// with the given fields replaced by the non-null parameter values.
@JsonKey(includeFromJson: false, includeToJson: false)
@pragma('vm:prefer-inline')
$ChecklistStepModelCopyWith<ChecklistStepModel> get copyWith => _$ChecklistStepModelCopyWithImpl<ChecklistStepModel>(this as ChecklistStepModel, _$identity);

  /// Serializes this ChecklistStepModel to a JSON map.
  Map<String, dynamic> toJson();


@override
bool operator ==(Object other) {
  final _this = this as ChecklistStepModel;
  return identical(this, other) || (other.runtimeType == runtimeType&&other is ChecklistStepModel&&(identical(other.done, _this.done) || other.done == _this.done)&&(identical(other.at, _this.at) || other.at == _this.at));
}

@JsonKey(includeFromJson: false, includeToJson: false)
@override
int get hashCode {
  final _this = this as ChecklistStepModel;
  return Object.hash(runtimeType,_this.done,_this.at);
}

@override
String toString() {
  final _this = this as ChecklistStepModel;
  return 'ChecklistStepModel(done: ${_this.done}, at: ${_this.at})';
}


}

/// @nodoc
abstract mixin class $ChecklistStepModelCopyWith<$Res>  {
  factory $ChecklistStepModelCopyWith(ChecklistStepModel value, $Res Function(ChecklistStepModel) _then) = _$ChecklistStepModelCopyWithImpl;
@useResult
$Res call({
@JsonKey(name: 'done') bool done,@JsonKey(name: 'at') String at
});




}
/// @nodoc
class _$ChecklistStepModelCopyWithImpl<$Res>
    implements $ChecklistStepModelCopyWith<$Res> {
  _$ChecklistStepModelCopyWithImpl(this._self, this._then);

  final ChecklistStepModel _self;
  final $Res Function(ChecklistStepModel) _then;

/// Create a copy of ChecklistStepModel
/// with the given fields replaced by the non-null parameter values.
@pragma('vm:prefer-inline') @override $Res call({Object? done = null,Object? at = null,}) {
  return _then(ChecklistStepModel(
done: null == done ? _self.done : done // ignore: cast_nullable_to_non_nullable
as bool,at: null == at ? _self.at : at // ignore: cast_nullable_to_non_nullable
as String,
  ));
}

}


/// Adds pattern-matching-related methods to [ChecklistStepModel].
extension ChecklistStepModelPatterns on ChecklistStepModel {
/// A variant of `map` that fallback to returning `orElse`.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case _:
///     return orElse();
/// }
/// ```

@optionalTypeArgs TResult maybeMap<TResult extends Object?>(TResult Function( _ChecklistStepModel value)?  $default,{required TResult orElse(),}){
final _that = this;
switch (_that) {
case _ChecklistStepModel() when $default != null:
return $default(_that);case _:
  return orElse();

}
}
/// A `switch`-like method, using callbacks.
///
/// Callbacks receives the raw object, upcasted.
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case final Subclass2 value:
///     return ...;
/// }
/// ```

@optionalTypeArgs TResult map<TResult extends Object?>(TResult Function( _ChecklistStepModel value)  $default,){
final _that = this;
switch (_that) {
case _ChecklistStepModel():
return $default(_that);case _:
  throw StateError('Unexpected subclass');

}
}
/// A variant of `map` that fallback to returning `null`.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case _:
///     return null;
/// }
/// ```

@optionalTypeArgs TResult? mapOrNull<TResult extends Object?>(TResult? Function( _ChecklistStepModel value)?  $default,){
final _that = this;
switch (_that) {
case _ChecklistStepModel() when $default != null:
return $default(_that);case _:
  return null;

}
}
/// A variant of `when` that fallback to an `orElse` callback.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case _:
///     return orElse();
/// }
/// ```

@optionalTypeArgs TResult maybeWhen<TResult extends Object?>(TResult Function(@JsonKey(name: 'done')  bool done, @JsonKey(name: 'at')  String at)?  $default,{required TResult orElse(),}) {final _that = this;
switch (_that) {
case _ChecklistStepModel() when $default != null:
return $default(_that.done,_that.at);case _:
  return orElse();

}
}
/// A `switch`-like method, using callbacks.
///
/// As opposed to `map`, this offers destructuring.
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case Subclass2(:final field2):
///     return ...;
/// }
/// ```

@optionalTypeArgs TResult when<TResult extends Object?>(TResult Function(@JsonKey(name: 'done')  bool done, @JsonKey(name: 'at')  String at)  $default,) {final _that = this;
switch (_that) {
case _ChecklistStepModel():
return $default(_that.done,_that.at);case _:
  throw StateError('Unexpected subclass');

}
}
/// A variant of `when` that fallback to returning `null`
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case _:
///     return null;
/// }
/// ```

@optionalTypeArgs TResult? whenOrNull<TResult extends Object?>(TResult? Function(@JsonKey(name: 'done')  bool done, @JsonKey(name: 'at')  String at)?  $default,) {final _that = this;
switch (_that) {
case _ChecklistStepModel() when $default != null:
return $default(_that.done,_that.at);case _:
  return null;

}
}

}

/// @nodoc
@JsonSerializable()

class _ChecklistStepModel extends ChecklistStepModel {
  const _ChecklistStepModel({@JsonKey(name: 'done') this.done = false, @JsonKey(name: 'at') this.at = ''}): super._();
  factory _ChecklistStepModel.fromJson(Map<String, dynamic> json) => _$ChecklistStepModelFromJson(json);

@override@JsonKey(name: 'done') final  bool done;
@override@JsonKey(name: 'at') final  String at;

/// Create a copy of ChecklistStepModel
/// with the given fields replaced by the non-null parameter values.
@override @JsonKey(includeFromJson: false, includeToJson: false)
@pragma('vm:prefer-inline')
_$ChecklistStepModelCopyWith<_ChecklistStepModel> get copyWith => __$ChecklistStepModelCopyWithImpl<_ChecklistStepModel>(this, _$identity);

@override
Map<String, dynamic> toJson() {
  return _$ChecklistStepModelToJson(this, );
}

@override
bool operator ==(Object other) {
    return identical(this, other) || (other.runtimeType == runtimeType&&other is _ChecklistStepModel&&(identical(other.done, done) || other.done == done)&&(identical(other.at, at) || other.at == at));
}

@JsonKey(includeFromJson: false, includeToJson: false)
@override
int get hashCode {
    return Object.hash(runtimeType,done,at);
}

@override
String toString() {
    return 'ChecklistStepModel(done: $done, at: $at)';
}


}

/// @nodoc
abstract mixin class _$ChecklistStepModelCopyWith<$Res> implements $ChecklistStepModelCopyWith<$Res> {
  factory _$ChecklistStepModelCopyWith(_ChecklistStepModel value, $Res Function(_ChecklistStepModel) _then) = __$ChecklistStepModelCopyWithImpl;
@override @useResult
$Res call({
@JsonKey(name: 'done') bool done,@JsonKey(name: 'at') String at
});




}
/// @nodoc
class __$ChecklistStepModelCopyWithImpl<$Res>
    implements _$ChecklistStepModelCopyWith<$Res> {
  __$ChecklistStepModelCopyWithImpl(this._self, this._then);

  final _ChecklistStepModel _self;
  final $Res Function(_ChecklistStepModel) _then;

/// Create a copy of ChecklistStepModel
/// with the given fields replaced by the non-null parameter values.
@override @pragma('vm:prefer-inline') $Res call({Object? done = null,Object? at = null,}) {
  return _then(_ChecklistStepModel(
done: null == done ? _self.done : done // ignore: cast_nullable_to_non_nullable
as bool,at: null == at ? _self.at : at // ignore: cast_nullable_to_non_nullable
as String,
  ));
}


}

/// @nodoc
mixin _$ChecklistProgressModel {

@JsonKey(name: 'found') bool get found;@JsonKey(name: 'total') int get total;@JsonKey(name: 'doneCount') int get doneCount;@JsonKey(name: 'at') String get at;@JsonKey(name: 'steps') Map<String, ChecklistStepModel> get steps;
/// Create a copy of ChecklistProgressModel
/// with the given fields replaced by the non-null parameter values.
@JsonKey(includeFromJson: false, includeToJson: false)
@pragma('vm:prefer-inline')
$ChecklistProgressModelCopyWith<ChecklistProgressModel> get copyWith => _$ChecklistProgressModelCopyWithImpl<ChecklistProgressModel>(this as ChecklistProgressModel, _$identity);



@override
bool operator ==(Object other) {
  final _this = this as ChecklistProgressModel;
  return identical(this, other) || (other.runtimeType == runtimeType&&other is ChecklistProgressModel&&(identical(other.found, _this.found) || other.found == _this.found)&&(identical(other.total, _this.total) || other.total == _this.total)&&(identical(other.doneCount, _this.doneCount) || other.doneCount == _this.doneCount)&&(identical(other.at, _this.at) || other.at == _this.at)&&const DeepCollectionEquality().equals(other.steps, _this.steps));
}


@override
int get hashCode {
  final _this = this as ChecklistProgressModel;
  return Object.hash(runtimeType,_this.found,_this.total,_this.doneCount,_this.at,const DeepCollectionEquality().hash(_this.steps));
}

@override
String toString() {
  final _this = this as ChecklistProgressModel;
  return 'ChecklistProgressModel(found: ${_this.found}, total: ${_this.total}, doneCount: ${_this.doneCount}, at: ${_this.at}, steps: ${_this.steps})';
}


}

/// @nodoc
abstract mixin class $ChecklistProgressModelCopyWith<$Res>  {
  factory $ChecklistProgressModelCopyWith(ChecklistProgressModel value, $Res Function(ChecklistProgressModel) _then) = _$ChecklistProgressModelCopyWithImpl;
@useResult
$Res call({
@JsonKey(name: 'found') bool found,@JsonKey(name: 'total') int total,@JsonKey(name: 'doneCount') int doneCount,@JsonKey(name: 'at') String at,@JsonKey(name: 'steps') Map<String, ChecklistStepModel> steps
});




}
/// @nodoc
class _$ChecklistProgressModelCopyWithImpl<$Res>
    implements $ChecklistProgressModelCopyWith<$Res> {
  _$ChecklistProgressModelCopyWithImpl(this._self, this._then);

  final ChecklistProgressModel _self;
  final $Res Function(ChecklistProgressModel) _then;

/// Create a copy of ChecklistProgressModel
/// with the given fields replaced by the non-null parameter values.
@pragma('vm:prefer-inline') @override $Res call({Object? found = null,Object? total = null,Object? doneCount = null,Object? at = null,Object? steps = null,}) {
  return _then(ChecklistProgressModel(
found: null == found ? _self.found : found // ignore: cast_nullable_to_non_nullable
as bool,total: null == total ? _self.total : total // ignore: cast_nullable_to_non_nullable
as int,doneCount: null == doneCount ? _self.doneCount : doneCount // ignore: cast_nullable_to_non_nullable
as int,at: null == at ? _self.at : at // ignore: cast_nullable_to_non_nullable
as String,steps: null == steps ? _self.steps : steps // ignore: cast_nullable_to_non_nullable
as Map<String, ChecklistStepModel>,
  ));
}

}


/// Adds pattern-matching-related methods to [ChecklistProgressModel].
extension ChecklistProgressModelPatterns on ChecklistProgressModel {
/// A variant of `map` that fallback to returning `orElse`.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case _:
///     return orElse();
/// }
/// ```

@optionalTypeArgs TResult maybeMap<TResult extends Object?>(TResult Function( _ChecklistProgressModel value)?  $default,{required TResult orElse(),}){
final _that = this;
switch (_that) {
case _ChecklistProgressModel() when $default != null:
return $default(_that);case _:
  return orElse();

}
}
/// A `switch`-like method, using callbacks.
///
/// Callbacks receives the raw object, upcasted.
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case final Subclass2 value:
///     return ...;
/// }
/// ```

@optionalTypeArgs TResult map<TResult extends Object?>(TResult Function( _ChecklistProgressModel value)  $default,){
final _that = this;
switch (_that) {
case _ChecklistProgressModel():
return $default(_that);case _:
  throw StateError('Unexpected subclass');

}
}
/// A variant of `map` that fallback to returning `null`.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case final Subclass value:
///     return ...;
///   case _:
///     return null;
/// }
/// ```

@optionalTypeArgs TResult? mapOrNull<TResult extends Object?>(TResult? Function( _ChecklistProgressModel value)?  $default,){
final _that = this;
switch (_that) {
case _ChecklistProgressModel() when $default != null:
return $default(_that);case _:
  return null;

}
}
/// A variant of `when` that fallback to an `orElse` callback.
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case _:
///     return orElse();
/// }
/// ```

@optionalTypeArgs TResult maybeWhen<TResult extends Object?>(TResult Function(@JsonKey(name: 'found')  bool found, @JsonKey(name: 'total')  int total, @JsonKey(name: 'doneCount')  int doneCount, @JsonKey(name: 'at')  String at, @JsonKey(name: 'steps')  Map<String, ChecklistStepModel> steps)?  $default,{required TResult orElse(),}) {final _that = this;
switch (_that) {
case _ChecklistProgressModel() when $default != null:
return $default(_that.found,_that.total,_that.doneCount,_that.at,_that.steps);case _:
  return orElse();

}
}
/// A `switch`-like method, using callbacks.
///
/// As opposed to `map`, this offers destructuring.
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case Subclass2(:final field2):
///     return ...;
/// }
/// ```

@optionalTypeArgs TResult when<TResult extends Object?>(TResult Function(@JsonKey(name: 'found')  bool found, @JsonKey(name: 'total')  int total, @JsonKey(name: 'doneCount')  int doneCount, @JsonKey(name: 'at')  String at, @JsonKey(name: 'steps')  Map<String, ChecklistStepModel> steps)  $default,) {final _that = this;
switch (_that) {
case _ChecklistProgressModel():
return $default(_that.found,_that.total,_that.doneCount,_that.at,_that.steps);case _:
  throw StateError('Unexpected subclass');

}
}
/// A variant of `when` that fallback to returning `null`
///
/// It is equivalent to doing:
/// ```dart
/// switch (sealedClass) {
///   case Subclass(:final field):
///     return ...;
///   case _:
///     return null;
/// }
/// ```

@optionalTypeArgs TResult? whenOrNull<TResult extends Object?>(TResult? Function(@JsonKey(name: 'found')  bool found, @JsonKey(name: 'total')  int total, @JsonKey(name: 'doneCount')  int doneCount, @JsonKey(name: 'at')  String at, @JsonKey(name: 'steps')  Map<String, ChecklistStepModel> steps)?  $default,) {final _that = this;
switch (_that) {
case _ChecklistProgressModel() when $default != null:
return $default(_that.found,_that.total,_that.doneCount,_that.at,_that.steps);case _:
  return null;

}
}

}

/// @nodoc


class _ChecklistProgressModel extends ChecklistProgressModel {
  const _ChecklistProgressModel({@JsonKey(name: 'found') this.found = false, @JsonKey(name: 'total') this.total = 0, @JsonKey(name: 'doneCount') this.doneCount = 0, @JsonKey(name: 'at') this.at = '', @JsonKey(name: 'steps')  Map<String, ChecklistStepModel> steps = const <String, ChecklistStepModel>{}}): _steps = steps,super._();
  

@override@JsonKey(name: 'found') final  bool found;
@override@JsonKey(name: 'total') final  int total;
@override@JsonKey(name: 'doneCount') final  int doneCount;
@override@JsonKey(name: 'at') final  String at;
 final  Map<String, ChecklistStepModel> _steps;
@override@JsonKey(name: 'steps') Map<String, ChecklistStepModel> get steps {
  if (_steps is EqualUnmodifiableMapView) return _steps;
  // ignore: implicit_dynamic_type
  return EqualUnmodifiableMapView(_steps);
}


/// Create a copy of ChecklistProgressModel
/// with the given fields replaced by the non-null parameter values.
@override @JsonKey(includeFromJson: false, includeToJson: false)
@pragma('vm:prefer-inline')
_$ChecklistProgressModelCopyWith<_ChecklistProgressModel> get copyWith => __$ChecklistProgressModelCopyWithImpl<_ChecklistProgressModel>(this, _$identity);



@override
bool operator ==(Object other) {
    return identical(this, other) || (other.runtimeType == runtimeType&&other is _ChecklistProgressModel&&(identical(other.found, found) || other.found == found)&&(identical(other.total, total) || other.total == total)&&(identical(other.doneCount, doneCount) || other.doneCount == doneCount)&&(identical(other.at, at) || other.at == at)&&const DeepCollectionEquality().equals(other.steps, _steps));
}


@override
int get hashCode {
    return Object.hash(runtimeType,found,total,doneCount,at,const DeepCollectionEquality().hash(_steps));
}

@override
String toString() {
    return 'ChecklistProgressModel(found: $found, total: $total, doneCount: $doneCount, at: $at, steps: $steps)';
}


}

/// @nodoc
abstract mixin class _$ChecklistProgressModelCopyWith<$Res> implements $ChecklistProgressModelCopyWith<$Res> {
  factory _$ChecklistProgressModelCopyWith(_ChecklistProgressModel value, $Res Function(_ChecklistProgressModel) _then) = __$ChecklistProgressModelCopyWithImpl;
@override @useResult
$Res call({
@JsonKey(name: 'found') bool found,@JsonKey(name: 'total') int total,@JsonKey(name: 'doneCount') int doneCount,@JsonKey(name: 'at') String at,@JsonKey(name: 'steps') Map<String, ChecklistStepModel> steps
});




}
/// @nodoc
class __$ChecklistProgressModelCopyWithImpl<$Res>
    implements _$ChecklistProgressModelCopyWith<$Res> {
  __$ChecklistProgressModelCopyWithImpl(this._self, this._then);

  final _ChecklistProgressModel _self;
  final $Res Function(_ChecklistProgressModel) _then;

/// Create a copy of ChecklistProgressModel
/// with the given fields replaced by the non-null parameter values.
@override @pragma('vm:prefer-inline') $Res call({Object? found = null,Object? total = null,Object? doneCount = null,Object? at = null,Object? steps = null,}) {
  return _then(_ChecklistProgressModel(
found: null == found ? _self.found : found // ignore: cast_nullable_to_non_nullable
as bool,total: null == total ? _self.total : total // ignore: cast_nullable_to_non_nullable
as int,doneCount: null == doneCount ? _self.doneCount : doneCount // ignore: cast_nullable_to_non_nullable
as int,at: null == at ? _self.at : at // ignore: cast_nullable_to_non_nullable
as String,steps: null == steps ? _self._steps : steps // ignore: cast_nullable_to_non_nullable
as Map<String, ChecklistStepModel>,
  ));
}


}

// dart format on
