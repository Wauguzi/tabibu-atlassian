import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mocktail/mocktail.dart';
import 'package:tabibu/core/constants/enums.dart';
import 'package:tabibu/core/services/analytics_service.dart';
import 'package:tabibu/core/widgets/widgets.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_bloc.dart';
import 'package:tabibu/features/alerts/blocs/checklist_progress_bloc/checklist_progress_event.dart';
import 'package:tabibu/features/alerts/data/datasources/alert_firebase.dart';
import 'package:tabibu/features/alerts/data/models/checklist_progress_model.dart';
import 'package:tabibu/features/alerts/presentation/widgets/checklist_progress_section.dart';
import 'package:tabibu/gen/assets.gen.dart';
import 'package:tabibu/l10n/l10n.dart';

import '../../../../helpers/helpers.dart';

class _MockAlerts extends Mock implements AlertFirebase {}

class _MockAnalytics extends Mock implements AnalyticsService {}

const _firstTicked = ChecklistProgressModel(
  found: true,
  total: 11,
  doneCount: 1,
  at: '2026-12-19T00:45:31.518Z',
  steps: {
    'verify-confirm': ChecklistStepModel(
      done: true,
      at: '2026-12-19T00:45:31.518Z',
    ),
  },
);

void main() {
  final l10n = lookupAppLocalizations(const Locale('en'));
  late _MockAlerts alerts;
  late _MockAnalytics analytics;
  late ChecklistProgressBloc bloc;

  setUp(() {
    alerts = _MockAlerts();
    analytics = _MockAnalytics();
    when(
      () => analytics.logChecklistProgressRefreshed(),
    ).thenAnswer((_) async {});
  });

  tearDown(() async {
    await bloc.close();
  });

  Future<void> pumpSection(WidgetTester tester) async {
    await tester.pumpApp(
      BlocProvider<ChecklistProgressBloc>.value(
        value: bloc,
        child: const SingleChildScrollView(
          child: ChecklistProgressSection(alertUid: 'a1'),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  int iconsOf(WidgetTester tester, Object asset) => tester
      .widgetList<AssetIcon>(find.byType(AssetIcon))
      .where((icon) => icon.asset == asset)
      .length;

  group('ChecklistProgressSection', () {
    testWidgets('shows 1 of 11 steps done with the first step ticked', (
      tester,
    ) async {
      when(
        () => alerts.fetchChecklistProgress('a1'),
      ).thenAnswer((_) async => _firstTicked);
      bloc = ChecklistProgressBloc(alerts, analytics: analytics)
        ..add(const ChecklistProgressRequested(alertUid: 'a1'));

      await pumpSection(tester);

      expect(find.text(l10n.checklistProgressTitle), findsOneWidget);
      expect(find.text('1 of 11 steps done'), findsOneWidget);
      expect(find.text(l10n.checklistStepVerifyConfirm), findsOneWidget);
      expect(find.text(l10n.checklistStepDocumentResponse), findsOneWidget);
      expect(iconsOf(tester, Assets.icons.checkSelectedIcon), 1);
      expect(iconsOf(tester, Assets.icons.checkUnselectedIcon), 10);
      // 00:45 UTC is 03:45 in Nairobi.
      expect(find.text('19 Dec, 3:45 AM'), findsOneWidget);
    });

    testWidgets('a done step reports checked and an open step unchecked', (
      tester,
    ) async {
      final semantics = tester.ensureSemantics();
      when(
        () => alerts.fetchChecklistProgress('a1'),
      ).thenAnswer((_) async => _firstTicked);
      bloc = ChecklistProgressBloc(alerts, analytics: analytics)
        ..add(const ChecklistProgressRequested(alertUid: 'a1'));

      await pumpSection(tester);

      expect(
        tester.getSemantics(find.text(l10n.checklistStepVerifyConfirm)),
        isSemantics(isChecked: true, hasCheckedState: true),
      );
      expect(
        tester.getSemantics(find.text(l10n.checklistStepNotifyNextLevel)),
        isSemantics(isChecked: false, hasCheckedState: true),
      );
      semantics.dispose();
    });

    testWidgets('found false says no steps are ticked yet', (tester) async {
      when(
        () => alerts.fetchChecklistProgress('a1'),
      ).thenAnswer((_) async => const ChecklistProgressModel());
      bloc = ChecklistProgressBloc(alerts, analytics: analytics)
        ..add(const ChecklistProgressRequested(alertUid: 'a1'));

      await pumpSection(tester);

      expect(find.text(l10n.checklistProgressNoneTicked), findsOneWidget);
      expect(find.text(l10n.checklistStepVerifyConfirm), findsOneWidget);
      expect(iconsOf(tester, Assets.icons.checkSelectedIcon), 0);
      expect(iconsOf(tester, Assets.icons.checkUnselectedIcon), 11);
    });

    testWidgets('failure shows one quiet line and Retry requests again', (
      tester,
    ) async {
      var calls = 0;
      when(() => alerts.fetchChecklistProgress('a1')).thenAnswer((_) async {
        calls += 1;
        if (calls == 1) throw AppError.unknown;
        return _firstTicked;
      });
      bloc = ChecklistProgressBloc(alerts, analytics: analytics)
        ..add(const ChecklistProgressRequested(alertUid: 'a1'));

      await pumpSection(tester);

      expect(find.text(l10n.checklistProgressLoadFailed), findsOneWidget);
      await tester.tap(find.text(l10n.checklistProgressRetry));
      await tester.pumpAndSettle();

      expect(find.text('1 of 11 steps done'), findsOneWidget);
      verify(() => alerts.fetchChecklistProgress('a1')).called(2);
    });
  });
}
