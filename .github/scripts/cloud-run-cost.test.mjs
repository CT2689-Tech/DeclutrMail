import assert from 'node:assert/strict';
import test from 'node:test';
import { checkService, analyze, sql, audit } from './cloud-run-cost.mjs';

const ready = {
  generation: '3',
  observedGeneration: '3',
  terminalCondition: { state: 'CONDITION_SUCCEEDED' },
  trafficStatuses: [{ revision: 'declutrmail-api-123', percent: 100 }],
};
test('retained targets are caught even with 100% traffic on the current revision', () => {
  checkService(ready, 'api');
  for (const extra of [{ tag: 'old' }, { revision: 'old', percent: 0 }, { revision: 'old' }])
    assert.throws(() =>
      checkService({ ...ready, trafficStatuses: [...ready.trafficStatuses, extra] }, 'api'),
    );
  for (const change of [
    { reconciling: true },
    { observedGeneration: '2' },
    { trafficStatuses: [] },
    { trafficStatuses: [{ ...ready.trafficStatuses[0], tag: 'old' }] },
  ])
    assert.throws(() => checkService({ ...ready, ...change }, 'api'));
  assert.throws(() => checkService(ready, 'worker'));
});
const sample = (...values) => ({ jobComplete: true, rows: [{ f: values.map((v) => ({ v })) }] });
test('seven complete days include month boundaries and separate gross from credits', () => {
  const q = sql('declutrmail-ai-prod.billing_ops.gcp_billing_export_resource_v1_X');
  assert.match(q, /INTERVAL 8 DAY/);
  assert.match(q, /INTERVAL 1 DAY/);
  assert.match(q, /_PARTITIONTIME/);
  assert.match(q, /UNNEST\(credits\)/);
  assert.throws(() => sql('another.billing_ops.gcp_billing_export_resource_v1_X'));
  assert.deepEqual(analyze(sample(7, 0, 40, 11, -2)), { projected: 48.71, net: 9, over: false });
  assert.equal(analyze(sample(7, 0, 2, 12, -5)).over, true);
  for (const result of [
    sample(6, 0, 3, 10, 0),
    sample(7, 1, 4, 10, 0),
    sample(7, 0, 73, 10, 0),
    sample(7, 0, 5, null, 0),
    { jobComplete: false },
  ])
    assert.throws(() => analyze(result));
});
test('one failed read does not hide the other service and public output omits provider details', async () => {
  const output = [];
  const ok = await audit(
    async (url) => {
      if (url.endsWith('worker')) return stopped;
      if (url.endsWith('worker-pool')) return pool;
      throw new Error('private');
    },
    'routes',
    (v) => output.push(v),
  );
  assert.equal(ok, false);
  assert.match(output.join(' '), /worker.*OK/);
  assert.doesNotMatch(output.join(' '), /private/);
});
test('missing Monitoring prevents a clean preflight without masking the independent cost result', async () => {
  const output = [];
  const old = process.env.GCP_BILLING_EXPORT_TABLE;
  process.env.GCP_BILLING_EXPORT_TABLE =
    'declutrmail-ai-prod.billing_ops.gcp_billing_export_resource_v1_TEST';
  try {
    const send = async (url) => {
      if (url.includes('/timeSeries?')) throw new Error('HTTP 403');
      if (url.endsWith('queries')) return sample(7, 0, 40, 11, -2);
      return url.endsWith('api') ? ready : url.endsWith('worker') ? stopped : pool;
    };
    assert.equal(await audit(send, 'preflight', (v) => output.push(v)), false);
    assert.match(output.join(' '), /monitoring.timeSeries.list/);
    assert.match(output.join(' '), /48.71/);
    assert.equal(await audit(send, 'daily', () => {}), true);
    assert.equal(
      await audit(
        async (...args) => (args[0].endsWith('queries') ? sample(7, 0, 40, 32, 0) : send(...args)),
        'daily',
        () => {},
      ),
      false,
    );
  } finally {
    if (old === undefined) delete process.env.GCP_BILLING_EXPORT_TABLE;
    else process.env.GCP_BILLING_EXPORT_TABLE = old;
  }
});

const stopped = {
  ...ready,
  scaling: { scalingMode: 'MANUAL', manualInstanceCount: 0 },
  trafficStatuses: [{ revision: 'declutrmail-worker-00352-xyz', percent: 100 }],
};
const revision = 'declutrmail-worker-pool-00001-xyz';
const pool = {
  ...ready,
  scaling: { scalingMode: 'MANUAL', manualInstanceCount: 1 },
  instanceSplitStatuses: [{ revision, percent: 100 }],
};
test('active old service or duplicate pool fails even when routing looks healthy', async () => {
  for (const [s, p, ok] of [
    [stopped, pool, true],
    [{ ...stopped, scaling: { scalingMode: 'AUTOMATIC', minInstanceCount: 1 } }, pool, false],
    [stopped, { ...pool, scaling: { manualInstanceCount: 2 } }, false],
  ]) {
    assert.equal(
      await audit(
        async (url) => (url.endsWith('worker') ? s : url.endsWith('worker-pool') ? p : ready),
        'routes',
        () => {},
      ),
      ok,
    );
  }
});
test('manual worker checks require pool instance metrics and repeated recovery', async () => {
  const { workerPreflight } = await import('./worker-pool-preflight.mjs');
  const series = {
    resource: { labels: { revision_name: revision } },
    points: [{ interval: { endTime: new Date().toISOString() }, value: { int64Value: '1' } }],
  };
  const logs = {
    entries: [90000, 30000].map((ms) => ({
      timestamp: new Date(Date.now() - ms).toISOString(),
      jsonPayload: { kind: 'worker.checkout_recovery_ack' },
    })),
  };
  for (const [metrics, records, ok] of [
    [{ timeSeries: [series] }, logs, true],
    [{ timeSeries: [series] }, {}, false],
    [{ timeSeries: [series, series] }, logs, false],
    [{}, logs, false],
  ]) {
    const calls = [];
    assert.equal(
      await workerPreflight(
        async (url, method, body) => {
          calls.push(body?.filter ?? new URL(url).searchParams.get('filter'));
          return method === 'POST' ? records : metrics;
        },
        revision,
        () => {},
      ),
      ok,
    );
    assert.ok(calls.length === 2 && calls.every((c) => c.includes('cloud_run_worker_pool')));
  }
});
