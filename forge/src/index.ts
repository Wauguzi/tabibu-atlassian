import { randomBytes, randomInt } from 'node:crypto';

import api, { invokeRemote, route, webTrigger } from '@forge/api';
import { InvocationError, Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';

import { buildScenario, seededRng, type Step } from './demo/scenario';
import type { AnyEnvelope } from './contract';
import { dispatcher } from './events/dispatch';
import { handleEvent, type WebTriggerRequest, type WebTriggerResponse } from './events/handle';
import { parseEnvelope } from './events/parse';
import { onIssueUpdated as writeBackChecklist, type IssueUpdatedEvent } from './events/write-back';
import { setUp } from './setup/setup';
import { asAppJira, asUserJira } from './jira/client';
import { asUserConfluence } from './confluence/client';
import { draftSituationReport, getIdsrGuidance, getIncidentContext, type ActionPayload } from './rovo/outbreak';
import { draftQaReview, listTurnaroundRisk, summariseAgreement } from './rovo/lab-qa';
import { getRequestContext, suggestReply } from './rovo/services-triage';
import { IDSR_RESPONSE_STEPS } from './data/checklist';
import { applyCaseStage, applyPrereadCompared, type LabConfig } from './jira/lab';
import {
  applyAlertApproved,
  applyAlertCountChanged,
  applyAlertDelivered,
  applyAlertRetracted,
  type OutbreakConfig,
} from './jira/outbreak';
import { applyRequestCreated, applyRequestStatusChanged, type ServicesConfig } from './jira/services';
import {
  kvsConfig,
  kvsIncidentIndex,
  kvsIssueIndex,
  kvsLedger,
  kvsRequestIndex,
  kvsSecrets,
  lockSubject,
  unlockSubject,
} from './store/kvs';

const WEB_TRIGGER_KEY = 'firebase-events';
const log = (line: string): void => console.log(line);

// Asked as the app about the viewer, so the admin page needs no per-user consent.
async function isJiraAdmin(accountId: unknown): Promise<boolean> {
  if (typeof accountId !== 'string' || !/^[A-Za-z0-9:_-]{1,128}$/.test(accountId)) return false;
  const res = await api.asApp().requestJira(route`/rest/api/3/permissions/check`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, globalPermissions: ['ADMINISTER'] }),
  });
  if (!res.ok) return false;
  const body = (await res.json()) as { globalPermissions?: unknown };
  return Array.isArray(body.globalPermissions) && body.globalPermissions.includes('ADMINISTER');
}

const instance = new Resolver();

instance.define('getStatus', async () => ({
  ok: true,
  paired: (await kvsSecrets.pairingSecret()) !== undefined,
  setUp: (await kvsConfig.lab()) !== undefined,
}));

// Any viewer of the item may read its mirror; the property holds only the ref and stage history.
instance.define('getPanel', async (req) => {
  const extension: unknown = req.context['extension'];
  const issue: unknown = typeof extension === 'object' && extension !== null ? (extension as Record<string, unknown>)['issue'] : undefined;
  const key: unknown = typeof issue === 'object' && issue !== null ? (issue as Record<string, unknown>)['key'] : undefined;
  if (typeof key !== 'string' || !/^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(key)) return { ok: false };
  const res = await asAppJira.call('GET', route`/rest/api/3/issue/${key}/properties/tabibu`);
  if (res.status === 404) return { ok: true, property: null };
  if (res.status < 200 || res.status >= 300) return { ok: false };
  const body: unknown = res.body;
  const value: unknown = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['value'] : undefined;
  return { ok: true, property: value ?? null };
});

// Runs as the app after the admin check; the administrator who clicked leads the projects.
instance.define('setUp', async (req) => {
  if (!(await isJiraAdmin(req.context['accountId']))) return { ok: false, reason: 'notAdmin' };
  const accountId = String(req.context['accountId'] ?? '');
  try {
    const result = await setUp(asAppJira, accountId);
    await kvsConfig.setLab(result.lab);
    await kvsConfig.setOutbreak(result.outbreak);
    await kvsConfig.setServices(result.services);
    return { ok: true, created: result.created, reused: result.reused };
  } catch (error) {
    log(`set up failed: ${error instanceof Error ? error.message : 'unknown'}`);
    return { ok: false, reason: error instanceof Error ? error.message : 'unknown' };
  }
});

// Shown once: a new pairing secret replaces the old one, so Firebase must be paired again.
instance.define('connect', async (req) => {
  if (!(await isJiraAdmin(req.context['accountId']))) return { ok: false, reason: 'notAdmin' };
  const secret = randomBytes(32).toString('base64url');
  await kvsSecrets.setPairingSecret(secret);
  return { ok: true, url: await webTrigger.getUrl(WEB_TRIGGER_KEY), cloudId: String(req.context['cloudId'] ?? ''), secret };
});


async function labConfig(): Promise<LabConfig | undefined> {
  const cfg = await kvsConfig.lab();
  if (!cfg) log('lab project not set up; event acknowledged without a mirror');
  return cfg;
}

// Tabibu has no screen that raises a request, so only the demo county's fixed templates may.
async function servicesConfig(source: string): Promise<ServicesConfig | undefined> {
  if (source !== 'demo-county') {
    log('service event not from the demo county; acknowledged without a mirror');
    return undefined;
  }
  const cfg = await kvsConfig.services();
  if (!cfg) log('service desk not set up; event acknowledged without a mirror');
  return cfg;
}

async function outbreakConfig(): Promise<OutbreakConfig | undefined> {
  const cfg = await kvsConfig.outbreak();
  if (!cfg) log('outbreak project not set up; event acknowledged without a mirror');
  return cfg;
}

const apply = dispatcher(
  {
    'case.stageChanged': async (e) => {
      const cfg = await labConfig();
      if (cfg) log(`lab item ${await applyCaseStage(asAppJira, kvsIssueIndex, cfg, e)}`);
    },
    'case.prereadCompared': async (e) => {
      const cfg = await labConfig();
      if (cfg) log(`pre-read ${await applyPrereadCompared(asAppJira, kvsIssueIndex, cfg, e)}`);
    },
    'alert.approved': async (e) => {
      const cfg = await outbreakConfig();
      if (cfg) log(`incident ${await applyAlertApproved(asAppJira, kvsIncidentIndex, cfg, IDSR_RESPONSE_STEPS, e)}`);
    },
    'alert.countChanged': async (e) => {
      const cfg = await outbreakConfig();
      if (cfg) log(`incident count ${await applyAlertCountChanged(asAppJira, kvsIncidentIndex, cfg, e)}`);
    },
    'alert.delivered': async (e) => {
      const cfg = await outbreakConfig();
      if (cfg) log(`incident delivery ${await applyAlertDelivered(asAppJira, kvsIncidentIndex, cfg, e)}`);
    },
    'service.requestCreated': async (e) => {
      const cfg = await servicesConfig(e.source);
      if (cfg) log(`request ${await applyRequestCreated(asAppJira, kvsRequestIndex, kvsIssueIndex, cfg, e, log)}`);
    },
    'service.statusChanged': async (e) => {
      const cfg = await servicesConfig(e.source);
      if (cfg) log(`request ${await applyRequestStatusChanged(asAppJira, kvsRequestIndex, cfg, e)}`);
    },
    'alert.retracted': async (e) => {
      const cfg = await outbreakConfig();
      if (cfg) log(`incident ${await applyAlertRetracted(asAppJira, kvsIncidentIndex, cfg, e)}`);
    },
  },
  log,
);

export async function onEvent(req: WebTriggerRequest): Promise<WebTriggerResponse> {
  return handleEvent(req, {
    secret: () => kvsSecrets.pairingSecret(),
    ledger: kvsLedger,
    lockSubject,
    unlockSubject,
    apply,
    now: () => Date.now(),
    log,
  });
}

const demoQueue = new Queue({ key: 'demo-county' });
const PUSH_BATCH = 50;
const DEMO_LOCK = 'demo:running';

interface Link {
  delaySeconds: number;
  event: string;
}

// The queue keeps no order, so each case, alert and request is one chain: a step queues the next.
function streamOf(e: AnyEnvelope): string {
  const p = e.payload as unknown as Record<string, unknown>;
  return String(p['requestRef'] ?? p['alertRef'] ?? p['caseRef'] ?? e.eventId);
}

function chains(steps: readonly Step[]): Link[][] {
  const byStream = new Map<string, Link[]>();
  for (const s of steps) {
    const key = streamOf(s.event);
    const chain = byStream.get(key) ?? [];
    chain.push({ delaySeconds: s.delaySeconds, event: JSON.stringify(s.event) });
    byStream.set(key, chain);
  }
  return [...byStream.values()];
}

// A run lasts about three minutes; the lock stops a second click from doubling it.
instance.define('startDemo', async (req) => {
  if (!(await isJiraAdmin(req.context['accountId']))) return { ok: false, reason: 'notAdmin' };
  try {
    await kvs.set(DEMO_LOCK, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 5, unit: 'MINUTES' } });
  } catch {
    return { ok: false, reason: 'running' };
  }
  const steps = buildScenario(seededRng(randomInt(2 ** 31)), new Date());
  const heads = chains(steps).map((chain) => ({ body: { chain }, delayInSeconds: chain[0].delaySeconds }));
  for (let i = 0; i < heads.length; i += PUSH_BATCH) {
    await demoQueue.push(heads.slice(i, i + PUSH_BATCH));
  }
  return { ok: true, events: steps.length };
});

function isChain(v: unknown): v is Link[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((l: unknown) => {
      const r = l as Record<string, unknown> | null;
      return r !== null && typeof r === 'object' && typeof r['event'] === 'string' && typeof r['delaySeconds'] === 'number';
    })
  );
}

// The demo's events pass the same validator and ledger as Firebase's; only the signature is not
// needed, since they never leave this app. The next link is queued even after a duplicate, so a
// retry cannot break the chain; the ledger keeps the next step from applying twice.
export async function onDemoStep(event: { body: { chain?: unknown } }): Promise<void> {
  const chain = event.body.chain;
  if (!isChain(chain)) {
    log('demo step refused: not a demo chain');
    return;
  }
  const [head, ...rest] = chain;
  const parsed = parseEnvelope(head.event);
  if (!parsed.ok || parsed.event.source !== 'demo-county') {
    log('demo step refused: not a demo county event');
    return;
  }
  const { eventId } = parsed.event;
  const claim = await kvsLedger.claim(eventId);
  if (claim === 'busy') throw new Error('demo step busy');
  if (claim === 'claimed') {
    try {
      await apply(parsed.event);
    } catch (error) {
      await kvsLedger.release(eventId);
      throw error;
    }
    await kvsLedger.complete(eventId);
  }
  if (rest.length > 0) {
    await demoQueue.push({ body: { chain: rest }, delayInSeconds: Math.max(0, rest[0].delaySeconds - head.delaySeconds) });
  }
}

export const resolver = instance.getDefinitions();

// Rovo actions run as the person chatting: they read only what that person can see, and a draft
// they save is theirs to review and publish.
export const rovoGetIncidentContext = (payload: ActionPayload): Promise<string> =>
  getIncidentContext(asUserJira, payload);
export const rovoGetIdsrGuidance = (): string => getIdsrGuidance();
export const rovoDraftSituationReport = (payload: ActionPayload): Promise<string> =>
  draftSituationReport(asUserJira, asUserConfluence, payload);
export const rovoListTurnaroundRisk = async (payload: ActionPayload): Promise<string> =>
  listTurnaroundRisk(asUserJira, await kvsConfig.lab(), payload, new Date());
export const rovoSummariseAgreement = async (payload: ActionPayload): Promise<string> =>
  summariseAgreement(asUserJira, await kvsConfig.lab(), payload, new Date());
export const rovoDraftQaReview = async (payload: ActionPayload): Promise<string> =>
  draftQaReview(asUserJira, asUserConfluence, await kvsConfig.lab(), payload);
export const rovoGetRequestContext = async (payload: ActionPayload): Promise<string> =>
  getRequestContext(asUserJira, await kvsConfig.services(), payload);
export const rovoSuggestReply = (payload: ActionPayload): Promise<string> => suggestReply(asUserJira, payload);

// A status change on a checklist sub-task writes its progress back to Firebase as the
// app, through the FIT-verified Remote.
export const onIssueUpdated = (event: IssueUpdatedEvent): Promise<InvocationError | void> =>
  writeBackChecklist(event, {
    jira: asAppJira,
    send: async (body) =>
      (
        await invokeRemote('tabibu', {
          path: '/atlassianRemote',
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        })
      ).status,
    now: () => new Date(),
    log,
    outbreakProjectKey: async () => (await kvsConfig.outbreak())?.projectKey,
  });
