import { events } from '../../scripts/executor-rollout.mjs';
const project = 'declutrmail-ai-prod';
export async function workerPreflight(send, revision, log) {
  const now = Date.now();
  const since = new Date(now - 600000).toISOString();
  let ok = true;
  async function check(name, fn) {
    try {
      await fn();
      log(name + ' OK');
    } catch (error) {
      const status = /HTTP ([45]\d\d)\b/.exec(error.message)?.[1];
      log('::error::' + name + ' unavailable' + (status ? ' HTTP ' + status : ''));
      ok = false;
    }
  }
  await check('monitoring.timeSeries.list', async () => {
    const params = new URLSearchParams({
      filter:
        'metric.type="run.googleapis.com/container/instance_count" AND resource.type="cloud_run_worker_pool" AND resource.labels.worker_pool_name="declutrmail-worker-pool" AND resource.labels.location="us-west1"',
      'interval.startTime': since,
      'interval.endTime': new Date(now).toISOString(),
      pageSize: '500',
    });
    const response = await send(
      'https://monitoring.googleapis.com/v3/projects/' + project + '/timeSeries?' + params,
    );
    if (response.nextPageToken || !revision) throw new Error('Invalid scope');
    const active = new Set();
    const totals = new Map();
    for (const series of response.timeSeries ?? []) {
      for (const p of series.points ?? []) {
        const at = Date.parse(p.interval?.endTime);
        const n = p.value?.int64Value ?? p.value?.doubleValue;
        if (!Number.isFinite(at) || at > Date.now() || !/^[01]$/.test(String(n)))
          throw new Error('Invalid worker count');
        if (at < now - 300000) continue;
        const total = (totals.get(at) ?? 0) + Number(n);
        if (total > 1) throw new Error('Multiple workers');
        totals.set(at, total);
        if (Number(n) === 1) active.add(series.resource?.labels?.revision_name);
      }
    }
    if (active.size !== 1 || !active.has(revision) || totals.get(Math.max(...totals.keys())) !== 1)
      throw new Error('Unconfirmed active revision');
  });
  await check('logging.logEntries.list', async () => {
    const records = await events(revision, now - 300000, ['worker.checkout_recovery_ack'], send);
    if (records.length < 2 || records.at(-1).at - records[0].at < 45000)
      throw Error('Missing recovery evidence');
  });
  return ok;
}
