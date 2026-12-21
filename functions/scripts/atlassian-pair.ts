#!/usr/bin/env npx ts-node
/**
 * Pairs this Firebase project with one Atlassian site: stores the web trigger URL, the site's cloud
 * id and the pairing secret that Connect Tabibu showed, in a collection no client can read. The secret arrives on
 * stdin and is never printed. `--unpair` stops sending to the site.
 *
 *   make atlassian-pair CONFIRM=<project> SITE=<name> URL=<web trigger URL> CLOUD=<cloud id>
 *     (asks for the secret)
 *   make atlassian-unpair CONFIRM=<project> SITE=<name>
 */
import { getApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { INSTALLATIONS } from '../src/atlassian-publish';
import { PROJECT } from '../src/seed';

const UNPAIR = process.argv.includes('--unpair');
const [site = '', url = '', cloudId = ''] = process.argv.slice(2).filter((a) => !a.startsWith('--'));

// Forge web trigger URLs live on Atlassian's hosts; refuse anything else so a typo cannot send
// events somewhere new.
function isWebTrigger(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /(^|\.)(atlassian\.app|atlassian-dev\.net|atlassian\.net|atlassian\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

async function readSecret(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main(): Promise<void> {
  if (!/^[a-z0-9-]{2,40}$/.test(site)) throw new Error('SITE is a short name, e.g. demo');
  const onEmulator = process.env.FIRESTORE_EMULATOR_HOST !== undefined;
  if (onEmulator && process.env.SEED_CONFIRM !== undefined) {
    throw new Error('CONFIRM is for the live project; unset it when FIRESTORE_EMULATOR_HOST is set.');
  }
  if (!onEmulator && process.env.SEED_CONFIRM !== PROJECT) {
    throw new Error(`Writing the live project needs CONFIRM=${PROJECT}.`);
  }
  try {
    getApp();
  } catch {
    initializeApp({ projectId: onEmulator ? 'demo-tabibu' : PROJECT });
  }
  const ref = getFirestore().collection(INSTALLATIONS).doc(site);
  const at = new Date().toISOString();

  const target = onEmulator ? `emulator ${process.env.FIRESTORE_EMULATOR_HOST}` : `project ${PROJECT}`;
  if (UNPAIR) {
    await ref.set({ active: false, lastUpdatedAt: at }, { merge: true });
    console.log(`Unpaired ${site} in ${target}.`);
    return;
  }
  if (!isWebTrigger(url)) throw new Error('URL is not a Forge web trigger URL on an Atlassian host');
  // Write-backs are matched to this site by the cloud id in Forge's token.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cloudId)) {
    throw new Error('CLOUD is the site cloud id Connect Tabibu showed');
  }
  const secret = await readSecret();
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error('The secret is not the 43-character one Connect Tabibu showed');
  await ref.set({ active: true, webTriggerUrl: url, cloudId, secret, pairedAt: at, lastUpdatedAt: at });
  console.log(`Paired ${site} in ${target}. Events now go to it.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
