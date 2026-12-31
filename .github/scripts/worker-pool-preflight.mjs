// Manual readback only. No pool mutation, service scaling or job consumption.
// Validate the held bootstrap separately from an eventual live worker handoff.
const project = 'declutrmail-ai-prod';
const base = 'projects/' + project + '/locations/us-west1';
const run = 'https://run.googleapis.com/v2/' + base;
const service = 'declutrmail-worker';
const pool = service + '-pool';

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
        'metric.type="run.googleapis.com/container/instance_count" AND resource.type="cloud_run_revision" AND resource.labels.service_name="declutrmail-worker" AND resource.labels.location="us-west1"',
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
    await send('https://logging.googleapis.com/v2/entries:list', 'POST', {
      resourceNames: ['projects/' + project],
      filter:
        'resource.type="cloud_run_worker_pool" AND resource.labels.worker_pool_name="declutrmail-worker-pool" AND jsonPayload.kind="worker.listening" AND timestamp>="' +
        since +
        '"',
      pageSize: 1,
    });
  });
  await check('Worker pool template dry run (no runtime health check)', async () => {
    if (!/^declutrmail-worker-[a-z0-9-]+$/.test(revision)) throw new Error('No resolved worker');
    const path = '/services/' + service + '/revisions/' + revision;
    const live = await send(run + path);
    const image = live.containers?.[0]?.image;
    if (
      live.name !== base + path ||
      !/^us-central1-docker\.pkg\.dev\/declutrmail-ai-prod\/declutrmail\/api@sha256:[a-f0-9]{64}$/.test(
        image,
      )
    )
      throw new Error('Expected immutable image');
    // Never forward environment variables or secret bindings from the production revision.
    const op = await send(
      run + '/workerPools?workerPoolId=' + pool + '&validateOnly=true',
      'POST',
      {
        scaling: { manualInstanceCount: 0 },
        template: {
          serviceAccount: 'declutrmail-api@declutrmail-ai-prod.iam.gserviceaccount.com',
          containers: [
            {
              image,
              command: ['node'],
              args: ['src/worker.ts'],
              env: [
                { name: 'WORKER_ADMISSION_HELD', value: 'true' },
                {
                  name: 'NODE_OPTIONS',
                  value: '--enable-source-maps --import @swc-node/register/esm-register',
                },
              ],
              resources: { limits: { cpu: '1', memory: '1Gi' } },
              startupProbe: {
                httpGet: { path: '/', port: 8080 },
                periodSeconds: 10,
                timeoutSeconds: 5,
                failureThreshold: 24,
              },
              livenessProbe: {
                httpGet: { path: '/', port: 8080 },
                periodSeconds: 30,
                timeoutSeconds: 5,
                failureThreshold: 3,
              },
            },
          ],
        },
      },
    );
    // validateOnly returns a normalized template in metadata. Its operation
    // is not persisted and cannot be polled for a Ready deployment.
    const model = op?.done ? op.response : op?.metadata;
    const container = model?.template?.containers?.[0];
    const held = container?.env?.filter((e) => e.name === 'WORKER_ADMISSION_HELD');
    if (
      op?.error ||
      model?.['@type'] !== 'type.googleapis.com/google.cloud.run.v2.WorkerPool' ||
      model.name !== base + '/workerPools/' + pool ||
      !['CONDITION_PENDING', 'CONDITION_SUCCEEDED'].includes(model.terminalCondition?.state) ||
      model.scaling?.scalingMode !== 'MANUAL' ||
      model.scaling.manualInstanceCount !== 0 ||
      model.template?.serviceAccount !==
        'declutrmail-api@declutrmail-ai-prod.iam.gserviceaccount.com' ||
      model.template.containers?.length !== 1 ||
      container?.image !== image ||
      container.resources?.limits?.cpu !== '1' ||
      container.resources.limits.memory !== '1Gi' ||
      container.startupProbe?.httpGet?.port !== 8080 ||
      container.livenessProbe?.httpGet?.port !== 8080 ||
      held?.length !== 1 ||
      held[0].value !== 'true'
    )
      throw new Error('Validation not confirmed');
  });
  return ok;
}
