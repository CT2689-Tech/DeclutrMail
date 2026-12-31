// Only fixed event types and timestamps leave Cloud Logging. Never print entries.
import { setTimeout as sleep } from 'node:timers/promises';
import { gcpSend } from './infra-observability.mjs';
export async function events(revision, since, kinds, send = gcpSend()) {
  if (!/^declutrmail-(worker|api)-[a-z0-9-]+$/.test(revision)) throw new Error('Invalid revision');
  const clauses = kinds.map((kind) => {
    if (!/^[a-z_.]+$/.test(kind)) throw new Error('Bad event');
    return 'jsonPayload.kind="' + kind + '"';
  });
  const pool = revision.startsWith('declutrmail-worker-pool-');
  let response;
  try {
    response = await send('https://logging.googleapis.com/v2/entries:list', 'POST', {
      resourceNames: ['projects/declutrmail-ai-prod'],
      filter:
        'resource.type="' +
        (pool ? 'cloud_run_worker_pool' : 'cloud_run_revision') +
        '" AND resource.labels.revision_name="' +
        revision +
        '" AND timestamp>="' +
        new Date(since).toISOString() +
        '" AND (' +
        clauses.join(' OR ') +
        ')',
      pageSize: 200,
      orderBy: 'timestamp asc',
    });
  } catch {
    throw Error('Unable to read release events');
  }
  if (response.nextPageToken) throw new Error('Incomplete runtime evidence');
  return (response.entries ?? []).map((e) => ({
    at: Date.parse(e.timestamp),
    instance: e.labels?.instanceId,
    kind: e.jsonPayload?.kind,
    mode: e.jsonPayload?.mode,
  }));
}

export function recoveryReady(records, mode) {
  if (!['verify', 'request'].includes(mode)) return false;
  const completed = records.filter(
    (e) => e.kind === 'billing.checkout_recovery.completed' && e.mode === mode,
  );
  if (!completed.length || records.some((e) => e.kind === 'billing.checkout_recovery.failed'))
    return false;
  const proofs =
    mode === 'verify'
      ? records.filter((e) => e.kind === 'billing.checkout_recovery.verified')
      : completed;
  return proofs.length >= 2 && proofs.at(-1).at - proofs[0].at >= 45000;
}

export async function waitForRecovery(revision, mode, read = events, pause = sleep) {
  const start = Date.now();
  for (let n = 0; n < 19; n++) {
    await pause(10000);
    const records = await read(revision, start, [
      'billing.checkout_recovery.completed',
      'billing.checkout_recovery.verified',
      'billing.checkout_recovery.failed',
    ]);
    if (recoveryReady(records, mode)) return;
  }
  throw new Error('No verified recurring recovery on the promoted API');
}

export async function waitForAcks(revision, since, read = events, pause = sleep, owner) {
  for (let n = 0; n < 17; n++) {
    const records = await read(revision, since, [
      'worker.checkout_recovery_ack',
      'worker.ownership_lost',
      'worker.shutdown',
      'worker.boot_failed',
      'worker.ownership_acquired',
    ]);
    const lastChange = records.findLastIndex((e) => e.kind !== 'worker.checkout_recovery_ack');
    const acks = records.slice(lastChange + 1);
    const expected = owner ?? acks[0]?.instance;
    if (
      expected &&
      acks.length >= 2 &&
      acks.every((e) => e.instance === expected) &&
      acks.at(-1).at - acks[0].at >= 45000
    )
      return;
    await pause(10000);
  }
  throw Error('Worker has not confirmed recurring recovery');
}

export async function waitForActive(revision, since, read = events, pause = sleep) {
  for (let n = 0; n < 36; n++) {
    const records = await read(revision, since, [
      'worker.ownership_acquired',
      'worker.active',
      'worker.ownership_lost',
      'worker.boot_failed',
      'worker.shutdown',
    ]);
    const acquired = records.findLastIndex((e) => e.kind === 'worker.ownership_acquired');
    if (
      acquired >= 0 &&
      records.at(-1)?.kind === 'worker.active' &&
      acquired === records.length - 2 &&
      records[acquired].instance &&
      records[acquired].instance === records.at(-1).instance
    )
      return records[acquired].instance;
    await pause(5000);
  }
  throw new Error('Worker has not established ownership and a successful heartbeat');
}
