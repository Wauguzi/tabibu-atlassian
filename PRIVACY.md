# Privacy: the Tabibu Forge app

Effective 21 December 2026. This covers the Tabibu app for Jira, Jira Service Management,
Confluence and Rovo, installed from its installation link. It runs on Atlassian Forge, so its
code and storage are hosted by Atlassian, under Atlassian's own terms and privacy policy.

**In short:** the app stores no personal data. It works with project content on your site, keeps
a few technical records in Forge storage, and, only if you pair your site with a Tabibu Firebase
project, sends back the state of a checklist step.

## What the app reads on your site

- **Jira and Jira Service Management:** the three projects Set up creates or reuses (Tabibu Lab,
  Tabibu Outbreaks and Tabibu Patient Services), their work items, statuses, sub-tasks, links,
  issue properties and request types.
- **Confluence:** the space a Rovo agent saves its draft into, to find it and create the page.
- **Who is clicking:** when someone runs Set up, starts the demo county or connects the site, the
  app checks that they are a Jira administrator, and Set up makes them the lead of the projects
  it creates. Their account ID is used for that check and that call, and is not stored.

The Rovo agents run as the person chatting with them, so they see only what that person can see.

## What the app writes on your site

Work items, sub-tasks, links, labels, comments and issue properties in the three projects;
request types on the service desk; and the agents' drafts. A Rovo draft is an unpublished
Confluence page labelled `rovo-draft`, or an internal comment marked as an AI suggestion. All of
it is ordinary site content, which your site's own permissions and retention govern.

## What the app stores in Forge storage

| Record | What it holds | How long |
|---|---|---|
| Issue index | Tabibu's opaque reference for a case or alert, mapped to the work item key the app created | Until the app is uninstalled |
| Configuration | The project keys, issue types, service desk id and request type ids Set up chose | Until the app is uninstalled |
| Event ledger | The id of each event already applied, so a retry is not applied twice | 7 days (2 minutes while in progress) |
| Demo lock | A flag that one demo county run is in progress | 5 minutes |
| Pairing secret | The site's secret for checking that events come from its paired Tabibu project, in Forge's encrypted secret storage | Until the site is connected again or the app is uninstalled |

None of these is about a person.

## What leaves your site

**Nothing, unless an administrator connects the site to a Tabibu Firebase project.** Judges and
anyone trying the app with the demo county never connect, and nothing leaves their site.

On a connected site, when a response step on an outbreak incident changes status, the app sends
the Tabibu project: the incident's opaque reference, the step's key, whether it is done, how many
of the steps are done out of how many, and the time. It does not send who changed it, the
step's text, or anything else from the work item. The call goes through Forge Remote to the one
backend the app declares, and Tabibu verifies Atlassian's signed token before accepting it.

## What comes in

On a connected site, Tabibu sends signed events built from an allowlist: opaque references,
stages, times, counts and the alert text a doctor approved. No patient detail is ever sent: no
patient name, contact detail, date of birth, national id, address, clinical note, symptom,
finding, report text, image or slide. A lab stage update carries the display name of the
pathologist who signed it, so the lab can see who holds a case. With the demo county, the same
kinds of event are generated on the site itself, and all of them are synthetic.

## Logs

The app's Forge logs record what it did (for example, which work item moved or why an event was
refused), with work item keys and status codes. They carry no personal data and are kept by
Atlassian under its standard log retention.

## Removing the data

Uninstalling the app removes its Forge storage from use at once. Atlassian keeps a soft-deleted
copy for 28 days, so an installation can be recovered, then destroys it, as its
[data lifecycle for Forge-hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/)
describes. That storage sits in the same location as your Jira or Confluence data, and moves
with it. Content the app created on your site (work items, pages, comments) stays, like any
other site content, until you delete it.

## Contact

Questions about privacy go to
[the repository's issues](https://github.com/Wauguzi/tabibu-atlassian/issues).
