import 'package:cupertino_ui/cupertino_ui.dart' show CupertinoActivityIndicator;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tabibu/core/widgets/tabibu_spinner.dart';

void main() {
  group('TabibuSpinner', () {
    Future<void> pumpSpinner(
      WidgetTester tester, {
      required TargetPlatform platform,
      double size = 20,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(
            platform: platform,
            colorScheme: ColorScheme.fromSeed(
              seedColor: const Color(0xFF102030),
            ),
          ),
          home: Scaffold(body: TabibuSpinner(size: size)),
        ),
      );
      await tester.pump();
    }

    testWidgets('on Android it is a thin round-capped ring in a 20px box', (
      tester,
    ) async {
      await pumpSpinner(tester, platform: .android);

      expect(tester.getSize(find.byType(TabibuSpinner)), const Size(20, 20));
      final ring = tester.widget<CircularProgressIndicator>(
        find.byType(CircularProgressIndicator),
      );
      expect(ring.strokeWidth, 2);
      expect(ring.strokeCap, StrokeCap.round);
      final context = tester.element(find.byType(TabibuSpinner));
      expect(ring.color, Theme.of(context).colorScheme.primary);
    });

    testWidgets('with size 14 the box is 14px', (tester) async {
      await pumpSpinner(tester, platform: .android, size: 14);

      expect(tester.getSize(find.byType(TabibuSpinner)), const Size(14, 14));
    });

    testWidgets('on iOS it is the Cupertino indicator at radius 10', (
      tester,
    ) async {
      await pumpSpinner(tester, platform: .iOS);

      final indicator = tester.widget<CupertinoActivityIndicator>(
        find.byType(CupertinoActivityIndicator),
      );
      expect(indicator.radius, 10);
    });
  });
}
