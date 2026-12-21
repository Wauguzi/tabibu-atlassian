import 'package:material_ui/material_ui.dart';
import 'package:tabibu/core/widgets/tabibu_spinner.dart';

/// A centred loading spinner with its announcement.
class LoadingView extends StatelessWidget {
  const LoadingView({required this.semanticLabel, super.key});

  final String semanticLabel;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Semantics(
        label: semanticLabel,
        excludeSemantics: true,
        child: const TabibuSpinner(),
      ),
    );
  }
}
