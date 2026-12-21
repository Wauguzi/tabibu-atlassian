# UAT & Internal Testing Report — Tabibu

## Metadata

| Field | Value |
|---|---|
| Report ID | UAT-ITR-0002 |
| Title | Tabibu in Atlassian: the lab queue, the outbreak response and the patient services desk, live from the app, with the three Rovo agents |
| Date | 2026-12-19 |
| Tester | Theo — CTO, Mobile Engineer |
| Build / commit | 1.0.01+1001 on `feat/atlassian-bridge`; Forge app 4.0.0 in the development environment |
| Environment | The iOS Simulator (iPhone 18 Pro) on the live project, and the paired Atlassian demo site in the browser |
| Related CRQ | [CRQ-0002](../../crq/reports/CRQ-0002-atlassian-bridge-and-forge-app.md) |
| Overall status | ✅ PASS: all seventeen stories pass live |

## 1. Scope

The bridge from Tabibu into Jira, Jira Service Management and Confluence, run live:

- **set up and the demo county:** the admin page creates or reuses the three projects, and the demo
  county sends synthetic events through the same checks as live ones;
- **the lab queue:** a case from the app becomes a lab item that follows its stages, and a signed
  result that disagreed with a low-confidence pre-read opens a linked QA review;
- **the outbreak response:** an approved alert becomes an incident with the IDSR response checklist,
  a tick on a step writes back to Tabibu, and the approver reads the progress in the app;
- **the patient services desk:** a request is filed under its own request type once that type's
  form has Description;
- **the three Rovo agents:** the Outbreak coordinator, the Lab QA analyst and Patient services
  triage, each writing a draft or an internal comment only;
- **the boundary:** nothing that names a patient, and no clinical text, reaches Atlassian.

Out of scope: the app's own stories, certified in
[UAT-ITR-0001](./UAT-ITR-0001-three-roles-end-to-end-2026-12-18.md) and spot-checked in §5.

## 2. Test environment

| Item | Detail |
|---|---|
| Device / browser | The iOS Simulator (iPhone 18 Pro); a desktop browser for the Atlassian site |
| Firebase project | `tabibu-atlassian` (live), functions in `europe-west1`; every live event is marked synthetic on this project |
| Atlassian | One demo site, paired; Jira projects TLAB and TOUT, the service space TSVC, the Confluence space TABIBU |
| Accounts | The seeded demo doctor and alert approver, and pathologist; one Atlassian admin |
| Locale | `en`; the alert's Kiswahili text checked on the incident |

## 3. User stories

### Set up

**US-ATL-01 — I set the site up.** From the admin page, Set up creates the three projects, or
reuses them, and says which.

**US-ATL-02 — I watch a demo county.** Starting the demo county sends a few minutes of synthetic
cases, an outbreak alert and patient requests, which arrive in Jira as they would live.

### The lab queue

**US-ATL-03 — A case reaches the lab queue.** When a doctor sends an order to a pathologist, a lab
item opens with the test's name and the case's reference, with no name, and follows each stage.

**US-ATL-04 — Signing closes it.** When the pathologist signs, the item moves to Done with the
time it was signed.

**US-LAB-02 — A missed pre-read opens a review.** When the signed result disagrees with a
low-confidence pre-read, a QA review item opens, linked to the lab item and labelled for QA.

**US-ATL-05 — The release is recorded.** For a NAATs result, the item reaches Done with the time
the result was released.

**US-ATL-06 — The panel shows the stage.** The Tabibu panel on a lab item shows its stages in
words, with their times.

### The outbreak response

**US-ATL-07 — An approved alert opens an incident.** Once the approver approves an alert, an
incident opens with the approved text in English and Kiswahili, the case count, WHO's guidance and
the eleven IDSR response steps as sub-tasks.

**US-ATL-08 — The incident shows delivery.** When the alert reaches clinicians, and later
patients, the incident is labelled and says when, as a readable time.

**US-ATL-09 — A tick goes back to Tabibu.** Moving a response step to Done, or back, records the
step and the counts in Tabibu, and nothing else.

**US-ATL-10 — The approver sees the progress.** On the Alert sent screen, the approver sees how
many steps are done and which, as ticked in Jira.

**US-ATL-11 — The delivered alert names its disease.** The approver's inbox row for a delivered
alert names the disease and the county.

### The patient services desk

**US-ATL-12 — A request is filed under its type.** A patient request arrives under its own request
type, for example "Result is late", with the templated text and no name, once Description is on
that type's form. The forms Set up creates carry Summary only, so until an admin adds it, the
request is filed under the desk's own type with its type in the summary.

### The Rovo agents

**US-ROVO-01 — The coordinator drafts a situation report.** Asked about an incident, the Outbreak
coordinator answers from it and saves a situation report as an unpublished draft, marked as demo
data and as drafted by Rovo, after I confirm.

**US-ROVO-02 — The QA analyst reviews the month.** The Lab QA analyst answers on turnaround and
pre-read agreement without naming a person or a case, and saves its review as an unpublished
draft.

**US-ROVO-03 — Triage suggests a reply.** Patient services triage lists open requests without
their references and saves a suggested reply as an internal comment that starts with the AI
suggestion line, never as a reply to the patient.

### The boundary

**US-ATL-13 — Nobody is named in Atlassian.** Every item, incident and request carries an opaque
reference, a test or disease, a county and times; no name, contact, clinical note or report text.

## 4. Pass / fail summary

| Story ID | Scenario | Result | Notes |
|---|---|---|---|
| US-ATL-01 | Set up | ✅ | "Ready. Reused: TLAB, TOUT, TSVC." |
| US-ATL-02 | Demo county | ✅ | Lab items reach In Progress and Done, unassigned |
| US-ATL-03 | Case reaches the lab queue | ✅ | TLAB-27, a histopathology examination, with each stage and a due date |
| US-ATL-04 | Signing closes it | ✅ | TLAB-27 to Done, "Report signed 23:12 UTC" |
| US-LAB-02 | A missed pre-read opens a review | ✅ | TLAB-28, linked to TLAB-27 and labelled `tabibu-qa` |
| US-ATL-05 | The release is recorded | ✅ | TLAB-29, NAATs for Ebola, Done at its result release |
| US-ATL-06 | The panel shows the stage | ✅ | Each stage on one line |
| US-ATL-07 | An approved alert opens an incident | ✅ | TOUT-61, "Cholera · Nairobi · 2026-W51", with TOUT-62 to TOUT-72 |
| US-ATL-08 | The incident shows delivery | ✅ | TOUT-61 shows the clinicians' and the patients' delivery, each with a readable time |
| US-ATL-09 | A tick goes back to Tabibu | ✅ | TOUT-62 ticked, then unticked: `done` true then false, one then none of eleven |
| US-ATL-10 | The approver sees the progress | ✅ | The Alert sent screen shows the steps done out of eleven, and moves when a step is ticked in Jira |
| US-ATL-11 | The delivered alert names its disease | ✅ | The delivered alert reads its disease by name |
| US-ATL-12 | A request is filed under its type | ✅ | Each of the four types files its own request, with Description on its form. On a new site (21 December) the forms carry Summary only, and TSVC-1 "Cannot book" filed under the desk's own type, as designed |
| US-ROVO-01 | Situation report draft | ✅ | Checked against its incident |
| US-ROVO-02 | QA review draft | ✅ | 10 compared, 8 agreed; to regenerate with the seven-day window |
| US-ROVO-03 | Triage internal comment | ✅ | TSVC-10, an internal note starting with the AI suggestion line |
| US-ATL-13 | Nobody is named | ✅ | TLAB-27, TLAB-29, TOUT-61 and TSVC-10 carry references only |

## 5. Regression check

| Feature | Spot-checked | Verdict |
|---|---|---|
| The automated suites | `make test` 4,033; `make functions-test` 758; `make rules-test` 253; `make forge-check` 199 with `forge lint`; spelling clean | ✅ |
| The app's alert loop | A positive cholera result raised its own signal, and was approved and delivered to clinicians | ✅ |
| One alert per disease, county and week | A second Ebola case in Nairobi that week added to the count and asked for no new approval | ✅ |

## 6. Known issues (non-blocking)

| ID | Description | Feature | Severity | Linked record |
|---|---|---|---|---|
| KI-1 | Each Rovo agent is listed twice in the chat's agent list | Rovo | Low | [CRQ-0002 §9](../../crq/reports/CRQ-0002-atlassian-bridge-and-forge-app.md#9-post-implementation-review) |
| KI-2 | Fixed: the checklist trigger read a property on every lab item status change; it now skips other projects before any call | Forge | Low | CRQ-0002 §1.7 |
| KI-3 | The issue panel names no destination, because the web build that would receive a deep link is not part of the app's entry | Forge | Low | [Atlassian bridge §8](../../architecture/reports/atlassian_bridge.md#8-known-limits) |

## 7. Sign-off

| Role | Required when | Name | Date | Decision |
|---|---|---|---|---|
| CTO / Mobile Engineer | Always | | | |
| Clinical Reviewer | Any story under ALERTS or the Rovo agents is in scope | Covered by CTO until filled | | |
| Security Analyst | The boundary story is in scope | Covered by CTO until filled | | |

## 8. Related records

- CRQ: [CRQ-0002](../../crq/reports/CRQ-0002-atlassian-bridge-and-forge-app.md)
- Architecture: [Atlassian bridge](../../architecture/reports/atlassian_bridge.md)
- Threat model: rows T-25 to T-31 in
  [the threat model](../../security/reports/firebase_and_ai_service_threat_model.md)
