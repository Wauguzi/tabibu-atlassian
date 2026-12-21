import 'package:material_ui/material_ui.dart';

/// Pull-to-refresh matched to TabibuSpinner: a thin arc with round ends
/// on the card surface, instead of Material's heavier default ring. The
/// round caps come from a theme scoped to this subtree only, so nothing
/// else in the app changes. On iOS the adaptive control still draws the
/// Cupertino indicator.
class TabibuRefresh extends StatelessWidget {
  const TabibuRefresh({
    required this.onRefresh,
    required this.child,
    super.key,
  });

  final RefreshCallback onRefresh;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ProgressIndicatorTheme(
      data: ProgressIndicatorTheme.of(context).copyWith(strokeCap: .round),
      child: RefreshIndicator.adaptive(
        color: scheme.primary,
        strokeWidth: 2,
        backgroundColor: scheme.surfaceContainerLowest,
        elevation: 1,
        onRefresh: onRefresh,
        child: child,
      ),
    );
  }
}
