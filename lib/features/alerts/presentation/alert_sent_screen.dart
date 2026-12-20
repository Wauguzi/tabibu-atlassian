import 'dart:async';

import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tabibu/core/constants/app_radii.dart';
import 'package:tabibu/core/constants/app_shadows.dart';
import 'package:tabibu/core/constants/app_spacing.dart';
import 'package:tabibu/core/constants/app_styles.dart';
import 'package:tabibu/core/helpers/get_it_helper.dart';
import 'package:tabibu/core/helpers/reference_data_helper.dart';
import 'package:tabibu/core/routing/app_routes.dart';
import 'package:tabibu/core/utils/nairobi_time.dart';
import 'package:tabibu/core/widgets/widgets.dart';
import 'package:tabibu/features/alerts/blocs/alert_review_bloc/alert_review_bloc.dart';
import 'package:tabibu/features/alerts/blocs/alert_review_bloc/alert_review_event.dart';
import 'package:tabibu/features/alerts/blocs/alert_review_bloc/alert_review_state.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_bloc.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/data/alert_text_render.dart';
import 'package:tabibu/features/alerts/data/models/alert_model.dart';
import 'package:tabibu/features/alerts/data/models/alert_text_model.dart';
import 'package:tabibu/features/alerts/data/models/notifiable_disease_model.dart';
import 'package:tabibu/features/alerts/presentation/widgets/alert_demo_pill.dart';
import 'package:tabibu/features/alerts/presentation/widgets/alert_draft_card.dart';
import 'package:tabibu/features/alerts/presentation/widgets/checklist_progress_section.dart';
import 'package:tabibu/features/auth/blocs/auth_bloc/auth_bloc.dart';
import 'package:tabibu/features/auth/data/models/auth_session.dart';
import 'package:tabibu/gen/assets.gen.dart';
import 'package:tabibu/l10n/l10n.dart';

/// Which words the sent screen can honestly say, from the stored alert.
enum AlertSentCopy {
  inProgress,
  inProgressToClinicians,
  sentToAll,
  sentToClinicians,
  stopped,
}

/// Maps the stored delivery state to its words. Delivery reads its own
/// record, which the alert does not carry, so before delivery finishes the
/// words say where it goes, never that it is under way: true when held too.
AlertSentCopy alertSentCopyFor(AlertModel alert) {
  if (alert.statusValue != .delivered) {
    return alert.audienceValue == .cliniciansOnly
        ? .inProgressToClinicians
        : .inProgress;
  }
  if (alert.evidenceRetracted) return .stopped;
  if (alert.deliveredTo == 'CliniciansOnly') {
    // A then-patients alert can only finish doctors-only by stopping.
    return alert.audienceValue == .cliniciansThenPatients
        ? .stopped
        : .sentToClinicians;
  }
  return .sentToAll;
}

/// D-ALERT-SENT. What the approver approved: the approved text, the area
/// and when. It replaces the review, so system back goes to the
/// doctor home. The text is approved, not a draft, so it sits in no AI
/// frame; a demo alert says so.
class AlertSentScreen extends StatefulWidget {
  const AlertSentScreen({required this.alertUid, super.key});

  final String alertUid;

  @override
  State<AlertSentScreen> createState() => _AlertSentScreenState();
}

class _AlertSentScreenState extends State<AlertSentScreen> {
  late final bool _canApprove;
  late final ChecklistProgressBloc _checklistBloc;

  late final Future<List<NotifiableDiseaseModel>> _register = _loadRegister();

  Future<List<NotifiableDiseaseModel>> _loadRegister() async {
    try {
      return await getIt<ReferenceDataHelper>().notifiableDiseases();
    } on Object {
      // The register only names the disease; the text still shows without it.
      return const [];
    }
  }

  @override
  void initState() {
    super.initState();
    final session = context.read<AuthBloc>().state.session;
    _canApprove =
        session is PractitionerSession && session.roles.canApproveAlerts;
    final bloc = context.read<AlertReviewBloc>();
    if (_canApprove) {
      // Always re-read: a held copy may predate a stop or a hold.
      bloc.add(AlertReviewOpened(alertUid: widget.alertUid));
    }
    _checklistBloc = getIt<ChecklistProgressBloc>();
    if (_canApprove) {
      _checklistBloc.add(ChecklistProgressRequested(alertUid: widget.alertUid));
    }
  }

  @override
  void dispose() {
    unawaited(_checklistBloc.close());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_canApprove) return const SizedBox.shrink();
    return BlocProvider.value(
      value: _checklistBloc,
      child: _SentView(alertUid: widget.alertUid, register: _register),
    );
  }
}

class _SentView extends StatelessWidget {
  const _SentView({required this.alertUid, required this.register});

  final String alertUid;
  final Future<List<NotifiableDiseaseModel>> register;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final state = context.watch<AlertReviewBloc>().state;
    final alert = state.current?.uid == alertUid ? state.current : null;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) const DoctorHomeRoute().go(context);
      },
      child: Scaffold(
        body: SafeArea(
          child: alert == null
              ? switch (state) {
                  AlertReviewLoadFailure(:final error) => Padding(
                    padding: const EdgeInsets.all(AppSpacing.screenMargin),
                    child: Center(
                      child: EmptyState(
                        title: error.description(l10n),
                        actions: [
                          TabibuButton.secondary(
                            label: l10n.commonRetry,
                            onTap: () => context.read<AlertReviewBloc>().add(
                              AlertReviewOpened(alertUid: alertUid),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  _ => LoadingView(semanticLabel: l10n.alertReviewSentTitle),
                }
              : Column(
                  crossAxisAlignment: .stretch,
                  children: [
                    Expanded(
                      child: _Sent(alert: alert, register: register),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(
                        AppSpacing.screenMargin,
                        AppSpacing.sm,
                        AppSpacing.screenMargin,
                        AppSpacing.md,
                      ),
                      child: TabibuButton.primary(
                        label: l10n.alertReviewBackToToday,
                        onTap: () => const DoctorHomeRoute().go(context),
                      ),
                    ),
                  ],
                ),
        ),
      ),
    );
  }
}

class _Sent extends StatelessWidget {
  const _Sent({required this.alert, required this.register});

  final AlertModel alert;
  final Future<List<NotifiableDiseaseModel>> register;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final scheme = Theme.of(context).colorScheme;
    final textTheme = Theme.of(context).textTheme;
    final language = Localizations.localeOf(context).languageCode;
    final decidedAt = nairobiTimeOf(alert.decidedAt);
    final when = decidedAt == null
        ? ''
        : DateFormat('d MMM, h:mm a', language).format(decidedAt);
    final (headline, body) = switch (alertSentCopyFor(alert)) {
      .inProgress => (l10n.alertReviewApprovedSent, l10n.alertReviewSentBody),
      .inProgressToClinicians => (
        l10n.alertReviewApprovedSent,
        l10n.alertReviewSentBodyClinicians,
      ),
      .sentToAll => (
        l10n.alertReviewDeliveredAllHeadline,
        l10n.alertReviewDeliveredAllBody(alert.countyName),
      ),
      .sentToClinicians => (
        l10n.alertReviewDeliveredCliniciansHeadline,
        l10n.alertReviewDeliveredCliniciansBody,
      ),
      .stopped => (
        l10n.alertReviewStoppedHeadline,
        l10n.alertReviewStoppedBody,
      ),
    };
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.screenMargin,
        AppSpacing.xxlg,
        AppSpacing.screenMargin,
        AppSpacing.md,
      ),
      children: [
        Center(
          child: IconTile(icon: Assets.icons.shieldIcon, tone: .mint, size: .l),
        ),
        const SizedBox(height: AppSpacing.lg),
        Text(headline, style: textTheme.displaySmall, textAlign: .center),
        if (alert.decidedByName.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.xs),
          Text(
            l10n.alertReviewApprovedBy(alert.decidedByName),
            style: textTheme.bodyMedium?.copyWith(
              color: scheme.onSurfaceVariant,
            ),
            textAlign: .center,
          ),
        ],
        const SizedBox(height: AppSpacing.xs),
        Text(
          body,
          style: textTheme.bodyLarge?.copyWith(color: scheme.onSurfaceVariant),
          textAlign: .center,
        ),
        if (alert.synthetic) ...[
          const SizedBox(height: AppSpacing.lg),
          const AlertDemoPill(),
        ],
        const SizedBox(height: AppSpacing.lg),
        FutureBuilder<List<NotifiableDiseaseModel>>(
          future: register,
          builder: (context, snapshot) => _SentText(
            alert: alert,
            // As delivery rendered it: the facts filled from the approval.
            texts: renderAlertApproved(
              alert,
              snapshot.data ?? const <NotifiableDiseaseModel>[],
            ),
            language: language,
            when: when,
          ),
        ),
        const SizedBox(height: AppSpacing.xlg),
        ChecklistProgressSection(alertUid: alert.uid),
      ],
    );
  }
}

/// The approved text of each audience, in the approver's language, with the
/// area and the time it went out.
class _SentText extends StatelessWidget {
  const _SentText({
    required this.alert,
    required this.texts,
    required this.language,
    required this.when,
  });

  final AlertModel alert;
  final Map<String, AlertTextModel> texts;
  final String language;
  final String when;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final scheme = Theme.of(context).colorScheme;
    final textTheme = Theme.of(context).textTheme;
    final isDark = scheme.brightness == .dark;
    final shown = texts.containsKey('patient_$language') ? language : 'en';
    final keys = [
      for (final clinician in [true, false])
        if (texts.containsKey(
          alertDraftKey(clinician: clinician, language: shown),
        ))
          alertDraftKey(clinician: clinician, language: shown),
    ];
    return Container(
      padding: AppStyles.cardPadding,
      decoration: BoxDecoration(
        color: isDark
            ? scheme.surfaceContainerHigh
            : scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(AppRadii.card),
        boxShadow: AppShadows.card(),
      ),
      child: Column(
        crossAxisAlignment: .start,
        children: [
          Text(l10n.alertReviewSentTitle, style: textTheme.titleMedium),
          if (when.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.xxs),
            Text(
              l10n.healthNoticePublished(when, alert.countyName),
              style: textTheme.bodyMedium?.copyWith(
                color: scheme.onSurfaceVariant,
              ),
            ),
          ],
          for (final key in keys) ...[
            const SizedBox(height: AppSpacing.md),
            Text(
              alertDraftAudience(key, alert.countyName),
              style: textTheme.labelMedium?.copyWith(
                color: scheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: AppSpacing.xxs),
            Text(texts[key]!.headline, style: textTheme.titleSmall),
            const SizedBox(height: AppSpacing.xxs),
            Text(texts[key]!.body, style: textTheme.bodyLarge),
          ],
        ],
      ),
    );
  }
}
