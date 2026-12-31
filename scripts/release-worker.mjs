import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { events, waitForActive, waitForAcks } from './executor-rollout.mjs';
const service = 'declutrmail-worker';
const scope = ['--project=declutrmail-ai-prod', '--region=us-west1', '--quiet'];
const legacy = 'declutrmail-worker-00350-g7c';
const cli = (args) =>
  execFileSync('gcloud', ['run', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 480000,
  });
export function guarded(rev) {
  const entries = rev.spec?.containers?.[0]?.env ?? [];
  return (
    [
      ['WORKER_OWNERSHIP', 'required'],
      ['CHECKOUT_RECOVERY_TRIGGER', 'true'],
    ].every(([name, value]) => entries.some((e) => e.name === name && e.value === value)) &&
    !entries.some((e) => e.name === 'WORKER_ADMISSION_HELD')
  );
}
export async function releaseWorker(
  args,
  run = cli,
  read = events,
  active = waitForActive,
  pause = sleep,
  verifyAcks = waitForAcks,
) {
  const describe = () =>
    JSON.parse(run(['services', 'describe', service, ...scope, '--format=json(status)'])).status;
  const current = () => {
    const t = describe().traffic;
    if (
      t?.length !== 1 ||
      t[0].percent !== 100 ||
      t[0].tag ||
      !/^declutrmail-worker-[a-z0-9-]+$/.test(t[0].revisionName)
    )
      throw Error('Unknown worker assignment');
    return t[0].revisionName;
  };
  const revision = (name) =>
    JSON.parse(run(['revisions', 'describe', name, ...scope, '--format=json(spec.containers)']));
  const route = (name) =>
    run(['services', 'update-traffic', service, ...scope, '--to-revisions=' + name + '=100']);
  const previous = current();
  const previousEnv = revision(previous).spec.containers[0].env;
  const resumed =
    previousEnv.some((e) => e.name === 'WORKER_ADMISSION_HELD' && e.value === 'true') &&
    previousEnv.some((e) => e.name === 'WORKER_LEGACY_DRAIN' && e.value === legacy);
  const adoption = previous === legacy || resumed;
  if (!adoption && !guarded(revision(previous)))
    throw Error('Unguarded worker requires a separate handoff');
  const start = Date.now();
  async function proveDrain(since, instance) {
    if (!Number.isFinite(since) || since > start || start - since > 86400000 || !instance)
      throw Error('Unverified hold');
    await pause(12000);
    const signals = await read(legacy, since, [
      'worker.shutdown',
      'worker.listening',
      'worker.health_listening',
      'ops.collection',
    ]);
    if (
      !signals.every((e) => e.instance === instance) ||
      signals.filter((e) => e.kind === 'worker.shutdown').length !== 1 ||
      signals.at(-1)?.kind !== 'worker.shutdown'
    )
      throw Error('Legacy drain uncertain');
  }
  if (resumed) {
    const since = Number(previousEnv.find((e) => e.name === 'WORKER_HOLD_AT')?.value);
    const activity = await read(legacy, since - 660000, ['ops.collection']);
    if (new Set(activity.map((e) => e.instance)).size !== 1) throw Error('Ambiguous legacy owner');
    await proveDrain(since, activity[0]?.instance);
    if (current() !== previous) throw Error('Hold changed');
  } else if (adoption) {
    // The one pre-lock revision cannot participate in database arbitration.
    // Replace it with a no-consumer revision first, then require its shutdown
    // and wait past the platform termination grace before enabling admission.
    const activity = await read(previous, start - 660000, ['ops.collection']);
    const instances = new Set(activity.map((e) => e.instance));
    const instance = activity.at(-1)?.instance;
    if (instances.size !== 1 || !instance) throw Error('Cannot identify one active legacy process');
    try {
      run([
        'services',
        'update',
        service,
        ...scope,
        '--update-env-vars=WORKER_ADMISSION_HELD=true,WORKER_LEGACY_DRAIN=' +
          legacy +
          ',WORKER_HOLD_AT=' +
          start,
      ]);
      const held = describe().latestReadyRevisionName;
      if (
        held === previous ||
        !revision(held).spec.containers[0].env.some(
          (e) => e.name === 'WORKER_ADMISSION_HELD' && e.value === 'true',
        )
      )
        throw Error('Hold not confirmed');
      if (current() !== held) route(held);
      if (current() !== held) throw Error('Hold not serving');
      for (let i = 0; i < 24; i++) {
        const signals = await read(previous, start, ['worker.shutdown']);
        if (signals.length === 1 && signals[0].instance === instance) break;
        if (i === 23 || signals.length > 1) throw Error('Legacy shutdown unconfirmed');
        await pause(2500);
      }
      await proveDrain(start, instance);
      if (current() !== held) throw Error('Legacy assignment changed');
    } catch (error) {
      if (current() !== previous) route(previous);
      if (current() !== previous) throw Error('Legacy restore unconfirmed', { cause: error });
      throw error;
    }
  }
  try {
    run(['deploy', service, ...args]);
    const next = describe().latestCreatedRevisionName;
    if (!next || next === previous || !guarded(revision(next)))
      throw Error('Missing ownership contract');
    if (current() !== next) route(next);
    if (current() !== next) throw Error('Worker not serving');
    await active(next, start);
    if (!adoption) {
      const scope = ['--region=us-central1', '--project=declutrmail-ai-prod'];
      const traffic = JSON.parse(
        run(['services', 'describe', 'declutrmail-api', ...scope, '--format=json(status.traffic)']),
      ).status.traffic;
      if (traffic.length !== 1 || traffic[0].percent !== 100) throw Error('API route unknown');
      const api = JSON.parse(
        run([
          'revisions',
          'describe',
          traffic[0].revisionName,
          ...scope,
          '--format=json(spec.containers)',
        ]),
      );
      if (
        api.spec.containers[0].env.some(
          (e) => e.name === 'CHECKOUT_RECOVERY_MODE' && e.value === 'request',
        )
      )
        await verifyAcks(next, start);
    }
    if (current() !== next) throw Error('Worker changed during activation');
    console.log('Verified worker ownership and heartbeat', next);
  } catch (error) {
    // An unguarded rollback could consume alongside a late candidate.
    if (!adoption) {
      const when = Date.now();
      if (current() !== previous) {
        route(previous);
        await active(previous, when);
      }
    } else
      console.error(
        '::error::Initial adoption failed. If held, rerun guarded adoption. Never route to an unguarded consumer.',
      );
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv.slice(2);
  try {
    if (cmd.slice(0, 4).join(' ') !== 'gcloud run deploy declutrmail-worker') throw Error();
    await releaseWorker(cmd.slice(4));
  } catch {
    console.error(
      '::error::Worker handoff unverified. Check routing, ownership, and heartbeat before API release.',
    );
    process.exitCode = 1;
  }
}
