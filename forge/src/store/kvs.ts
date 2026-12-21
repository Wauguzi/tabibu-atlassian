import { kvs } from '@forge/kvs';

import type { IssueIndex, LabConfig } from '../jira/lab';
import type { IncidentIndex, OutbreakConfig } from '../jira/outbreak';
import type { RequestIndex, ServicesConfig } from '../jira/services';

const PAIRING_SECRET = 'pairing';
// Long enough to cover the sender's retries; a stuck claim frees itself after PENDING_MINUTES.
const DONE_DAYS = 7;
const PENDING_MINUTES = 2;

export type Claim = 'claimed' | 'done' | 'busy';

export interface EventLedger {
  /** `claimed` means this caller applies the event; `done` and `busy` mean someone else did or is. */
  claim(eventId: string): Promise<Claim>;
  complete(eventId: string): Promise<void>;
  release(eventId: string): Promise<void>;
}

export interface SecretStore {
  pairingSecret(): Promise<string | undefined>;
  setPairingSecret(secret: string): Promise<void>;
}

const keyOf = (eventId: string): string => `evt:${eventId}`;

export const kvsLedger: EventLedger = {
  async claim(eventId) {
    const key = keyOf(eventId);
    try {
      await kvs.set(key, 'pending', {
        keyPolicy: 'FAIL_IF_EXISTS',
        ttl: { value: PENDING_MINUTES, unit: 'MINUTES' },
      });
      return 'claimed';
    } catch (error) {
      // The platform documents no code for "exists", so the key itself decides.
      const current = await kvs.get<string>(key);
      if (current === 'done') return 'done';
      if (current === 'pending') return 'busy';
      throw error;
    }
  },
  async complete(eventId) {
    await kvs.set(keyOf(eventId), 'done', { ttl: { value: DONE_DAYS, unit: 'DAYS' } });
  },
  async release(eventId) {
    await kvs.delete(keyOf(eventId));
  },
};

const lockKeyOf = (subject: string): string => `lock:${subject}`;

// Two events for one subject must not apply at once: both could pass the
// stale check on the same stored state and the older could win. The TTL is
// the claim's, so a caller that dies holding the lock frees it itself.
export async function lockSubject(subject: string): Promise<boolean> {
  const key = lockKeyOf(subject);
  try {
    await kvs.set(key, 'held', {
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { value: PENDING_MINUTES, unit: 'MINUTES' },
    });
    return true;
  } catch (error) {
    // The platform documents no code for "exists", so the key itself decides.
    if ((await kvs.get<string>(key)) !== undefined) return false;
    throw error;
  }
}

export async function unlockSubject(subject: string): Promise<void> {
  await kvs.delete(lockKeyOf(subject));
}

export const kvsSecrets: SecretStore = {
  pairingSecret: () => kvs.getSecret<string>(PAIRING_SECRET),
  setPairingSecret: (secret) => kvs.setSecret(PAIRING_SECRET, secret),
};

// Jira's search index lags, so each ref's issue key is kept here the moment it is created.
const issueKey = (type: string, ref: string): string => `issue:${type}:${ref}`;

export const kvsIssueIndex: IssueIndex = {
  get: (ref, type) => kvs.get<string>(issueKey(type, ref)),
  set: (ref, type, key) => kvs.set(issueKey(type, ref), key),
};

export const kvsRequestIndex: RequestIndex = {
  get: (ref, type) => kvs.get<string>(issueKey(type, ref)),
  set: (ref, type, key) => kvs.set(issueKey(type, ref), key),
};

export const kvsIncidentIndex: IncidentIndex = {
  get: (ref, type) => kvs.get<string>(issueKey(type, ref)),
  set: (ref, type, key) => kvs.set(issueKey(type, ref), key),
};

/** Written by Set up; until then there is no project to mirror into. */
export const kvsConfig = {
  lab: () => kvs.get<LabConfig>('config:lab'),
  setLab: (cfg: LabConfig) => kvs.set('config:lab', cfg),
  outbreak: () => kvs.get<OutbreakConfig>('config:outbreak'),
  setOutbreak: (cfg: OutbreakConfig) => kvs.set('config:outbreak', cfg),
  services: () => kvs.get<ServicesConfig>('config:services'),
  setServices: (cfg: ServicesConfig) => kvs.set('config:services', cfg),
};
