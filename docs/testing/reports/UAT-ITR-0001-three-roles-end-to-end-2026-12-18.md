# UAT & Internal Testing Report — Tabibu

## Metadata

| Field | Value |
|---|---|
| Report ID | UAT-ITR-0001 |
| Title | The three roles end to end on the live project: booking to a signed, explained result, with the live pre-read and the outbreak alert loop |
| Date | 2026-12-18 |
| Tester | Theo — CTO, Mobile Engineer |
| Build / commit | 1.0.01+1001, the tree of the root commit |
| Environment | The iOS Simulator (iPhone 18 Pro), on the live project |
| Related CRQ | [CRQ-0001](../../crq/reports/CRQ-0001-baseline.md) |
| Overall status | ✅ PASS |

## 1. Scope

A patient, a doctor and a pathologist, from booking to result, on the live project
(`tabibu-atlassian`) with its deployed rules and functions and every AI job live:

- the **patient** books by voice or by text, then reads and listens to their result's explanation
  once their doctor has discussed it;
- the **doctor** orders for an app patient or a walk-in, sends the order to a pathologist, opens
  the signed report, marks it discussed and approves the explanation;
- the **pathologist** accepts the case, records the sample, scores the live pre-read, asks the AI
  about one region, writes and signs the report, and opens consults;
- a signed **notifiable finding** (synthetic Ebola NAATs) becomes an anonymous event, an alert
  draft in English and Kiswahili, an approval, and a notice for the county's clinicians and
  patients.

One finding was fixed before sign-off: a booking refused because a request to the same doctor was
still waiting showed "Too many attempts" (CRQ-0001 §1.6).

## 2. Test environment

| Item | Detail |
|---|---|
| Device / browser | The iOS Simulator (iPhone 18 Pro) |
| Flutter version | Flutter 3.50.2, stable |
| Firebase project | `tabibu-atlassian` (live): functions in `europe-west1`, Gemini on the `global` endpoint |
| AI | `gemini-3.8-flash` in Cloud Functions and the two AI Logic templates; `gemini-3.8-flash-tts` for Listen; `gemini-3.5-flash-lite` for the symptom tidy in the cloud |
| Accounts | The seeded demo patient, doctor and alert approver, and pathologist, and patients the doctor added |
| Locale / text scale / theme | `en` and `sw`; light; the widget tests hold 2.0x text |

## 3. User stories

### Patient

**US-AUTH-01 — I sign in to my own space.** Each demo account opens its own role's home.

**US-AI-01 — I say what is wrong.** I speak my symptoms when booking, and check the words
before sending.

**US-AI-04 — I tidy what I typed.** I ask for a cleaner version of my symptom note and keep it
only if I choose "Use this".

**US-CASE-01 — I book a doctor.** I book by voice or by text, and my doctor reads a summary of
my symptoms in English and Kiswahili.

**US-RES-02 — I see my result only after we talk.** The result stays hidden until my doctor marks
it discussed.

**US-RES-03 — I read my result in plain words.** The explanation my doctor approved is there in
English and in Kiswahili.

**US-AI-03 — I listen to it.** I play the approved explanation aloud, read word for word in a
voice marked as computer-generated.

### Doctor

**US-CASE-02 — I care for a walk-in.** I add a patient in front of me and order for them
without a booking.

**US-CASE-03 — I order from one catalogue.** I order a histopathology examination or NAATs for
Ebola, with the specimen and payment, and send it to a pathologist.

**US-CASE-04 — The risk check advises me.** For notes that fit a viral haemorrhagic fever, the AI
points me to the protocol, says it never confirms or rules out a disease, and the protocol opens
WHO's IDSR guidelines.

**US-RES-01 — I receive the signed report.** I open it with the code from my inbox and download it
as a PDF named by its order.

**US-CARE-01 — I discuss it in person.** I mark a walk-in's result discussed in person.

**US-ALR-03 — I approve the alert.** The draft waits for me with its facts filled in, in English
and Kiswahili; nothing goes out until I approve, and an edit is kept beside the draft.

### Pathologist

**US-PATH-01 — The pre-read is waiting.** When I accept a case, the AI's pre-read is ready within
minutes, labelled as AI, with its confidence shown.

**US-PATH-02 — I work from my desk.** My desk lists my cases, with filters.

**US-AI-02 — I ask the AI about a region.** I frame part of a slide and ask a question; the
answer is labelled as an AI draft and never saved.

**US-PATH-05 — I sign the report.** I score the pre-read, write the report and sign it; the doctor
receives only the signed version, and the AI draft is kept beside it.

**US-CARE-02 — I open a consult.** I start a consult on a case and invite a doctor, who accepts
from their inbox.

**US-CARE-03 — I share a report.** A report shared by code opens for its one recipient.

### The county alert

**US-ALR-02 — One confirmed case raises a signal.** Signing one confirmed Ebola NAAT with a
notifiable finding raises a signal on its own.

**US-ALR-04 — Clinicians first, then patients.** Once approved, the alert reaches the county's
clinicians and then its patients, as a notice marked Demo, with WHO's guidance.

**US-ALR-05 — Nobody is named.** The event behind the alert holds only the disease, the county,
the date, the epi-week and an age band.

### Everyone

**US-AUTH-02 — Signing out leaves nothing behind.** After one account signs out, the next account
on the same phone sees none of its data.

**US-NOT-01 — My inbox keeps count.** New notices appear in my inbox with an unread badge.

**US-NOT-02 — A notice takes me there.** Tapping a notice opens its case, consult, conversation or
alert, and a booking or consult request is answered from the notice itself.

**US-AI-05 — The app proves it is the app.** The functions verify the app's App Check tokens.

## 4. Pass / fail summary

| Story ID | Scenario | Result | Notes |
|---|---|---|---|
| US-AUTH-01 | Sign in to my own space | ✅ | All three demo accounts |
| US-AI-01 | Voice booking | ✅ | |
| US-AI-04 | Symptom tidy | ✅ | |
| US-CASE-01 | Book a doctor | ✅ | A second request to the same doctor now explains the refusal |
| US-RES-02 | Result only after the talk | ✅ | |
| US-RES-03 | Plain-language explanation | ✅ | English and Kiswahili |
| US-AI-03 | Listen | ✅ | |
| US-CASE-02 | Walk-in patient | ✅ | |
| US-CASE-03 | Order from one catalogue | ✅ | |
| US-CASE-04 | Risk check advisory | ✅ | |
| US-RES-01 | Signed report | ✅ | |
| US-CARE-01 | Discussed in person | ✅ | |
| US-ALR-03 | Approve the alert | ✅ | |
| US-PATH-01 | Pre-read waiting | ✅ | Live on `tabibu-atlassian` |
| US-PATH-02 | The desk | ✅ | |
| US-AI-02 | Ask AI on a region | ✅ | |
| US-PATH-05 | Sign | ✅ | |
| US-CARE-02 | Consult | ✅ | |
| US-CARE-03 | Share code | ✅ | |
| US-ALR-02 | One case raises a signal | ✅ | |
| US-ALR-04 | Clinicians, then patients | ✅ | |
| US-ALR-05 | Nobody is named | ✅ | |
| US-AUTH-02 | Sign-out leaves nothing | ✅ | |
| US-NOT-01 | Inbox and badge | ✅ | |
| US-NOT-02 | A notice takes me there | ✅ | |
| US-AI-05 | App Check | ✅ | All 29 callable requests logged on 18 Dec carried a valid App Check token; AI Logic does not enforce it (threat model T-21) |

## 5. Regression check

| Feature | Spot-checked | Verdict |
|---|---|---|
| The automated suites on the final tree | `make test` 3,984; `make functions-test` 707; `make rules-test` 250; analyze, `bloc_lint`, format and spelling clean | ✅ |
| Rules in force | The live Firestore and Storage rules match the repository | ✅ |

## 6. Sign-off

| Role | Required when | Name | Date | Decision |
|---|---|---|---|---|
| CTO / Mobile Engineer | Always | Theo | 2026-12-18 | ✅ Approved |
| Clinical Reviewer | Any story under PATHOLOGIST, RESULTS or ALERTS is in scope | Covered by CTO | 2026-12-18 | ✅ Approved |
| Security Analyst | Rules or auth stories in scope | Covered by CTO | 2026-12-18 | ✅ Approved |

## 7. Related records

- CRQ: [CRQ-0001](../../crq/reports/CRQ-0001-baseline.md)
- Evaluation report: [EVAL-0001](./EVAL-0001-cancer-preread-gemini-baseline.md), the pre-read's
  held-out numbers
