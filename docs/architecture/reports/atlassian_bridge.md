# Tabibu — Atlassian Bridge

| Field | Value |
|---|---|
| Owner | Theo — CTO, Mobile Engineer |
| Status | Live in development: the event bridge, the three spaces, the Rovo agents and the checklist write-back |
| Last reviewed | 2026-12-20 |
| Related | [`outbreak_alert_engine.md`](./outbreak_alert_engine.md) (the alert and its checklist), [threat model](../../security/reports/firebase_and_ai_service_threat_model.md) (T-25 to T-32) |

## 1. What it is

Tabibu keeps every patient, case and clinical record in Firebase, and a Forge app in
`forge/` brings the work around the care into Jira, Jira Service Management and
Confluence on the lab's own Atlassian site, with Rovo agents drafting for a person to
check. Firebase publishes signed, de-identified events; the Forge app mirrors them as
lab items, outbreak incidents and service requests that the lab's team can run, labels
and discuss in the tools its partners already use, and Rovo can read the same items to
draft a situation report or a quality review. Nothing clinical leaves Firebase: the
event carries keyed references, a test catalogue name, stages and times, never a
patient, a note, a finding or a report.

## 2. The picture

```text
Firebase (Cloud Functions, functions/)
  |  signed events: HMAC header, keyed references only
  v
Forge web trigger (on-event)
  |  verify signature and claim once
  |--> Jira project: lab items and QA reviews (TLAB)
  |--> Jira project: outbreak incidents (TOUT)
  |--> Service Management desk: patient requests (TSVC)
  v
Jira, Jira Service Management, Confluence and Rovo
  ^
  |  Forge Remote call, FIT-verified (forge/invocation-token)
  |
atlassianRemote (functions/)
  counts and outcomes only
```

The web trigger is the only door in. It checks the signature before it parses the
body, claims the event id once, and only then applies it, so a repeat delivery cannot
mirror twice. The return door runs the other way: the Forge app calls its declared
Remote, declared for `fetch` and `compute`, and `atlassianRemote` verifies the
invocation token before it stores anything.
What it stores is counts and outcomes, never text, so a write-back can confirm that an
incident was answered without carrying a word of it. Today its one caller is a trigger
on a checklist sub-task's status: it sends the alert reference, the step key and the
counts done, and nothing it reads from the work item. An alert approver reads those
counts back through `atlassianChecklistProgress`, on the Alert sent screen; no client
reads the write-backs. So the screen updates without a refresh, the endpoint then sets
`alertChecklistSignals/{alertUid}` to the time it received the tick. Approvers may read that
one field, and the screen re-reads the counts when it changes. The alert itself is never
written, so delivery and the mirror never run again.

## 3. What may leave Firebase

One serializer in `functions/` builds every event field by field from an allowlist,
and every builder returns through the same check, so a new field on a case or an
alert cannot ride along. Common to every event: the version, an event id, the event
type, when it happened, a facility reference, a synthetic flag, the source name
`tabibu`, and the payload below. References are keyed hashes with a domain prefix,
such as `case_` followed by sixteen hex characters, so they cannot be reversed to a
record.

| Event | Payload may carry |
|---|---|
| `case.stageChanged` | `caseRef`, `test.id`, `test.name`, `test.type`, `priority`, `stage`, `stageAt`, `history[]` of stage and time, `turnaroundHours`, `dueAt`, `pathologist.displayName` and `pathologist.role` |
| `case.prereadCompared` | `caseRef`, `band`, `agrees`, `signedAt` |
| `alert.approved` | `alertRef`, `disease.id` and `disease.name`, `county.id` and `county.name`, `epiWeek`, `count`, `audience`, `approvedText.en` and `approvedText.sw`, `guidance[]` of title and https url |
| `alert.countChanged` | `alertRef`, `count`, `at` |
| `alert.delivered` | `alertRef`, `phase`, `at` |
| `alert.retracted` | `alertRef`, `at` |

The one named person in the payload is the qualified reader who signed or was
requested, with their role: that is the actor the lab needs named in its own tracker,
and the allowlist names it deliberately. Everything else is excluded. Never in an
event: a patient name, contact detail, age, sex or date of birth, a national id, an
address, a patient, order, accession or appointment identifier, clinical or sample
notes, symptoms, findings, report text, an image or a slide, an approver name, or a
facility name. The test proves it two ways: one test loads a case and an alert carrying
every identifier and clinical field as secrets and fails if any secret value appears
in any built event, and a second fails if a builder returns a field outside the
allowlist, at the top level or in the payload. A field can only cross by editing the
allowlist, which is a reviewed change in `functions/`.

## 4. The envelope

Version 1. The event id is derived from the record, the type and the change, so a
retry sends the same id with the same body and the receiver can tell a repeat from a
new event. A stage event's history holds only the stages up to that event's own
sequence number, so a delayed or retried delivery rebuilds the same body. The signature is `v1=` followed by an HMAC of `timestamp.body` under the
site's own secret, sent in two headers with the timestamp. The web trigger accepts
only a thirteen-digit millisecond timestamp within five minutes of its clock, on
either side, and rejects anything older or further ahead before it applies. After
verification comes the claim: the first delivery claims the event id and applies it,
a delivery that finds it done answers a duplicate, and one that finds it claimed but
unfinished answers busy, so the sender retries. If applying fails, the claim is freed,
so the retry applies it: at most once in normal operation, and a timeout after
applying but before the claim completes can apply it again once the claim expires,
which the repair paths on the found path make harmless. Four event types are sent
today (`case.stageChanged`, `case.prereadCompared`, `alert.approved` and
`alert.delivered`); `alert.countChanged` is sent by the demo county and
`alert.retracted` by nothing, so two are reserved. All six are listed in section 3;
the demo county runs entirely inside the Forge app and never publishes these, and
patient service requests are raised by the demo, so no Firebase record sends them.

## 5. The Forge app

The app is declared in `forge/manifest.yml`, with thirteen scopes. Its modules are a web trigger
(`firebase-events`, handled by `on-event`), a queue consumer for the demo county, a
trigger on issue updates (`issue-updated-trigger`), an admin page and an issue
panel in Jira, a Remote named `tabibu`, and the functions behind them: the shared
resolver, the web trigger, the demo step, the issue-updated handler, and one
function per Rovo action and context read.

Set up and the admin page check permission as the app, not as the signed-in person.
On a Forge site an app-delegated check does not bounce to a consent screen, where the
same check as the person does, so `Set up` runs as the app and the stored configuration
is written once by the resolver that holds it. The admin page reads the stored
configuration the same way, and the pairing secret lives only in that stored
configuration: the page shows it once, in component state, and never logs or persists
it anywhere else.

Set up creates three spaces on the site, in this order. `TLAB`, Tabibu Lab, is a
business project for the lab queue, created from the simplified project management
template and falling back to task tracking. `TOUT`, Tabibu Outbreaks, is a business
project for county outbreak response from the task-tracking template. `TSVC`,
Tabibu Patient Services, is a service desk from the IT service management template,
or the general service project template on a site that lacks it, and Set up ensures
its four request types by exact name: Result is late, Cannot book, Feedback and
Account help. Set up is idempotent: projects, request
types and stored configuration are found and reused, so a second run makes no create
call. If a request type cannot be created, Set up falls back to the desk's existing
types and still succeeds, so a site with restricted permissions is never left
half-built. A type created through the API carries a Summary-only form, so Jira can
refuse a request's description under it with a 400. The request is then retried once
under the desk's own type, so a patient request is never lost to a form.

Every mirrored item carries an issue property named `tabibu` shaped as the reference,
the item type (`lab`, `qa`, `incident` or `request`), a synthetic flag, the last
event time and a stage history of stage and time, and nothing a person can read as a
name. Sub-tasks carry a `tabibu-step` property with the alert reference and the
checklist step key. Labels tell the site's own searches apart: `tabibu` on every
mirror, `tabibu-demo` when the event is synthetic, `tabibu-qa` on a QA item,
`tabibu-outbreak` on an incident, `tabibu-service` on a request, `tabibu-urgent` on
an urgent lab item, and `preread-agreed` or `preread-disagreed` after a comparison.
Delivered and retracted alerts gain `delivered-clinicians`, `delivered-patients` or
`retracted`, and a comment carrying the time in readable UTC. The patients' delivery
event is always preceded by the approval and clinicians' delivery events, under the
same ids, so it cannot reach Jira before its incident exists. After a move, an app
assignee is released: the lab item reads its
assignee and clears it only when the assignee is the app account, because an app
assignee can strand work in a queue nobody watches, while a human assignee is kept.

## 6. Rovo agents

Three agents are declared in the manifest, and all read as the person chatting.

| Agent | Reads | May write |
|---|---|---|
| Outbreak coordinator | incident context and its sub-tasks, IDSR guidance | an unpublished Confluence draft |
| Lab QA analyst | turnaround risk, agreement summary | an unpublished Confluence draft |
| Patient services triage | open requests, one request and its lab item's status and due date | an internal comment on the request |

The coordinator helps the person on an outbreak incident: it reads the incident and
its sub-tasks and the county checklist guidance, and it can save a situation report
as a draft page. The Lab QA analyst reviews turnaround risk and how often the
pre-read agreed with the signed result in a month, which is not a measure of anyone's
performance, and it can save that review as a draft page. Patient services triage
reads a patient request and suggests a reply, saved as an internal comment that
opens with a fixed AI-suggestion line; the patient never sees it, and a staff member
writes the reply.

Every read runs as the chatting person, so Rovo shows only what that person can
already see in Jira. Every write is a draft: an unpublished Confluence page labelled
`rovo-draft`, saved into the `TABIBU` space unless the agent passes another, or an internal comment whose
`public: false` is fixed in code, and nothing else. No action
publishes, replies to a patient, or changes a case or an incident, because Tabibu
stays the source of truth for clinical state and Jira mirrors a stage without
changing it. Two people gates stand before a draft or a comment is saved: each prompt tells the
agent to show the draft and ask before saving, and Rovo shows its own confirmation
card for a create, which the person accepts or declines. The demo is marked in code,
never by the model: a synthetic incident carries the demo banner and label, and the
count of demo items comes from the labels in Jira.

## 7. Pairing

Pairing is the step that lets signed events reach one real site. `make atlassian-pair`
takes the site's web trigger URL and cloud id from the command line and asks for its
secret; the secret is read with terminal echo off and piped to the script on stdin, so
it never appears in a command line, a log line or this repository, and the script refuses anything that is not an https
address on an Atlassian host, a cloud id in identifier shape, or a secret in the
expected shape. The pair is stored in the server-only `atlassianInstallations`
collection, written by the pair script and denied to every client by the rules
(RT-204), not in Secret Manager. Unpairing with `make atlassian-unpair` marks the pair inactive
instead of deleting it, and inactive pairs receive no further events. No site
address, cloud id or secret value belongs in any document, and none is in this one.

## 8. Known limits

Three limits are known today. The coordinator is reached from Rovo chat, not from
the work item's Agents list, because the agent declares no trigger. In chat it is
listed twice, and why is still being looked into. The issue panel
names no destination: it shows the stage in words, because the web build that would
receive a deep link is not part of the app's entry today, and where that link should
land is still open. Each of these is a platform shape, not a data leak: the panel
reads only the validated `tabibu` property, and no agent or page can widen what the
allowlist lets out of Firebase.

## 9. Change log

| Date | Change | Author |
|---|---|---|
| 2026-12-19 | Crafted for this repository. | Theo |
| 2026-12-20 | The retry contract, the write-back's bounds and order, the publish order, the four event types sent today, and where the pairing secret lives. | Theo |
