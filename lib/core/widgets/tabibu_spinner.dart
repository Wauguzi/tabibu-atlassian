import 'package:cupertino_ui/cupertino_ui.dart' show CupertinoActivityIndicator;
import 'package:material_ui/material_ui.dart';

/// The app's one spinner: thin, with round caps, sized for the design
/// system's type instead of Material's default ring. No semantics of its
/// own; callers keep their labels.
class TabibuSpinner extends StatelessWidget {
  const TabibuSpinner({this.size = 20, this.color, super.key});

  final double size;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final effective = color ?? Theme.of(context).colorScheme.primary;
    return switch (Theme.of(context).platform) {
      .iOS ||
      .macOS => CupertinoActivityIndicator(radius: size / 2, color: effective),
      _ => SizedBox.square(
        dimension: size,
        child: CircularProgressIndicator(
          strokeWidth: 2,
          strokeCap: .round,
          color: effective,
        ),
      ),
    };
  }
}
