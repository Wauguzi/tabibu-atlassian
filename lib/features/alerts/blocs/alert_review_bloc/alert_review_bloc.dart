import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:bloc_concurrency/bloc_concurrency.dart';
import 'package:collection/collection.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/core/helpers/get_it_helper.dart';
import 'package:tabibu/core/services/analytics_service.dart';
import 'package:tabibu/core/services/internet_service.dart';
import 'package:tabibu/features/alerts/blocs/alert_review_bloc/alert_review_event.dart';
import 'package:tabibu/features/alerts/blocs/alert_review_bloc/alert_review_state.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';
import 'package:tabibu/features/alerts/data/models/alert_model.dart';
import 'package:tabibu/features/alerts/data/models/alert_text_model.dart';

/// The approver's queue and their decisions on AI-drafted area alerts. The
/// queue is live only, and a decision is never queued offline: an
/// alert reaches people only through an approval the server accepted.
class AlertReviewBloc extends Bloc<AlertReviewEvent, AlertReviewState> {
  AlertReviewBloc({
    AlertFirebase? alerts,
    InternetService? internet,
    AnalyticsService? analytics,
    Future<void> Function(Duration)? delay,
  }) : _alerts = alerts ?? getIt<AlertFirebase>(),
       _internet = internet ?? getIt<InternetService>(),
       _analytics = analytics ?? getIt<AnalyticsService>(),
       _delay = delay ?? Future<void>.delayed,
       super(const AlertReviewInitial()) {
    // Reads are idempotent; a second open while loading is pointless.
    on<AlertQueueRequested>(_onQueue, transformer: droppable());
    // The last alert opened is the one under review.
    on<AlertReviewOpened>(_onOpened, transformer: restartable());
    // One decision at a time; a double tap must not decide twice.
    on<AlertApproveRequested>(_onApprove, transformer: droppable());
    on<AlertRejectRequested>(_onReject, transformer: droppable());
    // A second tap must not ask for two drafts.
    on<AlertRedraftRequested>(_onRedraft, transformer: droppable());
    on<AlertReviewReset>((_, emit) => emit(const AlertReviewInitial()));
  }

  final AlertFirebase _alerts;
  final Future<void> Function(Duration) _delay;

  /// A redraft is written in seconds (the template) or within a minute (the
  /// model); the screen waits this long before leaving it to the next open.
  static const redraftPollEvery = Duration(seconds: 3);
  static const redraftPollFor = Duration(seconds: 90);
  final InternetService _internet;
  final AnalyticsService _analytics;

  static const _textEquality = MapEquality<String, AlertTextModel>();

  AppError _toAppError(Object e) => e is AppError ? e : .unknown;

  Future<void> _onQueue(
    AlertQueueRequested event,
    Emitter<AlertReviewState> emit,
  ) async {
    emit(
      AlertReviewLoadInProgress(
        queue: state.queue,
        recent: state.recent,
        current: state.current,
      ),
    );
    try {
      final queue = await _alerts.fetchAwaitingDecision();
      // The recent read only fills the home tile; its failure leaves the
      // queue loaded, with nothing recent to show.
      List<AlertModel> recent;
      try {
        recent = await _alerts.fetchRecentlyDecided();
      } on Object catch (_) {
        recent = const [];
      }
      emit(
        AlertReviewLoadSuccess(
          queue: queue,
          recent: recent,
          current: state.current,
        ),
      );
    } on Object catch (e) {
      emit(
        AlertReviewLoadFailure(
          error: _toAppError(e),
          queue: state.queue,
          recent: state.recent,
          current: state.current,
        ),
      );
    }
  }

  Future<void> _onOpened(
    AlertReviewOpened event,
    Emitter<AlertReviewState> emit,
  ) async {
    // Never show another alert's draft while this one loads.
    final shown = state.current?.uid == event.alertUid ? state.current : null;
    emit(
      AlertReviewLoadInProgress(
        queue: state.queue,
        recent: state.recent,
        current: shown,
      ),
    );
    try {
      final alert = await _alerts.fetchAlert(event.alertUid);
      if (alert == null) {
        emit(
          AlertReviewLoadFailure(
            error: .dataNotFound,
            queue: state.queue,
            recent: state.recent,
          ),
        );
        return;
      }
      emit(
        AlertReviewLoadSuccess(
          queue: state.queue,
          recent: state.recent,
          current: alert,
        ),
      );
      // Redrafted elsewhere (another approver, the script) or left by an
      // earlier poll: follow it here too until its draft is in.
      if (alert.statusValue == .drafting) {
        await _followDraft(alert, emit, readFirst: false);
      }
    } on Object catch (e) {
      emit(
        AlertReviewLoadFailure(
          error: _toAppError(e),
          queue: state.queue,
          recent: state.recent,
          current: shown,
        ),
      );
    }
  }

  Future<void> _onApprove(
    AlertApproveRequested event,
    Emitter<AlertReviewState> emit,
  ) async {
    final seen = _reviewed(event.alertUid);
    if (seen == null) {
      emit(_decisionFailure(.dataNotFound));
      return;
    }
    // An "edit" identical to the draft is an approval as is, so the
    // accepted-unchanged metric stays honest.
    final edited = event.editedText;
    final unchanged =
        edited == null || _textEquality.equals(edited, seen.machineText);
    await _decide(
      emit,
      seen: seen,
      decision: unchanged ? .approve : .approveEdited,
      audience: event.audience,
      editedText: unchanged ? null : edited,
    );
  }

  Future<void> _onRedraft(
    AlertRedraftRequested event,
    Emitter<AlertReviewState> emit,
  ) async {
    final seen = _reviewed(event.alertUid);
    if (seen == null) {
      emit(_decisionFailure(.dataNotFound));
      return;
    }
    if (!await _internet.check()) {
      emit(_decisionFailure(.noInternet));
      return;
    }
    emit(
      AlertDecisionInProgress(
        queue: state.queue,
        recent: state.recent,
        current: seen,
      ),
    );
    try {
      await _alerts.requestAlertDraft(alertUid: seen.uid);
      unawaited(_analytics.logAlertRedraftRequested());
    } on Object catch (e) {
      emit(_decisionFailure(_toAppError(e)));
      return;
    }
    await _followDraft(seen, emit, readFirst: true);
  }

  /// Reads the alert every [redraftPollEvery] until it leaves `Drafting`,
  /// for at most [redraftPollFor]. The bloc is shared: once another alert is
  /// open, this one's poll must not put it back on screen.
  Future<void> _followDraft(
    AlertModel seen,
    Emitter<AlertReviewState> emit, {
    required bool readFirst,
  }) async {
    try {
      final ticks =
          redraftPollFor.inMilliseconds ~/ redraftPollEvery.inMilliseconds;
      for (var tick = readFirst ? 0 : 1; tick <= ticks; tick++) {
        if (tick > 0) await _delay(redraftPollEvery);
        if (emit.isDone || state.current?.uid != seen.uid) return;
        final next = await _alerts.fetchAlert(seen.uid);
        if (state.current?.uid != seen.uid) return;
        if (next == null) {
          emit(
            AlertReviewLoadFailure(
              error: .dataNotFound,
              queue: state.queue,
              recent: state.recent,
              current: seen,
            ),
          );
          return;
        }
        emit(
          AlertReviewLoadSuccess(
            queue: state.queue,
            recent: state.recent,
            current: next,
          ),
        );
        if (next.statusValue != .drafting) return;
      }
    } on Object catch (e) {
      emit(
        AlertReviewLoadFailure(
          error: _toAppError(e),
          queue: state.queue,
          recent: state.recent,
          current: seen,
        ),
      );
    }
  }

  Future<void> _onReject(
    AlertRejectRequested event,
    Emitter<AlertReviewState> emit,
  ) async {
    final seen = _reviewed(event.alertUid);
    final reason = event.reason.trim();
    if (seen == null || reason.isEmpty) {
      emit(_decisionFailure(seen == null ? .dataNotFound : .invalidDecision));
      return;
    }
    await _decide(emit, seen: seen, decision: .reject, reason: reason);
  }

  /// The alert under review, only if it is the one the decision names.
  AlertModel? _reviewed(String alertUid) {
    final current = state.current;
    return current != null && current.uid == alertUid ? current : null;
  }

  Future<void> _decide(
    Emitter<AlertReviewState> emit, {
    required AlertModel seen,
    required ApprovalDecision decision,
    AlertAudience audience = .cliniciansThenPatients,
    Map<String, AlertTextModel>? editedText,
    String? reason,
  }) async {
    if (!await _internet.check()) {
      emit(_decisionFailure(.noInternet));
      return;
    }
    emit(
      AlertDecisionInProgress(
        queue: state.queue,
        recent: state.recent,
        current: seen,
      ),
    );
    try {
      await _alerts.approveAlert(
        alertUid: seen.uid,
        decision: decision.value,
        // The revisions the approver saw: a draft or evidence that changed
        // since is refused by the server, never approved blind.
        draftRevision: seen.draftRevision,
        evidenceRevision: seen.evidenceRevision,
        audience: audience.value,
        editedText: editedText?.map(
          (key, text) => MapEntry(key, text.toJson()),
        ),
        reason: reason,
      );
    } on Object catch (e) {
      emit(_decisionFailure(_toAppError(e)));
      return;
    }
    unawaited(_analytics.logAlertReviewed(decision: decision));
    // Approval already landed: a re-fetch fault must not look like failure.
    final queue = [
      for (final alert in state.queue)
        if (alert.uid != seen.uid) alert,
    ];
    try {
      final decided = await _alerts.fetchAlert(seen.uid) ?? seen;
      emit(
        AlertDecisionSuccess(
          decision: decision,
          queue: queue,
          recent: _withDecided(decided),
          current: decided,
        ),
      );
    } on Object catch (_) {
      final decided = seen.copyWith(
        status: switch (decision) {
          .approve || .approveEdited => AlertStatus.approved.value,
          .reject => AlertStatus.rejected.value,
        },
        decision: decision.value,
      );
      emit(
        AlertDecisionSuccess(
          decision: decision,
          queue: queue,
          recent: _withDecided(decided),
          current: decided,
        ),
      );
    }
  }

  /// An approval heads the home tile at once, before the next queue read.
  List<AlertModel> _withDecided(AlertModel decided) => [
    if (decided.isApprovedOrDelivered) decided,
    for (final alert in state.recent)
      if (alert.uid != decided.uid) alert,
  ];

  AlertDecisionFailure _decisionFailure(AppError error) => AlertDecisionFailure(
    error: error,
    queue: state.queue,
    recent: state.recent,
    current: state.current,
  );
}
