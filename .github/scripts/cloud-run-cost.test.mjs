import assert from 'node:assert/strict';
import test from 'node:test';
import { spending, digest, recoveryHealth, figures } from './cloud-run-cost-digest.mjs';
import {
  dailyWarningPolicy,
  notificationPolicy,
} from '../../scripts/alert-notification-policy.mjs';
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
    const route = channel();
    const dailySend = async (url, method, body) => {
      // Include the extended January retry window regardless of the CI date.
      if (url.endsWith('queries')) return days(Date.now(), 1.5, 10);
      if (new URL(url).hostname === 'monitoring.googleapis.com' || url.includes('entries:list'))
        return route.send(url, method, body);
      return send(url);
    };
    assert.equal(await audit(dailySend, 'daily', () => {}), true);
    assert.equal(
      await audit(
        async (...args) =>
          args[0].endsWith('queries') ? days(Date.now(), 5, 10) : dailySend(...args),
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

const jan9 = Date.parse('2027-01-09T14:35:00Z');
const day = 86400000;
function days(now, cost = 1.5, n = 7) {
  return {
    jobComplete: true,
    rows: Array.from(
      { length: n },
      (_, i) =>
        sample(
          new Date(now - (n + 1 - i) * day).toISOString().slice(0, 10),
          0,
          40 + (n - 1 - i) * 24,
          cost,
          -0.1,
          24,
        ).rows[0],
    ),
  };
}
function success(body) {
  const api = body.filter.includes('billing.checkout_recovery.completed');
  return {
    entries: [120000, 60000].map((t) => ({
      timestamp: new Date(Date.now() - t).toISOString(),
      jsonPayload: {
        kind: api ? 'billing.checkout_recovery.completed' : 'worker.checkout_recovery_ack',
        mode: 'request',
      },
      labels: { instanceId: 'owner' },
    })),
  };
}
function channel() {
  const admin = {
    name: 'admin',
    enabled: true,
    type: 'email',
    labels: { email_address: 'admin@declutrmail.ai' },
  };
  const policy = notificationPolicy(
    { ...dailyWarningPolicy(), enabled: true, combiner: 'OR' },
    admin.name,
  );
  policy.userLabels = { ...policy.userLabels, delivery_verified: 'true' };
  const detectors = [
    'API sustained high latency',
    'Cloud Run memory pressure',
    'API sustained server errors',
    'API unavailable',
    'API not ready',
    'worker heartbeat stale',
  ].map((name, i) => ({
    displayName: 'DeclutrMail ' + name,
    enabled: true,
    userLabels: { notification_route: i < 2 ? 'daily' : 'immediate' },
    notificationChannels: i < 2 ? [] : [admin.name],
  }));
  const writes = [];
  const send = async (url, method, body) => {
    if (url.includes('/notificationChannels?')) return { notificationChannels: [admin] };
    if (url.includes('/alertPolicies?')) return { alertPolicies: [policy, ...detectors] };
    if (url.endsWith('entries:list')) {
      if (
        body.filter.includes('jsonPayload.kind="worker.') ||
        body.filter.includes('checkout_recovery.completed')
      )
        return success(body);
      return {
        entries: writes.filter((e) =>
          body.filter.includes('jsonPayload.januaryReview=true')
            ? e.jsonPayload.januaryReview
            : body.filter.includes(e.jsonPayload.day),
        ),
      };
    }
    if (url.endsWith('entries:write')) {
      assert.equal(method, 'POST');
      writes.push(...body.entries);
      return {};
    }
    throw Error('Unexpected request');
  };
  return { send, policy, writes, detectors };
}
test('daily slice is based on complete UTC hours, gross charges, credits and post-migration days', () => {
  const data = days(jan9);
  const result = spending(data, jan9);
  assert.equal(result.current.from, '2027-01-01');
  assert.equal(result.current.through, '2027-01-07');
  assert.equal(result.current.projected, 46.5);
  assert.match(figures(result.january), /Gross \$10.50.*net \$9.80.*\$3.50 below/);
  assert.equal(spending(days(jan9, 1.62), jan9).current.over, true);
  assert.equal(spending(days(jan9 - 7 * day, 4), jan9 - 7 * day).current, null);
  const mixed = days(jan9 - 6 * day, 4);
  mixed.rows.at(-1).f[3].v = 1.45;
  const m = spending(mixed, jan9 - 6 * day);
  assert.ok(m.week.over && !m.current.over && m.current.days === 1);
  for (const [i, v] of [
    [0, '2027-01-02'],
    [1, 1],
    [2, 73],
    [3, null],
    [4, null],
    [5, 23],
  ]) {
    const bad = structuredClone(data);
    bad.rows[i === 2 ? 6 : 0].f[i].v = v;
    assert.throws(() => spending(bad, jan9));
  }
  assert.throws(() => spending({ ...data, pageToken: 'truncated' }, jan9));
  assert.throws(() => spending(days(jan9, 1, 6), jan9));
});
test('healthy under-budget days are quiet, high spend alerts once per day, recipient drift fails closed', async () => {
  const { send, writes, policy } = channel();
  const now = jan9 - day;
  const options = { healthy: true, publish: true, now, billing: spending(days(now), now) };
  assert.equal(await digest(send, options), 'quiet');
  options.billing = spending(days(now, 1.7), now);
  assert.equal(await digest(send, { ...options, publish: false }), 'preview');
  assert.equal(writes.length, 0);
  await digest(send, options);
  await digest(send, options);
  assert.equal(writes.length, 1);
  assert.match(writes[0].jsonPayload.summary, /52.70/);
  policy.notificationChannels.push('other');
  await assert.rejects(digest(send, { ...options, now: now - day }));
  assert.equal(writes.length, 1);
});
test('quiet days also check admin routing and warn if performance monitoring is disabled', async () => {
  const { send, writes, detectors, policy } = channel();
  const now = jan9 - day;
  const options = { healthy: true, publish: true, now, billing: spending(days(now), now) };
  detectors[0].enabled = false;
  await digest(send, options);
  assert.match(writes[0].jsonPayload.summary, /alert coverage/);
  detectors[0].enabled = true;
  policy.enabled = false;
  await assert.rejects(digest(send, options));
  assert.equal(writes.length, 1);
});
test('January report goes out even under budget and missing exports retry the original week', async () => {
  const { send, writes } = channel();
  const options = { healthy: true, publish: true, now: jan9, billing: spending(days(jan9), jan9) };
  await digest(send, options);
  await digest(send, options);
  assert.equal(writes.length, 1);
  assert.match(writes[0].jsonPayload.summary, /January billing review.*2027-01-01 to 2027-01-07/);
  const delayed = channel();
  await digest(delayed.send, { ...options, billing: undefined });
  assert.match(delayed.writes[0].jsonPayload.summary, /incomplete/);
  assert.equal(delayed.writes[0].jsonPayload.januaryReview, false);
  const next = jan9 + day;
  await digest(delayed.send, {
    ...options,
    now: next,
    billing: spending(days(next, 1.5, 8), next),
  });
  assert.equal(delayed.writes.length, 2);
  assert.match(
    delayed.writes[1].jsonPayload.summary,
    /January billing review.*2027-01-01 to 2027-01-07/,
  );
});
test('recovery rejects a missing, stale or split owner and surfaces the health gap', async () => {
  const { send, writes } = channel();
  await recoveryHealth(send, 'declutrmail-api-123', revision);
  for (const reply of [
    {},
    { nextPageToken: 'partial' },
    { entries: [{ timestamp: '2020-01-01T00:00:00Z' }] },
  ])
    await assert.rejects(recoveryHealth(async () => reply, 'declutrmail-api-123', revision));
  await assert.rejects(
    recoveryHealth(
      async (u, m, b) => {
        const r = success(b);
        r.entries[0].labels.instanceId = 'another';
        return r;
      },
      'declutrmail-api-123',
      revision,
    ),
  );
  await digest(send, {
    healthy: false,
    publish: true,
    now: jan9 - day,
    billing: spending(days(jan9 - day), jan9 - day),
  });
  assert.match(writes[0].jsonPayload.summary, /Verification failed/);
});
test('preview uses a single bounded dry run and never sends mail', async () => {
  const { send, writes } = channel();
  let queries = 0;
  const old = process.env.GCP_BILLING_EXPORT_TABLE;
  process.env.GCP_BILLING_EXPORT_TABLE =
    'declutrmail-ai-prod.billing_ops.gcp_billing_export_resource_v1_TEST';
  try {
    const result = await audit(
      async (u, m, b) => {
        if (u.endsWith('queries')) {
          queries++;
          assert.equal(b.dryRun, true);
          assert.equal(b.maximumBytesBilled, '268435456');
          return { jobComplete: true, totalBytesProcessed: '1000' };
        }
        if (u.endsWith('worker')) return stopped;
        if (u.endsWith('worker-pool')) return pool;
        if (u.endsWith('api')) return ready;
        return send(u, m, b);
      },
      'preview',
      () => {},
      true,
    );
    assert.equal(result, true);
    assert.equal(queries, 1);
    assert.equal(writes.length, 0);
  } finally {
    if (old === undefined) delete process.env.GCP_BILLING_EXPORT_TABLE;
    else process.env.GCP_BILLING_EXPORT_TABLE = old;
  }
});
