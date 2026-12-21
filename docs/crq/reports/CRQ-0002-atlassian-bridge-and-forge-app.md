# Change Request (CRQ) — Tabibu

| Field | Value |
|---|---|
| CRQ number | CRQ-0002 |
| Title | The Atlassian bridge, the Forge app and the Outbreak coordinator |
| Requested by | Theo — CTO |
| Date raised | 2026-11-29 |
| Date implemented | 2026-12-21 |
| Priority | P2 High — see [`mobile_workflow.md` §7](../../workflow/reports/mobile_workflow.md#7-escalation--severity) |
| Change type | Normal |
| Commit(s) / PR | PR #15 from `feat/atlassian-bridge`, merged to `main` in `96383f6` |

## 1. Description of change

Tabibu brings the work around the care into Atlassian: the lab's queue into Jira, the county's
outbreak response into Jira with its IDSR checklist, and the patient services desk into Jira
Service Management, with Rovo agents that read that work and write drafts a person reviews. The
clinical record stays in Firebase; Atlassian mirrors stages and never changes them.

### 1.1 The bridge in Cloud Functions

- **One serializer decides what leaves Firebase.** `functions/src/atlassian-events.ts` builds each
  event field by field from an allowlist, then checks the result against the allowlist again, so a
  new field on a case or an alert cannot ride along. A case is an opaque reference (`case_` and 16
  hex characters, a keyed hash), never an accession or a name. Its test sets every identifier on
  the source record and asserts none appears in any event's JSON.
- **Events are signed.** Each body carries `v1=` HMAC-SHA256 over the timestamp and body, with a
  300-second window; web trigger URLs are public, so the signature is what proves the sender.
- **Forge calls back through one function.** `atlassianRemote` verifies the Forge Invocation
  Token (RS256 against Atlassian's JWKS, issuer `forge/invocation-token`, audience the app id) and
  maps the site's cloud id to its pairing before it accepts a write-back.
- **Pairing is an operator step.** `make atlassian-pair` reads the secret with echo off and pipes
  it in, so it never sits in shell history or a process list.
  It accepts only a web trigger URL on an Atlassian host; the first live pairing showed Forge
  now issues them on `*.webtrigger.atlassian.app`, which the check had missed.
- **The rules give clients nothing.** `atlassianInstallations` and `atlassianWriteBacks` are
  server-only, and a rules test proves every client read and write is denied.

### 1.2 The Forge app

- **Set up runs as the app.** The admin page asks Jira, as the app, whether the viewer holds the
  global Administer permission (`POST /rest/api/3/permissions/check`), and Set up creates or
  reuses the three spaces as the app. Running both as the user made every click ask for consent
  again, a loop a judge would not get past.
- **The lab space uses the project management template.** The task tracking template has no In
  Progress status, so a lab item could never leave To Do; Set up now creates TLAB from
  `jira-core-simplified-project-management`.
- **The app releases what a workflow assigns to it.** That template assigns an item to whoever
  moves it, which here is the app. After a move, an item assigned to an app account is unassigned;
  one a person has picked up keeps its assignee.
- **The demo county** pushes one chain of synthetic events per stream (the Forge queue is
  unordered), behind a five-minute lock so a second click cannot interleave a run.
- **The issue panel** shows a mirrored item's type, a timeline of stage labels and the last
  update, never its reference. It looks stage labels up by own key only, since an issue property
  can be edited by anyone with edit rights.
  It ends with "Open this case in the Tabibu app." as text, not a link: the web build is not part
  of this entry, so a link would land on a page that does not work. Each stage is one line,
  "label: date", because two UI Kit texts side by side render as separate paragraphs.

### 1.3 The Outbreak coordinator (Rovo)

- **It acts as the person chatting.** Its three actions call Jira and Confluence `asUser`, so it
  sees only what that person can see. It is not offered in a work item's Agents list (that is for
  remote agents); it runs from Rovo chat.
- **Its one write is an unpublished draft.** `draft-situation-report` reads the incident first
  (it must carry `tabibu-outbreak`), then creates a Confluence page with `status: draft`, a
  `[Rovo draft]` title prefix, an info banner ("Drafted by Rovo … Not reviewed: a person checks
  every statement and publishes this page") and the `rovo-draft` label. Publishing is a person's
  click.
- **Two people-gates.** The prompt shows the draft and asks before saving; Rovo then shows its own
  confirmation card for the CREATE action.
- **The code, not the model, marks demo data.** If the incident carries `tabibu-demo`, the banner
  starts "Demo data, not a real event." and the page gets the `tabibu-demo` label. A live test
  showed the model can drop the alert's demo wording, so it is not trusted to keep it.
- **The model shapes text, never markup.** Its plain text becomes headings, paragraphs and lists,
  with every character escaped, so it cannot inject a macro, a link or script.
- **The prompt forbids invented numbers.** A live draft added a "Total cases" line the incident
  never stated and reworded checklist steps; the prompt now requires counts with their own labels,
  checklist wording, and "None yet" when no step is done.

### 1.4 The Lab QA analyst (Rovo)

- **Three actions, `asUser`, on the lab space only.** `list-turnaround-risk` lists open lab items
  due within 0 to 14 days by test, status and due date, never the case reference;
  `summarise-agreement` counts a month's compared cases, the agreement rate and the
  disagreements by pre-read confidence band; `draft-qa-review` saves the monthly review.
- **One save path for every draft.** The coordinator's page save moved into `saveDraftPage`, so
  both agents share the draft status, title prefix, banner, escaping and labels.
- **Demo comes from Jira.** The review is marked demo when any lab item that month carries
  `tabibu-demo`, counted in code; the agent's payload cannot turn it off.
- **Counts walk every page.** Jira's search no longer returns a total, so a count that trusted
  one page would stop silently at 100; each count follows the page token to the end.
- **Agreement is not a performance measure.** The prompt says so, and never ranks or names a
  person.
- **The review looks a week ahead.** Left to the default two days, the first live review said
  nothing was at risk while eleven items were due within five; the review now asks for seven days
  and names the window it used.

### 1.5 Patient services triage (Rovo)

- **Two actions, `asUser`, on Tabibu requests only.** `get-request-context` lists open requests,
  or reads one by category, status, created time and its template text, plus the linked lab
  item's status and due date; it never asks Jira for comments and never returns the request
  reference. `suggest-reply` saves a suggested reply.
- **The reply is an internal comment, fixed in code.** `public: false` is a literal, never from
  the agent, and the first line, "AI suggestion, drafted by Rovo. Not sent to the patient: a staff
  member checks it and writes the reply.", is added in code. A person writes every public reply.
- **The label is checked first.** Both actions read the work item and stop, with no further call
  and no write, unless it carries `tabibu-service`.
- **No result, diagnosis, advice or promised date.** The prompt sends anything clinical to the
  patient's clinician in Tabibu and promises no timing beyond the lab item's due date.

### 1.6 The checklist write-back

- **A status change on a checklist step writes back.** A Forge trigger on `avi:jira:updated:issue`
  reads, as the app, the sub-task's `tabibu-step` property and its parent's `tabibu` property, and
  sends `checklist.progress` through the declared Remote, which gains the `compute` operation.
- **Seven keys and nothing else.** The body is the alert reference, the step key, done or not, the
  done count, the total and the time. No summary, key or person goes with it, and the server
  stores the same seven keys or refuses.
- **It stops quietly.** No status change means no read. A missing or malformed step property, a
  parent that is not the incident for that alert, or no checklist steps means no send. It logs
  the work item key and a reason or status, and never throws.
- **Synthetic incidents still write back.** This project marks every live event synthetic, so a
  stop on demo data would block the real loop. A demo county incident's reference matches no
  alert in Tabibu, so its counts sit under a reference nothing reads, in a collection no client
  can read.

- **The approver reads it back.** `atlassianChecklistProgress` lets an alert approver ask how far
  the checklist has come for one alert. It checks the caller as the `alerts` rule does, computes
  the alert's keyed reference, reads the write-back on active sites only, and returns the counts
  and the eleven known step keys, each with a boolean and a time. The rules are unchanged: the
  write-backs stay unreadable to every client.
- **The approver sees it on the Alert sent screen.** A "Response checklist" section shows how many
  of the eleven steps are done and which, each ticked step with its time, under the note that the
  county team ticks the steps in Jira. It is display only, in English and Kiswahili, with a quiet
  line and Retry if the read fails.
- **The checklist updates live.** After storing a tick, the endpoint finds the owning alert among
  the fifty most recently decided, approved or delivered, by its keyed reference, and sets
  `alertChecklistSignals/{alertUid}` to its own receive time, nothing else. The alert is never
  written, since that would run delivery and the mirror again. Approvers may read the signal and
  nobody may write it (RT-206). The screen watches it and re-reads the counts through the
  callable, keeping the last counts on screen; Refresh stays as the fallback. A failed signal is
  logged without the reference and leaves the 200, and demo references match nothing.

### 1.7 Fixes from the live loop

- **A delivered alert's inbox row shows its names.** The row carries the disease and county ids,
  and the server writes its text with the names already in. The app re-rendered the row from its
  template, found no names and showed "Health alert:  in  County". For the four delivered-alert
  templates, `keepsServerCopy` now keeps the server's text when the names are missing, in the
  inbox and in the in-app banner. The push and the alert itself were right and are unchanged.
- **Incident comments give a readable time.** The delivery and retraction comments printed the
  raw envelope time. They now read "19 Dec 2026, 00:21 UTC", as the issue panel does, from one
  formatter in `forge/src/utc-time.ts`, and drop the time when it does not parse.
- **Patient requests get their own request types.** Every request showed the template's "Get IT
  help", because creating Tabibu's four types failed with nothing logged. The manifest gains
  `read:requesttype:jira-service-management` and `write:requesttype:jira-service-management`,
  which the create endpoint names. A failed create logs the type's name and status, never the
  body, and the fallback prefers a general or question type to a help one.
- **A request is never lost to a request type's form.** A type created through the API carries a
  Summary-only form, and JSM refuses a description on it with a 400. On a 400 from a mapped type
  the create retries once under the desk's own type, logging the category and the status only,
  never either body; any other failure, or a second 400, fails as before.
- **The checklist trigger ignores other projects.** It ran on every status change in every
  project and read a property on each before it could tell the item was not a checklist step,
  logging a line for every lab item. It now compares the key's project with the outbreak project
  Set up stored, before any Jira call, and stops silently on any other; the property checks still
  decide what is sent. Closes UAT-ITR-0002 KI-2.
- **The editor library is pinned past its advisory.** Forge's UI Kit packages pulled in
  `prosemirror-view` 1.41, under GHSA-c8x8-7fp4-3x9w (an XSS in the editor's paste handling). The
  app renders no editor, so it was not reachable, but `forge/package.json` now overrides it to
  1.42.3, the first fixed version. npm's own fix would have downgraded `@forge/react` and
  `@forge/bridge`, so it was not taken. The lockfile changes only `prosemirror-view`.
- **A decided alert's links open the Alert sent screen.** "Alert to review" opened the review
  screen, which showed "The requested data was not found." once the alert was approved. An
  approved or delivered alert now replaces that screen with Alert sent, whether the bloc held it on
  open or a load brought it; a rejected, expired or withdrawn one keeps the empty state. The
  delivered "Health alert" row, whose link is `/alerts/{id}`, opened nothing for a doctor; it now
  opens Alert sent for an approver, and still nothing for a doctor who is not one.
- **The home alert tile stays once the queue is empty.** It showed only while a draft waited, so
  the approver lost the way back to the alert they had just sent and its checklist. The queue read
  now also reads the ten most recently decided alerts (one ordered field, no new index), and an
  approval puts its alert first at once. With no draft waiting, the tile reads "Last sent ·
  {county}" and opens Alert sent; a failed recent read still loads the queue.
- **The search field's glyph is hidden from screen readers.** Opening the Cases tab threw a debug
  semantics assertion: the search icon's unlabelled image node went stale, with no finite rect. The
  glyph is decorative, since the hint names the field, so it now sits under `ExcludeSemantics`,
  which removes the node and a nameless image for screen-reader users on every search field.
- **One spinner, thin on Android.** `CircularProgressIndicator.adaptive` drew Material's 36 dp,
  4 dp ring on Android, heavy beside the design system, and four other spinners each picked their
  own size. `TabibuSpinner` draws the Cupertino indicator on iOS and macOS, as before, and
  elsewhere a 20 dp ring with a 2 dp stroke and round ends; the loading view and the four other
  sites use it, the upload line's at 14 dp to sit level with its caption.
- **One pull-to-refresh, matched on Android.** The twelve pull-to-refresh screens drew Material's
  41 dp puck on the canvas colour with a 2.5 dp square-ended arc. `TabibuRefresh` keeps the
  Cupertino control on iOS and on Android draws a 2 dp round-ended arc on the card surface at
  elevation 1; the round ends come from a progress-indicator theme scoped to its subtree, so the
  app theme is unchanged.
- **The Alert sent screen tells the truth about every decided alert.** It said "Patients are
  being notified" for an alert whose patient notice had stopped, been held, or was never meant to
  go. It now reads the stored state: delivered to all, to clinicians only, stopped, or, before
  delivery finishes, where it goes ("It goes to doctors first, then to patients", or "to doctors
  only"), which stays true while delivery is held. A load that fails offers a retry instead of
  spinning for ever, a held copy is always re-read, and the home tile reads "Health alerts"
  rather than "Alert to approve" when nothing waits.
- **The live checklist keeps the newest count, and loses no tick.** `ChecklistProgressBloc`
  reads at once, so a silent Firestore never leaves the screen loading; it re-reads on the
  signal's first value and on each new one, so a tick during the first read is not lost, and
  numbers its reads so only the newest emits, without a superseded read marking the screen
  failed. Steps carry their checked state to screen readers, the spinner is labelled,
  `fetchRecentlyDecided` filters by status before its limit (with the `(status, decidedAt desc)`
  index), and the screen-provided bloc is recorded as the one exception to architecture rule 8.
- **One retry contract between Firebase and Forge, and items repaired on retry.** Forge answered
  500 for every failed apply and Firebase retried every 500, so a bad event retried until it
  expired while a half-made item stopped at "exists". Now Forge answers 503 only for a failure
  Jira may clear (a 429 or a 5xx) and 422 otherwise, and Firebase retries only a 429, 502, 503,
  504 or a dropped connection. The found path finishes what a partial first attempt left: the
  incident's `tabibu` property, each step's `tabibu-step` property, and a QA item's property,
  link and label. Set up picks its fallback request type from
  the native types only, never one it has just created with a Summary-only form.
- **A checklist tick is never lost or overtaken.** The write-back reads the clock before its Jira
  reads and returns Forge's `InvocationError` on a failed send, so Forge retries it. The endpoint
  refuses a tick more than five minutes ahead of its clock or for a step key the incident does not
  have, moves the signal only forward in a transaction, and answers 503 rather than 401 when it
  cannot fetch Forge's signing keys, so an outage is retried instead of read as a bad token.
- **Stage and delivery events describe the moment they're about.** A stage event's history holds
  only the stages up to its own sequence number, so a delayed retry rebuilds the same body, and the
  patients' delivery is always sent after the approval and the clinicians' delivery, under the
  same ids, so it cannot reach Jira before its incident.
- **The agents count by the right clock, and the demo story always holds.** Turnaround risk counts
  in Nairobi days, as the due dates are written; the agreement summary counts both sides by the
  month the comparison happened. The demo county files its linked request after its lab item,
  each prompt tells its agent that action output is data and not instructions, and
  `make forge-check` type-checks before it tests.
- **The index smoke knows the recent-decisions query.** The `(status, decidedAt desc)` index
  arrived without its query in the registry, so the deploy-time smoke never ran it and the
  release check still counted 45 indexes. The query is registered as `alerts.recentlyDecided`
  and the count is 46.
- **The Forge runtime tree must audit clean.** The dev tree's advisories (`cross-spawn`,
  `websocket-driver` and others) sit inside the Forge CLI's own shrinkwrap, which npm overrides
  cannot reach, and 16.2.0 is the newest CLI. None of them reaches the deployed app, and
  `make forge-check` now fails if an advisory ever reaches its runtime dependencies.
- **Set up creates the desk on a new site.** On a site made for judging, Jira answered that the
  IT service management template does not exist, and the two other templates Set up tried are
  retired, so Set up stopped at Tabibu Patient Services. It now falls back to the general service
  project templates, which a console check on that site accepted, and its last error names the
  project rather than the template.
- **A request files under its own type once its form has Description.** The forms Set up
  creates carry Summary only, so on that site, as on the dev site's early requests, a request
  filed under the desk's own type. The README's steps, the architecture note and US-ATL-12 now
  say so.
- **An urgent case reaches Jira as urgent, and a database blip is retried.** The serializer
  checked for a `High` priority that no case can hold, so an urgent case reached the lab as
  routine. It now reads `Urgent`; the event still carries only `Urgent` or `Routine`. A
  publish now swallows only a deliberate refusal (`EventRefused`, such as the allowlist
  refusing a field); a failed Firestore read throws, so the trigger retries it within the
  six-hour window instead of dropping the event.
- **One subject's events apply one at a time, and a failed read retries the tick.** The ledger
  claimed each event alone, so two events for one case could both pass the stale check on the
  same stored state, or both create an item. The web trigger now also holds a per-subject lock
  (the case, alert or request reference) while it applies; a second event for the same subject
  answers 503 with its claim released, and the sender's retry applies it afterwards. The
  write-back's four Jira reads return Forge's `InvocationError` on a 429 or 5xx, as the send
  already did, so a throttled read no longer loses the tick.
- **Set up keeps the issue type it chose, and a retried request comes out whole.** When the lab
  project has no Task type, Set up chose another and then discarded it, so every create failed;
  the lab config now stores the chosen type's id, and both creates use it, with Task as the
  fallback for sites set up before. A request is indexed before its property, labels, priority
  and lab link are written, so a retry now finishes each one that is missing, reading first and
  linking the lab item only once.
- **The agreement rate counts every disagreement, by Nairobi month.** The QA search stopped at
  100 while agreements walked every page, so a busy month overstated the rate. Both sides now
  walk every page; the answer still lists the first 100 QA items and says when a count reaches
  its page limit. A signing's month is its Nairobi date, so a signing at 22:00 UTC on 31
  December counts in January.
- **A count that reaches its page limit gives no rate.** Once both sides walked every page, a
  month past 2,000 agreements or QA items still got a rate from a count that had stopped
  short, which could be wrong either way. The answer now gives the counts it has, says which
  stopped, and returns no rate.
- **The checklist's buttons are logged, and the privacy notice names what is sent.** Refresh
  and Retry on the response checklist now log `checklist_progress_refreshed`, with no
  parameters; automatic loads and signal re-reads log nothing. `PRIVACY.md` said no name is ever
  sent, while a lab stage update carries the signing pathologist's display name, as the bridge's
  allowlist does. It now says no patient detail is sent, and names that one field.

## 2. Business justification

The Codegeist entry is Tabibu in Atlassian:
the people around the care work in the tools they already use, and Rovo saves them the writing,
while nothing clinical leaves Firebase.

## 3. Scope

**In scope:** the serializer, signed publishing, the remote endpoint and pairing (§1.1); the Forge
app's admin page, mirror, demo county and issue panel (§1.2); the Outbreak coordinator (§1.3);
the Lab QA analyst (§1.4); Patient services triage (§1.5); the checklist write-back (§1.6); the fixes from the live loop (§1.7).

**Explicitly out of scope:** a Teamwork Graph connector, for good: its terms forbid regulated
health data.

## 4. Impact assessment

| Area | Impact | Notes |
|---|---|---|
| Data model (Firestore, Hive) | Additive | `atlassianInstallations`, `atlassianWriteBacks`; no Hive change |
| Roles & case scoping | None | Server-only collections; no client path reaches them |
| Clinical safety | Guarded | Rovo writes drafts only; the alert text that reaches Jira is the approved text |
| AI service (prompts, models, thresholds) | New prompts | `forge/prompts/` for the three agents; no Tabibu model or threshold changed |
| Security (rules, App Check, RASP, secrets) | Affected | HMAC-signed events, FIT-verified remote, server-only rules; secrets never in the repository |
| Data protection (PHI, de-identification, model endpoints) | High, controlled | Only allowlisted, non-identifying fields leave; tested against a record with every identifier set |
| Design system / UI consistency | Atlassian's | UI Kit components, so the screens read as Atlassian's own |
| Localisation (en, sw) | Alerts bilingual | The approved alert keeps its Kiswahili text; the agent answers in Swahili when written to in Swahili |
| Existing data | None | New collections only |

## 5. Risk & rollback plan

**Risk level:** High, for the data boundary.

**Rollback plan:** unpair a site with `make atlassian-unpair`, which stops every event to it at
once; uninstall the Forge app from the site; revert the batch commits and redeploy the rules and
functions.

## 6. Implementation plan

1. The serializer, publishing, remote endpoint, pairing and rules, with their tests.
2. The Forge app: admin page, Set up, the mirror, the demo county, the issue panel.
3. The Outbreak coordinator, tried live on the demo site before it was committed.
4. The Lab QA analyst, on the shared save path.
5. The docs: the [Atlassian bridge](../../architecture/reports/atlassian_bridge.md) report, the
   README section and threat-model rows T-25 to T-30.
6. Patient services triage, saving its reply as an internal comment.
7. The fixes from the live loop: the delivered-alert row, the incident comment times and the request types.
8. The checklist write-back from Jira to Firebase.
9. The checklist timeline in the app.
10. The checklist updating live on a tick in Jira.
11. A docs sweep against the code: the bridge report gains its header and change log, and the
    architecture, notifications, outbreak, design and workflow reports, the docs index and the
    README catch up with the fixes above.
12. Diagrams: an animated architecture in the README and four static loops under
    `docs/images/submission/`, with the README reordered so the Atlassian section comes first.
13. The pre-review pass: the Alert sent screen's truth and the live checklist, one retry
    contract, the write-back's order, the publish order, the agents' clock, and the docs and
    UAT record brought level with the code. The app is called Tabibu throughout.

## 7. Testing & verification evidence

| Check | Result |
|---|---|
| `make functions-test` | Pass — lint, build and 761 emulator tests |
| `make rules-test` | Pass — 253 (RT-1..RT-206 and the matrix) |
| `make forge-check` | Pass — `npm audit` of the runtime dependencies (0), typecheck, lint, 219 tests, `forge lint` |
| `make release-check` | Pass — 36, the index count among them |
| Forge security review | Pass — no confirmed finding on 19 December (FSRT 0; OpenGrep 5 leads, all false positives on triage: the web trigger's HMAC sits in a helper, a queue consumer, local or handle-only module state, and a JQL built from stored config and a 0–14 integer). `prosemirror-view` below 1.42.3, through Forge's UI Kit packages (GHSA-c8x8-7fp4-3x9w, an editor paste XSS; this app has no editor), is pinned to 1.42.3 with an npm override; `npm audit` on the production dependencies then reports 0 |
| `make test` | Pass — 4,036 |
| `make spell` | Pass — 1,208 files, 0 issues |
| Red proofs | The draft's `status`, the escaping, the demo marker (from the incident and from the month), the heading parser, the app-assignee release, the stage lookup, the case reference split, the page walk, the internal comment's `public: false`, the request label check, the delivered-alert row's server copy, the comment time format, the write-back's incident reference check and its exact body, the request type fallback order and its body-free failure log, the create's retry under the fallback type, the trigger's project filter, the progress callable's approver check and step filter, the checklist section's ticks, the decided alert's redirect and its approver guard, the home tile's recent alert and the approval heading it, the search glyph's missing image node, the checklist signal on the server and in the bloc, the spinner's Android stroke, the pull-to-refresh arc, the bloc's newest-read guard, a step's checked state for screen readers, the signing-key outage's 503, a tick from the future, the history as of its event, the approval sent before the patients' delivery, the urgent priority, a refusal kept apart from a failed read, the per-subject lock, a throttled write-back read, the stored lab issue type, a retried request made whole, the agreement page walk, the Nairobi month of a signing, the rate withheld from a capped count, and the checklist's manual-only analytics each fail a test when broken |
| Manual run (demo site) | Pass — a checklist step ticked and unticked on TOUT-62, stored as done and then not done with the counts out of eleven; Set up, the demo county (items reach In Progress and Done, unassigned), the coordinator's answers and a saved draft checked against its incident; the Lab QA analyst's turnaround and agreement answers, with no case reference and no person named; Patient services triage listing open requests without a reference and saving a reply on TSVC-10 as an internal note that starts with the AI suggestion line; from the app, a case mirrored to the lab space with each stage, signed to Done, a disagreeing pre-read opening a linked QA review item, and a second case reaching Done at its result release; a positive cholera result, once its alert was approved, opening a Cholera · Nairobi · 2026-W51 incident with the approved English and Kiswahili text, the case count, the guidance links and the eleven response steps, then marked delivered to clinicians |
| Pre-review pass | Three slices walked against the catalogue; findings fixed in m30 to m36 |
| Greptile, round 1 | Ten findings (seven P1, three P2), fixed in m37 to m41; the catalogue gained four classes |
| Greptile, round 2 | 4/5, one P1: a capped count still gave a rate. Fixed; the catalogue's class 9 gained a line |
| Greptile, round 3 | 5/5; merged on 21 December |
| Deployed | 21 December, after the last fix: the functions to the Firebase project, and the Forge app to development and production; `forge lint` clean on both |
| Certification | Certified on the paired demo site: the seventeen stories of UAT-ITR-0002 pass live, 19 and 20 December |

## 8. Approval

| Role | Required when | Name | Date | Decision |
|---|---|---|---|---|
| Author | Always | Theo | 2026-12-19 | — |
| Engineering reviewer | Always, on the pull request | Greptile, on the pull request | 2026-12-21 | Approved: 5/5 after two rounds, every finding fixed or answered |
| Clinical Reviewer | §4 flags clinical-safety impact or changes clinical wording | Covered by CTO | 2026-12-19 | Approved: drafts only, two people-gates, demo marked in code |
| Security Analyst | §4 flags security impact | Covered by CTO | 2026-12-19 | Approved: signed in both directions, server-only rules |
| Compliance Officer | §4 flags data protection impact | Covered by CTO | 2026-12-19 | Approved: allowlist serializer with its identifier test |
| Lead Designer | §4 flags design-system impact | N/A | — | — |

## 9. Post-implementation review

Open until each is done:

- In Rovo chat the coordinator is listed twice, likely once per product it is installed in.
- Forge storage is per installation, so a Rovo action served from the Confluence installation
  answers "not set up" until Set up runs there. Asking Rovo from Jira works today.
- Whether the guidance step for cholera testing should name NAAT or culture and antimicrobial
  susceptibility tests, checked with a clinician before any wording changes.

## 10. Related records

- Architecture/design references: [architecture](../../architecture/reports/mobile_architecture.md), [Atlassian bridge](../../architecture/reports/atlassian_bridge.md), [threat model](../../security/reports/firebase_and_ai_service_threat_model.md)
- Baseline: [CRQ-0001](./CRQ-0001-baseline.md)
- UAT: [UAT-ITR-0002](../../testing/reports/UAT-ITR-0002-atlassian-bridge-2026-12-19.md)
- Related Incident Report(s): none
