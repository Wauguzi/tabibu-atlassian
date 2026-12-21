import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tabibu/core/constants/app_spacing.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/core/utils/nairobi_time.dart';
import 'package:tabibu/core/widgets/widgets.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_bloc.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_state.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';
import 'package:tabibu/gen/assets.gen.dart';
import 'package:tabibu/l10n/l10n.dart';

/// The IDSR response checklist for this alert, ticked by the county team
/// in Jira. Display only: people tick the steps there, not here.
class ChecklistProgressSection extends StatelessWidget {
  const ChecklistProgressSection({required this.alertUid, super.key});

  final String alertUid;

  void _request(BuildContext context) => context
      .read<ChecklistProgressBloc>()
      .add(ChecklistProgressRequested(alertUid: alertUid, manual: true));

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return BlocBuilder<ChecklistProgressBloc, ChecklistProgressState>(
      builder: (context, state) {
        return Column(
          crossAxisAlignment: .start,
          children: [
            SectionHeader(
              title: l10n.checklistProgressTitle,
              actionLabel: l10n.checklistProgressRefresh,
              onAction: () => _request(context),
            ),
            const SizedBox(height: AppSpacing.xxs),
            Text(
              l10n.checklistProgressNote,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            switch (state) {
              ChecklistProgressInitial() ||
              ChecklistProgressLoadInProgress() => Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                child: LoadingView(semanticLabel: l10n.checklistProgressTitle),
              ),
              ChecklistProgressLoadFailure() => _Failure(
                onRetry: () => _request(context),
              ),
              ChecklistProgressLoadSuccess(progress: final loaded) => _Steps(
                progress: loaded,
              ),
            },
          ],
        );
      },
    );
  }
}

class _Failure extends StatelessWidget {
  const _Failure({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Row(
      children: [
        Expanded(
          child: Text(
            l10n.checklistProgressLoadFailed,
            style: Theme.of(context).textTheme.bodyMedium,
          ),
        ),
        TabibuButton.ghost(label: l10n.checklistProgressRetry, onTap: onRetry),
      ],
    );
  }
}

class _Steps extends StatelessWidget {
  const _Steps({required this.progress});

  final ChecklistProgressModel progress;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final textTheme = Theme.of(context).textTheme;
    final language = Localizations.localeOf(context).languageCode;
    return Column(
      crossAxisAlignment: .start,
      children: [
        Text(
          progress.found
              ? l10n.checklistProgressDoneCount(
                  progress.doneCount,
                  progress.total,
                )
              : l10n.checklistProgressNoneTicked,
          style: textTheme.bodyLarge,
        ),
        const SizedBox(height: AppSpacing.md),
        for (var i = 0; i < IdsrResponseStep.values.length; i++) ...[
          if (i > 0) const SizedBox(height: AppSpacing.sm),
          _StepRow(
            step: IdsrResponseStep.values[i],
            progress: progress,
            language: language,
          ),
        ],
      ],
    );
  }
}

class _StepRow extends StatelessWidget {
  const _StepRow({
    required this.step,
    required this.progress,
    required this.language,
  });

  final IdsrResponseStep step;
  final ChecklistProgressModel progress;
  final String language;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final textTheme = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final tick = progress.steps[step.value];
    final ticked = tick != null && tick.done;
    final at = ticked ? nairobiTimeOf(tick.at) : null;
    return MergeSemantics(
      child: Semantics(
        checked: ticked,
        child: Row(
          crossAxisAlignment: .start,
          children: [
            ExcludeSemantics(
              child: AssetIcon(
                ticked
                    ? Assets.icons.checkSelectedIcon
                    : Assets.icons.checkUnselectedIcon,
                size: 20,
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: .start,
                children: [
                  Text(step.title(l10n), style: textTheme.bodyLarge),
                  if (at != null) ...[
                    const SizedBox(height: AppSpacing.xxs),
                    Text(
                      DateFormat('d MMM, h:mm a', language).format(at),
                      style: textTheme.bodySmall?.copyWith(
                        color: scheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
