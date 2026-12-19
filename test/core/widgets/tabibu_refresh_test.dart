import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tabibu/core/widgets/tabibu_refresh.dart';

void main() {
  group('TabibuRefresh', () {
    var calls = 0;

    Future<void> pumpRefresh(
      WidgetTester tester,
      TargetPlatform platform,
    ) async {
      calls = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(
            platform: platform,
            colorScheme: ColorScheme.fromSeed(
              seedColor: const Color(0xFF102030),
            ),
          ),
          home: Scaffold(
            body: TabibuRefresh(
              onRefresh: () async {
                calls += 1;
              },
              child: ListView(children: const [SizedBox(height: 1200)]),
            ),
          ),
        ),
      );
      await tester.pump();
    }

    testWidgets(
      'on Android the ring is thin, round-capped and on the card surface',
      (tester) async {
        await pumpRefresh(tester, .android);

        final scheme = Theme.of(
          tester.element(find.byType(TabibuRefresh)),
        ).colorScheme;
        final indicator = tester.widget<RefreshIndicator>(
          find.byType(RefreshIndicator),
        );
        expect(indicator.strokeWidth, 2);
        expect(indicator.elevation, 1);
        expect(indicator.color, scheme.primary);
        expect(indicator.backgroundColor, scheme.surfaceContainerLowest);

        final themed = tester.widget<ProgressIndicatorTheme>(
          find.descendant(
            of: find.byType(TabibuRefresh),
            matching: find.byType(ProgressIndicatorTheme),
          ),
        );
        expect(themed.data.strokeCap, StrokeCap.round);
      },
    );

    testWidgets('a drag down far enough calls onRefresh once on Android', (
      tester,
    ) async {
      await pumpRefresh(tester, .android);

      await tester.drag(find.byType(ListView), const Offset(0, 400));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(calls, 1);
    });

    testWidgets('onRefresh also fires on a pull on iOS', (tester) async {
      await pumpRefresh(tester, .iOS);

      await tester.drag(find.byType(ListView), const Offset(0, 400));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));

      expect(calls, 1);
    });
  });
}
