# Working on Tabibu

Rules for coding agents working in this repository. They apply to every task, whatever the brief
says.

## What Tabibu is

A Flutter app for patients, doctors and pathologists, backed by Firebase. AI prepares pathology
pre-reads and outbreak alert drafts; a qualified person always decides. A Forge app in `forge/`
brings the work around the care (the lab's queue, the county's outbreak response and the patient
services desk) into Jira, Jira Service Management and Confluence, with Rovo agents. Read before
changing anything in an area:

| Area | Read |
|---|---|
| Conventions a diff does not show | `.greptile/rules.md` (the review rules every change is held to) |
| Architecture, layering, startup, security | `docs/architecture/reports/mobile_architecture.md` |
| Design system and copy | `docs/design/reports/mobile_design_system.md` |
| Workflow, definition of done | `docs/workflow/reports/mobile_workflow.md` |
| Why something is the way it is | `docs/crq/reports/` (one record per change) |

## Hard rules

- **Never commit, amend, push or rewrite history.** Leave changes in the working tree; they are
  reviewed and committed by someone else.
- **The app talks only to Firebase.** No model SDK, model endpoint, raw HTTP client or API key
  under `lib/` or in `pubspec.yaml`, and no Atlassian SDK or token either. The bridge to Atlassian
  lives in `functions/` and `forge/`.
- **No patient-identifiable or clinical content enters Atlassian.** One serializer in
  `functions/` builds every event from an allowlist, and its test fails on any field outside it.
  Names, contact details, dates of birth, national ids, addresses, clinical notes, symptoms,
  findings, report text, images and slides never leave Firebase. No Teamwork Graph connector:
  its terms forbid regulated health data. Treat any change to what leaves Firebase as high risk
  and stop to ask.
- **No credential anywhere in the repository**: not in code, `--dart-define`, assets, Remote
  Config, fixtures or docs. Never print environment variables, and never read the Keychain.
- **AI output reaches a person only through a human approval**, or, under the threat model's
  S-8, directly to a qualified reader the docs name, always labelled as AI. Treat any change near
  drafts, reports, results or alerts as high risk and stop to ask rather than guess.
- **Rovo actions write drafts only**: an unpublished Confluence page, or an internal comment
  marked as an AI suggestion, labelled as Rovo-drafted. Publishing, replying to a patient or
  closing an incident is a person's click. Tabibu stays the source of truth for clinical state;
  Jira mirrors a case's stage and never changes it.
- **Name no other product, company project or repository** in code, comments, docs or commit-ready
  text, even when a brief points you at one for reference. Atlassian's products, Forge, Rovo and
  Codegeist are the exception: they are the platform this app targets.
- **Do not add dependencies** unless the brief asks for one.
- **Do not edit** `.github/`, `.greptile/`, `firestore.rules`, `storage.rules`, `functions/`,
  signing or Firebase configuration, or anything under `docs/crq/` unless the brief says so.

## How code is written here

- Follow the patterns already in the codebase before inventing one: bloc for state, `getIt` and
  `injectable` for dependencies, `go_router` for navigation, `freezed` for models.
- A bloc never imports Flutter and never reaches Hive or Firestore directly.
- Every user-visible string goes in `lib/l10n/arb/app_en.arb` and its Swahili counterpart
  (`app_sw.arb`, which replaces the template's `app_es.arb`).
- Comments are lean: say why, never what. Records in `docs/crq/` carry the detail.
- Tests mirror `lib/` under `test/`, with `bloc_test` and `mocktail`.
- Use Dart's dot shorthands wherever the type is known from context: `mainAxisAlignment: .center`,
  `fit: .contain`, `variant: .aiDraft`, `return .patient;` in a switch on an enum. Spell the type
  out only where it is not inferable. No lint enforces this yet; review does.

## Before handing work back

Run these and fix every finding, including spelling (add genuine terms to `.github/cspell.json`):

```bash
make gen        # when models, routes or injectables changed
make fmt
make analyze
make bloc-lint
make test
make spell
make forge-check  # once forge/ exists: lint, tests and forge lint
```

Then report: the files changed, what each change does, anything left undone, and anything you
were unsure of.
