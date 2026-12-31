import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { appendFileSync } from 'node:fs';
import { gcpSend } from './infra-observability.mjs';
import { events, waitForActive, waitForAcks } from './executor-rollout.mjs';

const project = 'declutrmail-ai-prod';
const root = 'https://run.googleapis.com/v2/projects/' + project + '/locations/us-west1';
const service = 'declutrmail-worker';
const pool = service + '-pool';
const services = root + '/services/' + service;
const pools = root + '/workerPools/' + pool;
const account = 'declutrmail-api@declutrmail-ai-prod.iam.gserviceaccount.com';
const latest = [{ type: 'INSTANCE_SPLIT_ALLOCATION_TYPE_LATEST', percent: 100 }];
const manual = (n) => ({ scalingMode: 'MANUAL', manualInstanceCount: n });
const check = (cond, message) => {
  if (!cond) throw Error(message);
};
const value = (c, key) => c.env?.find((e) => e.name === key)?.value;
function verifyContainer(c) {
  for (const [probe, period, failures] of [
    [c?.startupProbe, 10, 24],
    [c?.livenessProbe, 30, 3],
  ]) {
    check(
      probe?.httpGet?.path === '/' &&
        probe.httpGet.port === 8080 &&
        probe.periodSeconds === period &&
        probe.failureThreshold === failures &&
        probe.timeoutSeconds === 5,
      'Invalid worker health probe',
    );
  }
  check(
    c?.command?.join(' ') === 'node' &&
      c.args?.join(' ') === 'src/worker.ts' &&
      c.resources?.limits?.cpu === '1' &&
      c.resources.limits.memory === '1Gi' &&
      value(c, 'NODE_ENV') === 'production' &&
      value(c, 'WORKER_OWNERSHIP') === 'required' &&
      value(c, 'CHECKOUT_RECOVERY_TRIGGER') === 'true' &&
      value(c, 'UNSUB_SEND_ENABLED') === 'true' &&
      !c.env.some((e) =>
        [
          'WORKER_ADMISSION_HELD',
          'EMAIL_RUNTIME_LEASE_ENABLED',
          'BILLING_UPGRADE_REFUND_RESTORE_ENABLED',
        ].includes(e.name),
      ),
    'Worker contract mismatch',
  );
}
export function definition(args, env = process.env) {
  const [target, ...flags] = args;
  const flag = (name) => {
    const options = flags.filter((a) => a.startsWith('--' + name + '='));
    check(options.length === 1, 'Incomplete pool manifest');
    return options[0].slice(name.length + 3);
  };
  check(
    target === pool &&
      flags.length === 7 &&
      flag('instances') === '1' &&
      flag('cpu') === '1' &&
      flag('memory') === '1Gi' &&
      flag('service-account') === account,
    'Invalid pool scope',
  );
  const image = flag('image');
  check(
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA) &&
      image.startsWith('us-central1-docker.pkg.dev/' + project + '/declutrmail/api@') &&
      /^sha256:[0-9a-f]{64}$/.test(image.split('@').at(1)) &&
      image.split('@').length === 2,
    'Invalid image',
  );
  const plain = flag('set-env-vars');
  check(plain.startsWith('^|^'), 'Unexpected delimiter');
  const entries = plain
    .slice(3)
    .split('|')
    .map((pair) => {
      const i = pair.indexOf('=');
      check(i > 0, 'Expected a value');
      return { name: pair.slice(0, i), value: pair.slice(i + 1) };
    });
  for (const pair of flag('set-secrets').split(',')) {
    const m = /^([A-Z_0-9]+)=([a-z0-9-]+):latest$/.exec(pair);
    check(m, 'Invalid secret reference');
    entries.push({
      name: m[1],
      valueSource: { secretKeyRef: { secret: m[2], version: 'latest' } },
    });
  }
  check(
    new Set(entries.map((e) => e.name)).size === entries.length &&
      entries.every((e) => /^[A-Z][A-Z0-9_]+$/.test(e.name)),
    'Invalid environment',
  );
  const probe = (periodSeconds, failureThreshold) => ({
    httpGet: { port: 8080, path: '/' },
    periodSeconds,
    failureThreshold,
    timeoutSeconds: 5,
  });
  const c = {
    image,
    command: ['node'],
    args: ['src/worker.ts'],
    env: entries,
    resources: { limits: { cpu: '1', memory: '1Gi' } },
    startupProbe: probe(10, 24),
    livenessProbe: probe(30, 3),
  };
  verifyContainer(c);
  check(
    value(c, 'SENTRY_RELEASE') === env.GITHUB_SHA &&
      value(c, 'BILLING_APP_NOTICES_ENABLED') === env.BILLING_APP_NOTICES_ENABLED &&
      value(c, 'BILLING_APP_NOTICES_START_AT') === env.BILLING_APP_NOTICES_START_AT,
    'Notice contract mismatch',
  );
  return {
    scaling: manual(1),
    instanceSplits: latest,
    template: {
      labels: {
        handoff: env.GITHUB_RUN_ID
          ? 'run-' + env.GITHUB_RUN_ID + '-' + env.GITHUB_RUN_ATTEMPT
          : randomUUID(),
      },
      serviceAccount: account,
      containers: [c],
    },
  };
}
const settled = (r) =>
  r?.generation &&
  r.generation === r.observedGeneration &&
  !r.reconciling &&
  r.terminalCondition?.state === 'CONDITION_SUCCEEDED';
export function allocation(resource) {
  const t = resource?.instanceSplitStatuses;
  const revision = t?.[0]?.revision?.split('/').at(-1);
  check(
    settled(resource) &&
      resource.scaling?.scalingMode === 'MANUAL' &&
      resource.scaling.manualInstanceCount === 1 &&
      t?.length === 1 &&
      t[0].percent === 100 &&
      /^declutrmail-worker-pool-[a-z0-9-]+$/.test(revision),
    'Invalid pool allocation',
  );
  return revision;
}
export function serviceState(s) {
  const t = s?.trafficStatuses;
  check(
    settled(s) &&
      t?.length === 1 &&
      t[0].percent === 100 &&
      !t[0].tag &&
      /^declutrmail-worker-\d{5}-[a-z0-9]+$/.test(t[0].revision),
    'Unknown service assignment',
  );
  const stopped = s.scaling?.scalingMode === 'MANUAL' && s.scaling.manualInstanceCount === 0;
  check(
    stopped || (s.scaling?.scalingMode === 'AUTOMATIC' && s.scaling.minInstanceCount === 1),
    'Unexpected service scaling',
  );
  return { stopped, revision: t[0].revision };
}
async function readPool(send) {
  try {
    return await send(pools);
  } catch (err) {
    if (/HTTP 404\b/.test(err.message)) return null;
    throw err;
  }
}
async function wait(send, op) {
  for (let i = 0; i < 90; i++) {
    if (op.error) throw Error('Cloud Run update failed');
    if (op.done) return;
    check(
      /^projects\/[a-z0-9-]+\/locations\/us-west1\/operations\/[a-zA-Z0-9_-]+$/.test(op.name),
      'Unknown operation',
    );
    await sleep(3000);
    op = await send('https://run.googleapis.com/v2/' + op.name);
  }
  throw Error('Cloud Run update timeout');
}
async function patch(send, url, current, changes) {
  check(current?.etag, 'Missing version');
  await wait(
    send,
    await send(url + '?updateMask=' + Object.keys(changes).join(','), 'PATCH', {
      etag: current.etag,
      ...changes,
    }),
  );
}
export async function inspect(send = gcpSend()) {
  const s = await send(services);
  const state = serviceState(s);
  const rev = await send(services + '/revisions/' + state.revision);
  check(rev.serviceAccount === account && rev.containers?.length === 1, 'Invalid service identity');
  verifyContainer(rev.containers[0]);
  const p = await readPool(send);
  if (!state.stopped) {
    check(!p || (settled(p) && p.scaling?.manualInstanceCount === 0), 'Both executors enabled');
    return { s, p, state, old: rev };
  }
  const revision = allocation(p);
  const old = await send(pools + '/revisions/' + revision);
  check(old.serviceAccount === account && old.containers?.length === 1, 'Invalid pool identity');
  verifyContainer(old.containers[0]);
  return { s, p, state, old, revision };
}
export function sameBindings(before, after) {
  const names = (c) =>
    c.env
      .map((e) => [
        e.name,
        e.valueSource?.secretKeyRef?.secret?.split('/').at(-1),
        e.valueSource?.secretKeyRef?.version,
      ])
      .sort();
  check(
    JSON.stringify(names(before)) === JSON.stringify(names(after)),
    'New worker bindings require review',
  );
}
export async function releasePool(
  model,
  {
    send = gcpSend(),
    read = events,
    active = waitForActive,
    acks = waitForAcks,
    pause = sleep,
  } = {},
) {
  const { s, p, state, old, revision } = await inspect(send);
  // Persist the prior assignment in the revision so a killed runner can be recovered.
  model = structuredClone(model);
  Object.assign(model.template.labels, {
    prior: revision ?? state.revision,
    servicegen: s.generation,
    serviceuid: s.uid,
    poolgen: String(Number(p?.generation ?? 0) + 1),
    servicemax: String(s.scaling.maxInstanceCount ?? 10),
  });
  const container = model.template.containers[0];
  sameBindings(old.containers[0], container);
  const start = Date.now();
  const prior = revision ?? state.revision;
  const proof = await read(prior, start - 300000, ['worker.checkout_recovery_ack']);
  check(proof.length > 0, 'Current owner has no recent recovery');
  let changed = false;
  const own = (r) =>
    r?.template?.labels?.handoff === model.template.labels.handoff &&
    String(r.generation) === String(Number(p?.generation ?? 0) + 1);
  const checkService = async () => {
    const now = await send(services);
    check(now.uid === s.uid && now.etag === s.etag, 'Service changed');
  };
  try {
    if (p) await patch(send, pools, p, model);
    else await wait(send, await send(root + '/workerPools?workerPoolId=' + pool, 'POST', model));
    const live = await send(pools);
    check(own(live), 'Concurrent pool change');
    const next = allocation(live);
    check(
      next === live.latestReadyRevision?.split('/').at(-1) &&
        next === live.latestCreatedRevision?.split('/').at(-1),
      'Incorrect pool split',
    );
    const candidate = await send(pools + '/revisions/' + next);
    const c = candidate.containers?.[0];
    check(
      candidate.labels?.handoff === model.template.labels.handoff &&
        next !== revision &&
        c?.image === container.image,
      'Image or rollout mismatch',
    );
    verifyContainer(c);
    sameBindings(container, c);
    for (const entry of container.env)
      if (!entry.valueSource)
        check(value(c, entry.name) === entry.value, 'Unexpected runtime variable');
    check(
      candidate.serviceAccount === account && candidate.containers.length === 1,
      'Service identity changed',
    );
    await checkService();
    if (!state.stopped) {
      // The waiting pool has already proved lock contention, fresh heartbeat
      // and database access. Its owner cannot start until service shutdown.
      for (let i = 0; i < 12; i++) {
        const records = await read(next, start, [
          'worker.standby',
          'worker.active',
          'worker.shutdown',
          'worker.ownership_lost',
          'worker.boot_failed',
          'worker.ownership_acquired',
        ]);
        if (
          records.at(-1)?.instance &&
          records.at(-1).kind === 'worker.standby' &&
          Date.now() - records.at(-1).at < 15000
        )
          break;
        check(i < 11, 'Standby unverified');
        await pause(3000);
      }
      const beforeStop = await send(pools);
      check(own(beforeStop) && allocation(beforeStop) === next, 'Pool changed before cutover');
      changed = true;
      await patch(send, services, s, { scaling: manual(0) });
      check(serviceState(await send(services)).stopped, 'Service still enabled');
    }
    const owner = await active(next, start);
    await acks(next, start, read, pause, owner);
    const after = await inspect(send);
    check(after.revision === next, 'Pool assignment drift');
    return next;
  } catch (error) {
    console.error('Pool verification failed. Checking prior executor for rollback.');
    const current = await readPool(send);
    if (!current || !own(current)) throw error;
    if (revision) {
      await checkService();
      if (!settled(current) || current.latestCreatedRevision?.split('/').at(-1) !== revision) {
        await patch(send, pools, current, {
          instanceSplits: [
            { type: 'INSTANCE_SPLIT_ALLOCATION_TYPE_REVISION', revision, percent: 100 },
          ],
        });
      }
    } else {
      // Start the standby before retiring a possibly active pool. Both use
      // the same lock and have the recovery trigger.
      const serviceNow = await send(services);
      if (changed && serviceNow.scaling?.scalingMode === 'MANUAL') {
        check(
          serviceNow.uid === s.uid &&
            Number(serviceNow.generation) === Number(s.generation) + 1 &&
            serviceNow.trafficStatuses?.[0]?.revision === prior,
          'Refusing to overwrite external changes',
        );
        await patch(send, services, serviceNow, { scaling: s.scaling });
      }
      const restored = serviceState(await send(services));
      check(!restored.stopped && restored.revision === prior, 'Original service not restored');
      if (current.scaling?.manualInstanceCount !== 0)
        await patch(send, pools, current, { scaling: manual(0) });
    }
    const restored = await inspect(send);
    check((restored.revision ?? restored.state.revision) === prior, 'Rollback drift');
    await acks(prior, Date.now());
    throw error;
  }
}
// Run after a cancellation, or manually with the failed workflow run and attempt.
// Reconcile only that exact generation. A later release or rollback takes precedence.
export async function recover(id, send = gcpSend(), acks = waitForAcks, pause = sleep) {
  check(/^run-\d+-\d+$/.test(id), 'Invalid workflow id');
  let p, s;
  for (let n = 0; n < 60; n++) {
    p = await readPool(send);
    if (!p || p.template?.labels?.handoff !== id) return false;
    s = await send(services);
    if (!p.reconciling && !s.reconciling) break;
    await pause(3000);
  }
  const l = p.template.labels;
  if (p.generation !== l.poolgen) return false;
  check(!p.reconciling && !s.reconciling && s.uid === l.serviceuid, 'Concurrent release');
  const state = serviceState(s);
  const before = Number(l.servicegen);
  if (l.prior?.startsWith(pool + '-')) {
    check(
      /^declutrmail-worker-pool-\d{5}-[a-z0-9]+$/.test(l.prior) &&
        state.stopped &&
        before === Number(s.generation),
      'Concurrent pool change',
    );
    const old = await send(pools + '/revisions/' + l.prior);
    check(old.serviceAccount === account, 'Invalid prior identity');
    verifyContainer(old.containers?.[0]);
    await patch(send, pools, p, {
      instanceSplits: [
        { type: 'INSTANCE_SPLIT_ALLOCATION_TYPE_REVISION', revision: l.prior, percent: 100 },
      ],
    });
  } else {
    check(
      state.revision === l.prior &&
        l.servicemax === '10' &&
        (state.stopped
          ? Number(s.generation) === before + 1
          : [before, before + 2].includes(Number(s.generation))),
      'Unexpected service version',
    );
    const old = await send(services + '/revisions/' + l.prior);
    check(old.serviceAccount === account, 'Invalid original identity');
    verifyContainer(old.containers?.[0]);
    if (state.stopped)
      await patch(send, services, s, {
        scaling: { scalingMode: 'AUTOMATIC', minInstanceCount: 1, maxInstanceCount: 10 },
      });
    const live = serviceState(await send(services));
    check(!live.stopped && live.revision === l.prior, 'Legacy restore failed');
    await patch(send, pools, p, { scaling: manual(0) });
  }
  const restored = await inspect(send);
  check((restored.revision ?? restored.state.revision) === l.prior, 'Unverified recovery');
  await acks(l.prior, Date.now());
  return true;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === '--snapshot') {
      const { revision, old } = await inspect();
      check(revision, 'No assigned pool');
      const container = old.containers[0];
      const split = [{ revisionName: revision, percent: 100 }];
      console.log(
        JSON.stringify({
          service: pool,
          instance_splits: split,
          traffic: { status: { traffic: split } },
          latest_revision: [
            {
              metadata: { name: revision, creationTimestamp: old.createTime },
              spec: { containers: [{ image: container.image }] },
              status: {
                conditions: [
                  {
                    status: old.conditions?.some(
                      (c) => c.type === 'Ready' && c.state === 'CONDITION_SUCCEEDED',
                    )
                      ? 'True'
                      : 'Unknown',
                  },
                ],
              },
            },
          ],
          env_var_names: {
            spec: {
              template: {
                spec: { containers: [{ env: container.env.map(({ name }) => ({ name })) }] },
              },
            },
          },
        }),
      );
    } else if (process.argv[2]?.startsWith('--recover=')) {
      console.log(
        (await recover(process.argv[2].slice(10)))
          ? 'Prior owner restored'
          : 'No matching pending rollout',
      );
    } else {
      const next = await releasePool(definition(process.argv.slice(2)));
      appendFileSync(process.env.GITHUB_ENV, 'VERIFIED_WORKER_REVISION=' + next + '\n');
      console.log('Pool ownership, heartbeat, recovery and notice contract verified', next);
    }
  } catch (err) {
    const status = /HTTP ([45]\d\d)\b/.exec(err.message)?.[1];
    if (status) console.error('Cloud Run HTTP ' + status);
    console.error(
      '::error::Worker pool handoff unverified. Inspect serving state and recovery before releasing API.',
    );
    process.exitCode = 1;
  }
}
