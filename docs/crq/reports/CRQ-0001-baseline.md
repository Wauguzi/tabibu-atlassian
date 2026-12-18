# Change Request (CRQ) — Tabibu

| Field | Value |
|---|---|
| CRQ number | CRQ-0001 |
| Title | Baseline, 1.0.01 |
| Requested by | Theo — CTO |
| Date raised | 2026-11-28 |
| Date implemented | 2026-12-18 |
| Priority | P2 High — see [`mobile_workflow.md` §7](../../workflow/reports/mobile_workflow.md#7-escalation--severity) |
| Change type | Normal |
| Commit(s) / PR | The root commit on `main` |

## 1. Description of change

The baseline is Tabibu at **1.0.01+1001**: the app for patients, doctors and pathologists (from
booking to a signed result and an approved outbreak alert), its Cloud Functions, security rules,
prompt templates and docs. It runs on its own Firebase project under the application id
`com.tabibukenya.tabibu.atlassian` on Android and iOS, signed with its own upload key. The
Atlassian work starts at CRQ-0002.

This record keeps the reasons behind decisions that the code alone does not explain, so they are
not undone by accident.

### 1.1 The server AI on Gemini

- **One transport.** Every Cloud Functions model call (the pre-read tile labels, the order risk
  check and notes translation, the symptom summary, the report translation and explanation, and
  the alert draft) goes through `functions/src/ai-gemini.ts`, which calls Gemini on the Agent
  Platform through `@google/genai`. The functions authenticate as their runtime service account
  (Vertex AI User), so no model key exists anywhere. The model and location come from the server
  Remote Config parameters `ai_text_model` (`gemini-3.8-flash`) and `ai_location` (`global`).
- **Thinking at `LOW`.** `gemini-3.8-flash` refuses `MINIMAL` with `INVALID_ARGUMENT`, so
  `GEMINI_THINKING_LEVEL` is `LOW`, the cheapest level the model accepts. It was not chosen for
  accuracy; any tuning happens on the tuning set, never the held-out set. A test fails if any
  server call asks for `MINIMAL` again.
- **Response schemas carry no empty enum value.** The model refuses one, so "no notes" is set in
  code after the risk check, not offered as `''` in its schema.
- **Pre-read tile calls are bounded.** Each call is aborted at 25 s and tried up to three times
  with a short backoff, inside the worker's 240 s budget, and carries `maxOutputTokens` 1024, which
  bounds thinking and answer together (256 could be spent on thinking alone). A tile that fails
  every try is Unclear: never guessed, never cached. A run fails only when more than a fifth of
  its tiles end Unclear; `OffSchema` and `Stale` fail it at once. Each call logs one line when it
  settles, never an image, a label or an id.
- **Findings use clinical words.** The pre-read's findings say "Tumour in 3 of 3 areas examined",
  not tiles, and a negative finding covers only the areas read. A test keeps "tile" out of
  anything that can reach a report.
- **The explanation prompt names the words its safety check refuses**, built from the check's
  own lists, and leaves tile counts out. English phrases match at a word start; Kiswahili ones
  anywhere in a word.
- **The server accepts no audio.** `recordSymptomTranscript` stores a transcript the app sends,
  after checking the caller, the switch, a daily cap and the text's shape; `speechAudio/` is
  denied to every client.
- **"Pre-read ready" is dated after the run,** so the app's two-minute banner window shows it.

### 1.2 Hybrid inference in the app

- Two short tasks run through Firebase AI Logic's native hybrid SDKs, bridged over
  `MethodChannel("tabibu/hybrid_ai")`. Dart names a task (`symptom_tidy` or `notes_summary`) and
  the prompts live in the native plugins, so the app cannot run an arbitrary prompt.
- **Symptom tidy** (patient): the device's model first, Gemini in the cloud when there is none.
  It replaces the patient's text only on "Use this". Before it leaves Dart, `HybridRequest.toMap()`
  runs `sanitizePaste` and replaces email addresses and Kenyan phone numbers with placeholders.
- **Notes summary** (doctor): `ONLY_ON_DEVICE`, with no cloud model built. It is never stored.
- On iOS, `FirebaseAILogic` is pinned exactly at 12.19.3 for `HybridModel`. Both on-device tasks
  only rewrite text the person typed, so Apple's model runs with
  `permissiveContentTransformations`; the defaults turn away ordinary clinical wording.
- Android's minimum is API 26, the on-device floor. An answer cut off at the 200-token cap is
  refused, so "Use this" never applies part of one. A missing plugin (the web) reads as
  `unsupported` and hides both actions.
- Both actions hide when switched off (`hybrid_symptom_tidy_enabled`,
  `hybrid_notes_summary_enabled`), in Kiswahili, and when no model can run.

### 1.3 Firebase AI Logic templates and speech

- `AiLogicService` (`firebase_ai`, Agent Platform backend) makes three calls, each fixed by a
  template id or approved text, never a prompt the app writes. The templates live in `prompts/`;
  the console holds each one locked under the same id, and Remote Config names the ids.
- **Symptom transcription:** the recording goes in memory to `symptom-transcribe-v1-0-0`; the
  patient edits the transcript before booking. An unclear recording fails closed. The voice
  cannot be de-identified (T-24), so it is consented, held for one call and never uploaded.
- **The slide-region read:** the visible crop (at most 1024 px, only after a frame has painted)
  and an optional question go to `slide-region-read-v1-0-0`. The question is fenced in the
  template as a question, never instructions. The answer sits under the slide in the AI frame,
  for the case's accepted pathologist only: never saved, never copied, cleared when the case
  changes (S-8).
- **Listen to this summary:** the explanation the doctor approved, read aloud with
  `gemini-3.8-flash-tts`. A clip that opens with a WAV header is saved as `.wav`, because iOS picks
  the decoder from the file name. Played clips are kept in the encrypted `explanationAudio` box
  (typeId 12), keyed by a hash of text, language, voice and model, never the text, within a
  20 MB budget, until sign-out. Narration stops when its route is covered or its text changes.
- Limited-use App Check tokens are wired but off (`ai_limited_use_tokens`).
- In-app calls rely on authenticated users and a per-user quota on AI Logic (T-21).
  The App Check plugin registers first in `AppDelegate`; otherwise App Check falls back to
  DeviceCheck before `bootstrap` installs its provider.

### 1.4 The outbreak alert engine

- The model writes placeholders and never sees case data. The review screen, the edit sheet and
  the sent screen fill `{disease}`, the county, the count and the week from the alert's own
  fields, so the approver types nothing. Approving unchanged still sends the machine text, which
  delivery fills on the server; an edited segment is sent as typed.
- Patient guidance cites only a standing WHO or Ministry of Health source, each line checked
  against it. A test refuses a press release, statement, advisory or other publisher. Case
  definitions cite the WHO AFRO IDSR Technical Guidelines, 3rd edition; the statutory reporting
  reminder (MOH 502 and 505) is Kenyan and cites the national handbook.
- A synthetic alert carries a "Demo" pill on every screen and keeps "Demo:" in its push, since a
  lock screen shows no pill. Demo accounts list demo notices, everyone else real ones, and the
  functions set `ALERTS_SYNTHETIC` (from `functions/.env.example`) so a demo alert never reaches
  real county topics.
- An approver can ask for a new draft (up to three per alert); the screen follows the alert until
  the draft is in, and stops following once another alert is current.
- Explanation drafts read in a session survive a reopen in memory only: unapproved model text is
  never written to the phone.

### 1.5 The app

- **Each explanation language stands alone.** The safety check can refuse English or Kiswahili
  separately; a refused language says so, with Try again, and the new draft still waits for the
  doctor's approval.
- **Reporting is two steps:** the AI score, then the diagnosis. Once scored, the AI's diagnosis
  and comments fill an empty report only, to be edited before signing; the pathologist's own text
  is never replaced. The diagnosis is required to sign.
- **The pathologist waits for the pre-read** ("Awaiting pre-read") until it lands, or until the
  server's 30-minute stale window, so a lost run cannot strand a case.
- **The app lock is one method at a time:** off, a 4-digit PIN, or fingerprint/face with the
  phone's passcode as its fallback. Every change of method needs the current one first.
  `MainActivity` extends `FlutterFragmentActivity`, which `local_auth` needs.
- **Walk-in patients:** a doctor adds one with an id the app mints; `addPatient` accepts it only
  when the same doctor sends the same person, so a crafted id cannot overwrite a record.
- **One open consult per case,** recorded by the server (`openMdtUid`, server-only in the rules).
- **The report PDF** draws the pathologist's signature only when its SHA-256 matches the signed
  report's `signatureSha256`.
- **Notices sit on the root overlay** with no barrier, so the screen keeps working and a pop can
  never close a notice in place of a screen.
- **The router's sign-in guard reruns only when sign-in or the role claims change,** not on every
  session change, so a profile save cannot bring back the screen it closed.
- **Profile photos** are the project's own Storage download URLs; the seed copies each demo photo
  into `profilePictures/{uid}/` because the rules accept nothing else.
- **The update screen** reads a Remote Config value typed with quotes without them, and names the
  device's store when no store link is set. `force_update` stays on, and the pubspec version and
  Remote Config's minimum move together.

### 1.6 What is new in this baseline

- The application id `com.tabibukenya.tabibu.atlassian` on Android and iOS, with the Kotlin
  package and the hybrid plugin's log subsystem renamed to match.
- A new Firebase project and a new upload key. RASP's package name, bundle id and signing
  hashes follow them, or RASP reports the release build as tampered.
- The version starts at 1.0.01+1001.
- The case seed starts its history on 28 November by default. It picks the result discussion's
  slot after the request's time has moved to a working hour, so a history that crosses a weekend
  no longer books a slot already past. It has the malaria field in hand before its first write,
  so an unreachable archive stops the run with nothing half-written.
- The malaria cells' data set states no licence, so they are still never committed. The seed
  reads a git-ignored local copy of the composed field, `functions/data/demo_slides/malaria_field.png`,
  when one exists, checks its size against the manifest's grid, and otherwise fetches the cells.
  The archive's host serves a certificate that does not name it, so the local copy was built once
  from the 63 cells, each checked against the size and CRC the manifest records.
- A booking the server refuses as `tooManyPending` now says why: a request to the same doctor for
  the same visit type is still waiting, or five are. It used to fall through to the generic
  "Too many attempts" message, which told the patient to wait when waiting would not help.

## 2. Business justification

Tabibu for Atlassian brings Tabibu's care workflow into the tools a lab, a county and a front
desk already use. A clean baseline with its own project, id and key keeps its data and builds
separate from any other installation, and keeps Google Sign-In configurable for the new id.

## 3. Scope

**In scope:** everything in §1.

**Explicitly out of scope:**

- The Atlassian bridge, the Forge app and the Rovo agents: CRQ-0002 onwards.
- An accuracy figure: no figure is quoted until the evaluation report re-runs on the new project.

## 4. Impact assessment

| Area | Impact | Notes |
|---|---|---|
| Data model (Firestore, Hive) | None | A new project starts empty; the Hive registry is unchanged |
| Roles & case scoping | None | Roles stay custom claims set by an admin function |
| Clinical safety | None | Every gate in the threat model (S-1 to S-8) holds as written |
| AI service (prompts, models, thresholds) | None | The templates are re-created and locked in the new project under the same ids |
| Security (rules, App Check, RASP, secrets) | Affected | New application id, project and upload key; RASP's pinned values follow them |
| Data protection (PHI, de-identification, model endpoints) | None | Same endpoints and de-identification |
| Design system / UI consistency | None | |
| Localisation (en, sw) | None | |
| Existing data | None | Only seeded demo accounts and synthetic cases |

## 5. Risk & rollback plan

**Risk level:** Medium. A new project and signing key must be configured outside the code before
the app runs.

**Rollback plan:** every AI job has a kill switch in the server Remote Config template, and every
in-app AI action has a client switch; turning one off stops it without a release.

## 6. Implementation plan

1. Collapse the earlier records into this baseline and point the repository at its own project,
   repository and application id.
2. Create the Firebase project; register the apps; enable Google sign-in, App Check, the prompt
   templates, Remote Config, rules, functions and secrets; seed the demo accounts.
3. Run the gates on the exact tree committed, then the three roles end to end on a device.

## 7. Testing & verification evidence

| Check | Result |
|---|---|
| `make fmt` | Pass |
| `make analyze` / `make bloc-lint` | Pass — no issues |
| `make test` | Pass — 3,984 tests |
| `make spell` | Pass — 1,136 files, 0 issues |
| `make functions-test` | Pass — lint, build and 707 emulator tests |
| Rules tests | Pass — 250 |
| Model evaluation | EVAL-0001, 18 December: sensitivity 75.0% (65.7–82.5%), specificity 78.0% (68.9–85.0%) on 200 held-out tiles |
| Manual run (device / simulator / web) | Pass — [UAT-ITR-0001](../../testing/reports/UAT-ITR-0001-three-roles-end-to-end-2026-12-18.md), the three roles end to end on 1.0.01+1001 |
| Certification | Certified on the iOS Simulator (iPhone 18 Pro), 18 December |

## 8. Approval

| Role | Required when | Name | Date | Decision |
|---|---|---|---|---|
| Author | Always | Theo | 2026-11-28 | — |
| Engineering reviewer | Always, on the pull request | N/A — the root commit on `main`; Greptile reviews every pull request from CRQ-0002 | 2026-11-28 | Reviewed by me against `.greptile/rules.md` |
| Clinical Reviewer | §4 flags clinical-safety impact or changes clinical wording | N/A | — | — |
| Security Analyst | §4 flags security impact | Covered by CTO | 2026-11-28 | Approved: RASP pins the new id and key |
| Compliance Officer | §4 flags data protection impact | N/A | — | — |
| Lead Designer | §4 flags design-system impact | N/A | — | — |

## 9. Post-implementation review

Open until each is done:

- The Android app ships as an APK signed with the upload key, with no Play listing, so RASP's
  `prodSigningCertHashes` holds the upload key alone. A Play release would add the Play App
  Signing certificate first.
- For the same reason AI Logic does not enforce App Check: the APK cannot get a Play Integrity
  token, and enforcement would refuse its voice booking, Ask AI, cloud tidy and Listen. Both apps
  are registered, so debug builds attest with the Keychain token. Enforcing it needs a build
  installed through Play.

## 10. Related records

- Architecture/design references: [architecture](../../architecture/reports/mobile_architecture.md), [AI service](../../architecture/reports/ai_preread_service.md), [alert engine](../../architecture/reports/outbreak_alert_engine.md), [threat model](../../security/reports/firebase_and_ai_service_threat_model.md)
- Evaluation report(s): [EVAL-0001](../../testing/reports/EVAL-0001-cancer-preread-gemini-baseline.md)
- Testing report(s): [UAT-ITR-0001](../../testing/reports/UAT-ITR-0001-three-roles-end-to-end-2026-12-18.md)
- Related Incident Report(s): none
- Related Problem record(s): none
