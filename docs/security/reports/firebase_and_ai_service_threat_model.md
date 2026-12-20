# Firebase + AI Service — Threat Model & Security Baseline

| Field | Value |
|---|---|
| Scope | The Flutter app, Firebase (Auth, Firestore, Storage, Functions, FCM, App Check), the AI service inside Cloud Functions (Gemini on the Agent Platform), and the Forge app with its bridge functions |
| Owner | Theo — CTO (covering Security Analyst and Compliance Officer) |
| Status | Living — new findings append to §3, new threats to §4, and a dated row to §7 |
| Audit date | 2026-11-28 |
| Last updated | 2026-12-19 |
| Performed by | Theo |
| Methodology | "Never trust the client": every role, signature, approval, release and threshold is enforced server-side; plus a clinical-safety pass, which asks whether an AI output can reach a person before a qualified human approves it |

## 1. Purpose & scope

Written before Firebase is wired, so the rules, functions and AI service
are built against a threat list rather than audited against one afterwards.
It covers the demo build, which handles **public datasets and invented
patients only**, and states the controls a pilot with real patients would
need on top (§6).

## 2. Verified clean

- **No secrets in the repository.** No keystores, `key.properties` or
  `.env` files are tracked (checked with `git ls-files` and `git grep`).
  `google-services.json`, `GoogleService-Info.plist` and
  `lib/firebase_options.dart` are tracked on purpose. They hold public
  client identifiers (API key, project id, app ids), not secrets: what protects the project is the rules and App Check
  (T-1 to T-3, T-7), not keeping these files private. Both keys carry the
  API restrictions Firebase applies to the keys it creates (24 Firebase
  APIs, confirmed in the Google Cloud console). They are deliberately not
  restricted by app: package, certificate and bundle-id checks rely on
  values the app sends with each request, which anyone can copy, and every
  missed flavor or signing certificate breaks Firebase in that build. App
  Check is the control that verifies the app. GitHub secret scanning raised
  one alert per key; both are closed as "won't fix" with this reasoning.
- **Signing material is ignored.** `.gitignore` covers `**/android/key.properties`
  and `*.jks`.
- **No model key in the client.** The jobs run in Cloud Functions; the two
  in-app tasks go through Firebase AI Logic's native hybrid SDKs, which take
  a task id and never a prompt (T-21).
- **No patient data exists anywhere in the project.** Demo records are
  synthetic, and the images are from PatchCamelyon, CAMELYON16 and the NIH
  malaria set.

## 3. Findings

### Medium — `android/app/src/main/AndroidManifest.xml` — `allowBackup` not set

The manifest leaves `android:allowBackup` at its default, `true`. Once the
encrypted Hive cache holds case data, the app's data directory, including
the encrypted boxes, goes into cloud and device-to-device backups. The key
stays in the Keystore, so the boxes are not readable from a backup alone,
but the health cache should not leave the device at all.
**Fix:** set `android:allowBackup="false"` and add
`android:dataExtractionRules` and `android:fullBackupContent` that exclude
everything, in the same change that introduces the Hive cache.

### Medium — `.github/workflows/license_check.yaml` — reusable workflows pinned to a tag

The finding applies to `license_check.yaml` and to every new workflow.

`VeryGoodOpenSource/very_good_workflows/...@v1` resolves to whatever `v1`
points at when CI runs. A moved or compromised tag changes what runs with
this repository's permissions.
**Fix:** pin each `uses:` to a commit SHA, with the release in a trailing
comment.
**Status:** resolved for `license_check.yaml`, which is pinned to
the v2.0.3 commit. `prod_apk.yaml` is pinned the same way. It stays open as a rule for every new workflow.

### Low — `pubspec.yaml` — `test_api: any` in runtime `dependencies`

Unconstrained and in the wrong section. A test-only package in the runtime
graph widens what ships, and `any` accepts any future version.
**Fix:** move it to `dev_dependencies` with a constraint, or remove it if
nothing imports it.

## 4. Threat register

Each threat has a control and the test that proves the control. Status is
`Planned` until the test exists and passes.

### 4.1 Clinical-safety rules

These are the rules whose breach is a P1 even when no attacker is involved
(see [`mobile_workflow.md` §7](../../workflow/reports/mobile_workflow.md#7-escalation--severity)).

| ID | Rule | Control | Proof | Status |
|---|---|---|---|---|
| S-1 | No unsigned AI draft is readable by anyone but the case's pathologist | Rules: `preread`, `reportDrafts`, `reportProvenance` (the signer and admins), `worklist` (cleared when the pathologist leaves the case), and the `preread/` Storage files and labels readable only when `request.auth.uid == case.pathologistUid`, with the pathologist role | Rules test per role | In place, live |
| S-2 | Only a signed report reaches the doctor | Reports created only by `signReport`, a transaction that signs only the draft revision the pathologist reviewed (its `lastUpdatedAt`), with a content-addressed signature; rules deny client writes | Rules test; function test | In place, live |
| S-3 | A patient never sees a cancer result before the doctor marks it discussed | `releasedToPatient` set only by the `markDiscussed` callable; patient read gated on it, through `readerUids` and a release filter on every patient query; approved texts in `reportTextsApproved`, read by id under the same gate; patient-visible log rows carry no free text; push copy is generic. A public outbreak alert is addressed to an area, not a person: its push may name the disease and the county, from the bundled names, and never a count, a date, a facility or a person | Rules test; push-copy test | In place, live |
| S-4 | No alert is delivered without approval | `alerts` has no client write, approvers included; only `approveAlert` sets `Approved`; `deliverAlert` runs only from `Approved` and is the only writer of `Delivered` and `publicAlerts`; topic sends need server credentials | Rules test; function test | In place, live |
| S-5 | No patient-identifying field leaves a case into an event or a model prompt | `notifiableEvents` built from an allow-list of fields (disease, county, date, epi-week, age band, category, the alert request, its status and the synthetic flag); the link to the case only in the server-only `notifiableEventLinks`; the alert-drafting input has no case data; the signal names no pathologist; the same de-identifier runs before every other prompt, except the in-app inputs S-8 names: the patient's own words (the symptom tidy and the recorded voice), a pathologist's region crop and question, and an approved explanation read aloud | Unit test on the allow-list, with a case carrying a name, phone, facility and order number; fixture with identifying fields | In place, live |
| S-6 | No number in a report comes from model prose | Draft numbers checked against the measurement record before `Ready` | Service test with a draft that invents a number | Planned |
| S-7 | The risk check never confirms or rules out a disease | Advisory text is a fixed template; the model only selects whether it applies | Service test | Planned |
| S-8 | AI output reaches a person without an approval only where the docs name that reader as the qualified person who acts on it: the symptom summary and risk advice to the doctor, the notes translation to the doctor and pathologist, the on-device notes summary to the doctor who wrote the notes, the speaker's own transcript, **any voice-note transcript to the clinicians in that conversation, who also hear the audio**, and the slide-region read to the case's pathologist, who has the slide. A narrated explanation is the text the doctor already approved, read aloud by a text-to-speech model; nothing new is written. A played narration is kept encrypted on the phone (`explanationAudio`, keyed by the SHA-256 of text, language, voice and model, never the text) until sign-out, so a replay needs no new model call. A patient reads a clinician's transcript only after the sender shares it. Always labelled as AI, with de-identified input except where named below. The server accepts no audio: a patient's spoken symptoms go from the app to the `symptom-transcribe-v1-0-0` template through Firebase AI Logic, held in memory for that one call and never uploaded, and come back as text the patient checks before booking (T-24); voice notes are stored as the sender's message and are not sent to a model. **The patient's own words are the one model input the server's de-identifier does not see**: the in-app symptom tidy runs on the phone where it can and falls back to Gemini in the cloud otherwise. The app strips phone numbers and email addresses first, the result is labelled as AI, and nothing replaces the patient's text until they tap "Use this". A doctor's notes summary never leaves the device. A region read sends the crop the pathologist framed (at most 1024 px) and their optional question, never a case id or patient field, and is never saved | Each direct-use record is readable only by the readers named; the machine transcript of a voice note sits apart from the message, and a patient is denied it on a clinician's note; sharing it is the sender's one-tap approval (`acceptedUnchanged`); `AiDraftFrame` labels every direct-use surface. Alerts never use S-8: they always pass an approval (S-4) | Rules tests per reader, including a patient denied a clinician's machine transcript; a rules test that `speechAudio/` is denied to every client; `hybrid_ai_service_test.dart` strips contact details from every tidy request and keeps notes on the device; the iOS routing tests build no cloud model for a notes summary | Planned |

### 4.2 Security threats

| ID | Threat | Control | Proof | Status |
|---|---|---|---|---|
| T-1 | A user reads a case they are not on | Rules: participant check on every case-bearing collection; no list query without the participant filter | Rules tests, including cross-patient reads | Planned |
| T-2 | A user escalates their role or grants themselves alert approval | Role and `alertApprover` are custom claims set only by an admin function; no role field is client-writable. Approving needs `admin` **and** `alertApprover` (held by a verified doctor), and the approver registry read inside the transaction; `setAlertApprover` is callable only by an existing approver, never on themselves, and revokes the target's refresh tokens on a revoke | Rules test that writes a role field; claim-set function test; self-grant and revoked-approver function tests | Planned |
| T-3 | A forged notification in someone's inbox (phishing with Tabibu's chrome) | `notifications` `create: if false`; Functions only | Rules test | Planned |
| T-4 | A model API key leaks from the app binary | No model key exists: the app has none, and the functions call Gemini as their service account | `index.test.ts` asserts that no function binds a model secret; release-build string scan in CI | Partial: no key exists; release-build scan planned |
| T-5 | Someone calls the model with the project's credentials | No model endpoint is exposed: only the functions call Gemini, as their runtime service account, the one identity granted Vertex AI User; the app has no model access | IAM policy checked in the Console | Built: granted to the Compute Engine default account the functions run as; it also holds the default Editor role, to narrow after submission |
| T-6 | Demo data is sent to a contributor (training-enabled) endpoint | Endpoint ids are constants; a test fails if any names a contributor variant | Service test | Planned |
| T-7 | Write flood or credit drain from a scripted client | Signed-in users and a per-user quota on Firebase AI Logic (T-21); per-user rate limits in the trigger functions; result cache. Race-safe caps in `rateCounters`, read and written inside the transaction: shares 20 a day, 5 pending on a case, MDTs 10 a day, symptom transcriptions 20 a day, share-code reissues 3 an hour; orders 50 a day. The message quota (30 a minute, 600 a day) and the **voice-note quota** (20 an hour, 30 minutes a day, each note at most 2 minutes and 512 KB) block a sender for 15 minutes | AI Logic settings checked in the Console; function test | Built: the AI Logic quota (App Check not enforced, T-21); the rate limits and quotas |
| T-8 | A slide image is fetched by URL guessing | Storage paths are not public; rules mirror case participation; signed URLs are never stored. Slides go only under names a callable reserved; signatures are content-addressed and readable by the version's readers; conversation images and voice notes are fetched as bytes through the SDK, never by download URL; symptom audio is readable by nobody and deleted after transcription | Storage rules test | Planned |
| T-9 | A patient's precise location is collected | Patients choose a county and sub-county; `geolocator` is never called on a patient's behalf; the patient geohash is computed by the server from the sub-county's centre, so no field locates a home | Code-review rule; rules test rejecting a client-written `geohash` or any latitude/longitude field on `patients` | In place, live |
| T-14 | Someone claims to be a doctor or pathologist and signs reports | Practitioner sign-up sets no role claim; the claim follows verification of the KMPDC number and license by an admin; the name, KMPDC number and license are final once verified; every file URL must be in this project's bucket; the directory projects the stored profile, so a late event never republishes a rejected practitioner | Function tests: a pending practitioner has no claim, a late Verified event; rules tests RT-21, RT-38, RT-39 | In place, live |
| T-15 | Someone takes over a doctor-added patient's record by signing up with their phone and birth date, or by opening an account under their email | Sign-up never merges into an existing record; a doctor on the care team links an account in person, and only one whose address its owner confirmed | Function tests: a matching sign-up creates nothing and returns `clinic-record-exists`; an unconfirmed account is refused the link | In place, live |
| T-16 | A doctor adds themselves to a patient's care team to read their profile | `doctorUids` is server-written: only `addPatient` (the creating doctor), a patient's `Join` share (which replaces the planned `inviteToCase`), and a doctor accepting the patient's appointment add to it | Rules test: a doctor's own `arrayUnion` on `doctorUids` is denied | In place, live |
| T-17 | An MDT member learns a patient's identity | The MDT gets an allow-listed case summary and never reads the case; the signed excerpt is scrubbed of the patient's identifiers; a voice note's transcript that may name the patient is flagged to its sender, who can withdraw the note within 15 minutes. **Residual:** clinician free text and speech; the composer shows a fixed reminder | Function test with a summary and a transcript fixture that carry the patient's name, a phone and a date | In place, live |
| T-18 | A share code is misused | The code is **an acknowledgement step bound to one recipient, not a credential**: only that recipient may redeem it. Its HMAC sits in a server-only record; 5 attempts, then locked; it expires; one helper closes it on every path. It never strands a report: the doctor or the signer can always reissue it, and a critical report not opened in 24 hours re-notifies the doctor and the signer daily | Function tests: a wrong code five times locks it, redemption after expiry leaves no secret, a fourth expiry still reissues | In place, live |
| T-19 | An unapproved, forged or repeated public alert reaches a county (mass phishing with Tabibu's chrome, or alarm) | S-4 controls; `admin && alertApprover`, granted only by `setAlertApprover`; four eyes (the pathologist who raised it cannot approve it); a lease, keyed rows and topic claims make delivery at most once per recipient row and per topic, with a collapse id for the rare re-send; `alerts_delivery_enabled` halts delivery between pages | Rules test that every client write to `alerts` is denied; delivery function tests | In place, live |
| T-20 | A case is re-identified from an alert or a signal (a single immediate case in a small county) | The event allow-list; links server-only; the signal names no pathologist or facility; the patient notice carries no count, age band or date; the clinician brief carries the count only | The S-5 fixture; rules tests that events, links and counts are closed to everyone and that a patient cannot read the brief | In place, live |
| T-10 | A tampered or repackaged app talks to the backend | freeRASP: certificate, store and integrity checks in release binaries; root, hooks, tampering and debuggers terminate the app; App Check attestation | freeRASP configured with the release signing hash; 39 service tests | Partial: RASP active, pinned to the upload key, since the APK is installed outside Play; App Check registered, not enforced on AI Logic (T-21) |
| T-11 | A case read from a shared clinic phone after sign-out | Sign-out wipes case boxes (the 21 boxes of the data layer included) and the cached audio and image files, and rotates the Hive key; an app lock, one method at a time (a 4-digit PIN, five wrong ones sign out; or fingerprint/face, with the phone's passcode as its fallback), whose PIN hash leaves with the session | Unit test on sign-out wipe | Planned |
| T-12 | A prompt injected through free-text notes changes the draft's structure | Notes passed as data fields, never instructions; schema validation rejects off-schema output. The same holds for the translation, explanation, intake, notes-translation and alert-drafting prompts | `ai-gemini.test.ts` injection-as-data cases | In place, live |
| T-13 | A model API key leaks through the repository, the app bundle or Remote Config. Keys pushed to public GitHub are typically abused within minutes, and deleting the commit does not undo it | No model key exists: the functions authenticate as their service account. The share-code key lives in Firebase Secret Manager; the seed password and the App Check debug token in the macOS Keychain (`make seed-password`, `make app-check-token`). The reference key `ATLASSIAN_REF_KEY` is a Secret Manager secret too (`firebase functions:secrets:set ATLASSIAN_REF_KEY`); it keys every opaque reference and event id. Each paired site's own secret copy lives in server-only Firestore (`atlassianInstallations`, written by the pair script and denied to every client by the rules, RT-204), not in Secret Manager. `.env` files are ignored and hold non-secret settings only. No key in `--dart-define`, Flutter assets or Remote Config, which serves every app instance and is fetchable with the public client config. GitHub push protection for the account, plus `make secrets` (gitleaks over history and staged changes). On a leak: revoke first, then clean up | `git check-ignore` on `.env`; `make secrets` clean; release-build string scan (shared with T-4) | Partly in place: ignore rules, Keychain targets and scan target done; repository secret scanning and gitleaks install pending |
| T-21 | A scripted client calls Firebase AI Logic with the app's public config, to run its own prompts or spend the project's quota | Authenticated users only; a per-user quota; App Check registered but not enforced, because the APK installed outside Play cannot attest; the prompts live in the native plugins (a task id from Dart) or in locked server templates (an id from Remote Config); text-to-speech sends only approved text | Console check of authenticated-users mode and the quota; channel tests that only two task ids exist; the template ids come only from Remote Config defaults and `prompts/` | Built: authenticated-users mode on, 20 requests a minute per user. Accepted for the demo: a scripted client with a signed-in demo account can spend that account's quota, on synthetic data only |
| T-22 | An in-app model adds facts to a patient's symptoms or a doctor's notes | The prompts forbid adding facts, diagnosing or advising; the output sits in the AI frame with where it ran; a tidy replaces the text only on "Use this", and a notes summary is never written into the order | Bloc and widget tests for write-back and labelling | In place, live |
| T-23 | Prompts and answers from in-app calls are kept in AI monitoring logs | A Cloud Logging exclusion for the AI Logic model resource on the default sink; nothing the app or the plugins log carries input or output | Console check of the exclusion | Planned: AI monitoring is off, so nothing is logged yet; the exclusion goes in when monitoring is turned on |
| T-24 | A patient's recorded voice reaches a cloud model and identifies them | The voice switch (`voice_input_enabled`) is on, the server failing closed when its template cannot load, and the patient consents once before the first recording; the audio stays in memory for one template call and is never uploaded or cached; the call goes through AI Logic on the Agent Platform with authenticated users and the per-user quota (T-21); the machine transcript is stored when it is made, readable by no client (`transcriptions/` is server-only), for the edit-distance metric; the text the patient checked travels with the booking, and the server's de-identifier runs on it before any later prompt | `ai_logic_service_test.dart` (no transcript in an error; the real service keeps no reference to the audio after a call), `appointment_firebase_test.dart` (no upload); `symptom_voice_controls_test.dart` (the first recording waits for consent, and declining records nothing) | In place, live |
| T-25 | A forged or replayed signed event is applied to the Atlassian mirror, duplicating items or moving a stage wrongly | A per-site HMAC over the timestamp and body is verified before the body is parsed; the timestamp must be within five minutes either way and the body at most 64 KB; the event id is claimed once, a completed claim answers as a duplicate without applying, a busy claim answers 503 so the sender retries, and a failed apply frees the claim for the retry | `forge/src/events/handle.test.ts` ("refuses a wrong secret with 401 before parsing", the stale and future timestamp cases, "treats a repeat as a duplicate and applies nothing", "answers 503 while another delivery holds the claim", "frees the claim when applying fails, so the retry applies it") | In place, tested |
| T-26 | A forged write-back to `atlassianRemote` stores false checklist progress, counts or outcomes | The Forge invocation token is verified end to end (RS256 against Atlassian JWKS, issuer `forge/invocation-token`, this app, not isolated, expiry and not-before within thirty seconds); the cloud id in the token must match an active pair; bodies are capped at 16 KB and parsed to exact shapes, with nothing beyond them stored | `functions/src/atlassian-remote.test.ts` ("refuses, and stores nothing, for any token that is not a live Forge token for this app", "refuses a site that has been unpaired", "refuses a missing header, a GET and an oversized body", "refuses a body outside the contract, logging no content") | In place, deployed; the Forge checklist trigger (`forge/src/events/write-back.ts`) is its one caller |
| T-27 | Patient-identifiable or clinical content leaves Firebase inside an event or a mirror | One serializer in `functions/` builds every event field by field from an allowlist and checks the result against it again before return; references are keyed hashes, never record ids; guidance links must be https; the mirrors write only a summary, stage, labels, due date and the `tabibu` property, and a service request text must match a fixed template exactly | `functions/src/atlassian-events.test.ts` ("lets no identifier or clinical field into any event", "refuses a field outside the allowlist, at the top and in the payload"); `forge/src/events/handle.test.ts` ("refuses a guidance link that is not https") | In place, deployed |
| T-28 | A Rovo agent publishes a draft, replies to a patient, or changes clinical state | Agents read as the chatting person, so they see only what that person can see; the only writes are an unpublished Confluence page labelled `rovo-draft` and, for a patient request carrying `tabibu-service`, an internal comment whose `public: false` is fixed in code and whose first line marks it as an AI suggestion; each prompt shows the draft and asks before saving, and Rovo shows its own confirmation card for a create; the write-back endpoint stores counts and outcomes only, and stores nothing for a service reply | `forge/src/rovo/outbreak.test.ts` ("saves the situation report as an unpublished, labelled draft"); `forge/src/rovo/lab-qa.test.ts` ("saves an unpublished labelled draft, demo taken from Jira not the payload"); `forge/src/rovo/services-triage.test.ts` ("saves the reply as an internal comment with the fixed first line, whatever the payload says", "writes no comment when the work item is not a Tabibu patient request"); `functions/src/atlassian-remote.test.ts` ("answers a service reply 202 and stores nothing") | In place, tested |
| T-29 | Agent text injects markup or macros into a Confluence draft | The draft converter escapes every character and allows only paragraphs and line-prefix headings and bullets, so no markup survives from the agent's text; title and length are capped before any call; the demo banner and the title prefix are added in code after the content is escaped | `forge/src/rovo/outbreak.test.ts` ("escapes every character, so the agent cannot inject markup or macros", "needs a key, a title and text, and caps the length") | In place, tested |
| T-30 | An edited or malformed `tabibu` issue property misleads the reader of the issue panel | The panel validates the property (a known item type, a boolean synthetic flag, parsable times) and renders none when the shape fails; stage words come from a fixed table with an Other stage fallback, malformed history entries are skipped, and the reference is never rendered | `forge/src/frontend/panel-view.test.ts` ("gives none for null, a string, a missing field, a wrong type and a non-array history", "never carries the ref, a ref prefix or a 16-hex run in any string", "shows Other stage for an unknown code and skips entries with a bad at") | In place, tested |
| T-31 | A client reads checklist progress it should not, or more than the counts | `atlassianChecklistProgress` refuses anyone who is not an admin with an approver row, as approveAlert checks; it reads the write-back by the alert's keyed reference on active sites only, and returns the counts and the eleven known step keys with a boolean and a time, nothing else; the write-backs stay unreadable to every client | `functions/src/atlassian-progress.test.ts` ("refuses a caller who is not an alert approver", "drops unknown step keys, extra fields and malformed ticks", "reads only active sites, and the newest of them") | In place, deployed |
| T-32 | A Jira tick writes into the alert, loops back to Atlassian, or tells a client more than that a tick came | After storing a tick, `atlassianRemote` finds the owning alert among the fifty most recently decided, approved or delivered, by its keyed reference, and sets `alertChecklistSignals/{alertUid}` to the server's receive time only; it never writes `alerts`, so delivery and the mirror never fire; demo references match nothing; a failed signal is logged without the reference or the error and leaves the 200; clients read the signal only as approvers and write it never, and the app re-reads the counts through T-31 | `functions/src/atlassian-remote.test.ts` ("signals only the matching approved alert, with only the receive time", "still returns 200 with the tick stored when the signal write throws"); `test/firestore_rules/atlassian.test.js` (RT-206) | In place, to deploy |

## 5. Not applicable

- **Payments**: Tabibu records the payment method, insurer and policy number in a doctor-and-patient-only record (`cases/{c}/private/payment`). It collects no money.
- **Real patient data**: none in the demo build. This changes at a pilot
  (§6).
- **Custom URL schemes**: none beyond OAuth redirects; deep links are
  push payloads routed through the typed router.

## 6. Remediation roadmap

**For the demo, in order:**

1. Rules for every collection, with tests for S-1 to S-4 and T-1 to T-3,
   in the same change that creates the collections.
2. The claim-setting admin function and seeded accounts (T-2).
3. App Check in debug-provider mode for development; registered for the
   deployed demo, not enforced on AI Logic while the APK is installed
   outside Play (T-7, T-21).
4. The §3 findings: `allowBackup`, SHA pinning, `test_api`.
5. The functions tests for S-5 to S-7, T-6 and T-12, and the Vertex AI User
   grant for T-5.

**Before any pilot with real patients:** consent; a data protection impact
assessment under Kenya's Data Protection Act; the Digital Health Act 2023's
processing rules; in-country hosting where required (self-hosted open
weights are the route to keeping inference in Kenya); an external
penetration test; and validation against local samples before any draft is
trusted.

## 7. Change log

| Date | Change | Author |
|---|---|---|
| 2026-11-28 | Crafted for this repository. | Theo |
| 2026-12-19 | T-25 to T-32 added for the Atlassian bridge, the checklist write-back and its signal. | Theo |
