import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recover,
  definition,
  releasePool,
  serviceState,
  allocation,
  sameBindings,
} from './release-pool.mjs';
const pool = 'declutrmail-worker-pool';
const previous = pool + '-00001-abc',
  candidate = pool + '-00002-xyz',
  legacy = 'declutrmail-worker-00352-abc';
const sha = 'e'.repeat(40);
const env = {
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: '1234',
  GITHUB_RUN_ATTEMPT: '1',
  IMAGE: 'us-central1-docker.pkg.dev/declutrmail-ai-prod/declutrmail/api@sha256:' + 'b'.repeat(64),
  RUNTIME_SA: 'declutrmail-api@declutrmail-ai-prod.iam.gserviceaccount.com',
  BILLING_APP_NOTICES_ENABLED: 'false',
  BILLING_APP_NOTICES_START_AT: '2026-10-11T03:15:41.000Z',
};
const workflow = readFileSync(
  new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
  'utf8',
);
const flags = [
  pool,
  ...workflow
    .split('node scripts/release-pool.mjs ' + pool)[1]
    .split('\n\n')[0]
    .split('\n')
    .slice(1)
    .map((l) =>
      l
        .trim()
        .replace(/ *\\$/, '')
        .replaceAll('"', '')
        .replace(/\$([A-Z_0-9]+)/g, (_, key) => env[key] ?? 'fixture'),
    ),
];
const model = definition(flags, env);
const c = model.template.containers[0];
const settled = {
  generation: '1',
  observedGeneration: '1',
  terminalCondition: { state: 'CONDITION_SUCCEEDED' },
  etag: 'initial',
  uid: 'stable',
};
const live = {
  ...settled,
  ...model,
  instanceSplitStatuses: [{ revision: previous, percent: 100 }],
  latestReadyRevision: previous,
  latestCreatedRevision: previous,
};
const service = {
  ...settled,
  scaling: { scalingMode: 'AUTOMATIC', minInstanceCount: 1, maxInstanceCount: 10 },
  trafficStatuses: [{ percent: 100, revision: legacy }],
};
const stopped = { scalingMode: 'MANUAL', manualInstanceCount: 0 };
test('workflow keeps secret references and bounded startup and liveness probes', () => {
  assert.equal(c.env.filter((e) => e.valueSource).length, 13);
  assert.equal(c.env.length, 45);
  assert.equal(c.startupProbe.periodSeconds * c.startupProbe.failureThreshold, 240);
  assert.equal(c.livenessProbe.periodSeconds * c.livenessProbe.failureThreshold, 90);
  assert.equal(c.livenessProbe.httpGet.port, 8080);
  for (const [from, to] of [
    ['--instances=1', '--instances=2'],
    ['WORKER_OWNERSHIP=required', 'WORKER_OWNERSHIP=disabled'],
    ['CHECKOUT_RECOVERY_TRIGGER=true', 'CHECKOUT_RECOVERY_TRIGGER=false'],
    ['false', 'true'],
    [':latest', ':1'],
    [pool, 'another'],
  ]) {
    assert.throws(() =>
      definition(
        flags.map((x) => x.replace(from, to)),
        env,
      ),
    );
  }
  assert.throws(() => sameBindings(c, { env: c.env.slice(1) }));
  assert.throws(() =>
    sameBindings(c, JSON.parse(JSON.stringify(c).replace('redis-url-prod', 'unexpected'))),
  );
});
test('refuse incomplete, conflicting or unconverged allocations', () => {
  assert.equal(allocation(live), previous);
  assert.equal(serviceState({ ...service, scaling: stopped }).stopped, true);
  for (const changes of [
    { generation: '2' },
    { reconciling: true },
    { terminalCondition: {} },
    { scaling: {} },
    { scaling: stopped },
  ])
    assert.throws(() => allocation({ ...live, ...changes }));
  for (const changes of [
    { generation: '2' },
    { scaling: {} },
    { trafficStatuses: [...service.trafficStatuses, { tag: 'old' }] },
  ])
    assert.throws(() => serviceState({ ...service, ...changes }));
});
function harness(initial = true, opts = {}) {
  let s = structuredClone(service),
    p = null;
  if (!initial) {
    s.scaling = stopped;
    p = structuredClone(live);
    p.template.labels.handoff = 'old';
  }
  const calls = [];
  const update = (r, b) => {
    assert.equal(b.etag, r.etag);
    const n = String(Number(r.generation) + 1);
    return { ...r, ...b, etag: 'version' + n, generation: n, observedGeneration: n };
  };
  const send = async (url, method = 'GET', body) => {
    const path = new URL(url).pathname;
    if (method !== 'GET') {
      if (path.endsWith('/declutrmail-worker')) {
        calls.push(body.scaling.scalingMode === 'MANUAL' ? 'stop-service' : 'restore-service');
        s = update(s, body);
        if (opts.timeout && body.scaling.scalingMode === 'MANUAL') throw Error('timeout');
      } else if (body.template) {
        assert.equal(method, initial ? 'POST' : 'PATCH');
        calls.push('release');
        p = {
          ...(p ? update(p, body) : { ...settled, ...body }),
          latestCreatedRevision: candidate,
          latestReadyRevision: candidate,
          instanceSplitStatuses: [{ revision: 'path/' + candidate, percent: 100 }],
        };
      } else {
        calls.push(body.instanceSplits ? 'restore-pool' : 'stop-pool');
        p = update(p, body);
        if (body.instanceSplits) p.instanceSplitStatuses = body.instanceSplits;
      }
      return { done: true };
    }
    if (path.endsWith('/declutrmail-worker')) return structuredClone(s);
    if (path.endsWith('/' + pool)) {
      if (!p) throw Error('HTTP 404');
      return structuredClone(p);
    }
    if (path.includes('/revisions/')) {
      const r = structuredClone(model.template);
      if (opts.wrongImage && path.endsWith(candidate)) r.containers[0].image = 'wrong';
      if (opts.badContract && path.endsWith(candidate)) r.containers[0].env.pop();
      return r;
    }
    throw Error('Unexpected request');
  };
  const read = async (rev) =>
    rev === candidate
      ? opts.noStandby
        ? []
        : [{ kind: 'worker.standby', instance: 'first', at: Date.now() - (opts.stale ? 20000 : 0) }]
      : opts.noProof
        ? []
        : [{ kind: 'worker.checkout_recovery_ack' }];
  const active = async (rev) => {
    calls.push('active');
    assert.equal(rev, candidate);
    if (opts.drift) p.generation = '12';
    if (opts.bootFailed) throw Error('boot');
  };
  const acks = async (rev) => {
    calls.push('recovery ' + rev);
    if (opts.failed && rev === candidate) throw Error('recovery');
  };
  return {
    calls,
    send,
    run: () => releasePool(model, { send, read, active, acks, pause: async () => {} }),
  };
}
for (const initial of [true, false]) {
  test('owner verified on ' + (initial ? 'handoff' : 'replacement'), async () => {
    const h = harness(initial);
    assert.equal(await h.run(), candidate);
    assert.deepEqual(h.calls, [
      'release',
      ...(initial ? ['stop-service'] : []),
      'active',
      'recovery ' + candidate,
    ]);
  });
  for (const failure of [
    'failed',
    'bootFailed',
    'badContract',
    'wrongImage',
    'noProof',
    ...(initial ? ['noStandby', 'stale'] : []),
  ]) {
    test('fail closed ' + failure + ' initial=' + initial, async () => {
      const h = harness(initial, { [failure]: true });
      await assert.rejects(h.run());
      if (failure === 'noProof') return assert.deepEqual(h.calls, []);
      if (initial)
        assert.equal(h.calls.includes('restore-service'), h.calls.includes('stop-service'));
      if (failure === 'badContract' || failure === 'noStandby')
        assert.ok(!h.calls.includes('stop-service'));
      assert.deepEqual(h.calls.slice(-2), [
        initial ? 'stop-pool' : 'restore-pool',
        'recovery ' + (initial ? legacy : previous),
      ]);
    });
  }
}
test('an external rollout cannot be overwritten by rollback', async () => {
  const h = harness(false, { drift: true, failed: true });
  await assert.rejects(h.run());
  assert.ok(!h.calls.includes('restore-pool'));
});

test('transport failure after service patch restores the guarded worker', async () => {
  const h = harness(true, { timeout: true });
  await assert.rejects(h.run());
  assert.deepEqual(h.calls.slice(-3), ['restore-service', 'stop-pool', 'recovery ' + legacy]);
});
for (const first of [true, false])
  test('recovery is limited to the failed workflow attempt ' + first, async () => {
    const h = harness(first);
    await h.run();
    const noop = async () => {};
    assert.equal(await recover('run-9999-1', h.send, noop), false);
    assert.equal(await recover('run-1234-1', h.send, noop), true);
    assert.equal(h.calls.at(-1), first ? 'stop-pool' : 'restore-pool');
    assert.equal(await recover('run-1234-1', h.send, noop), false);
  });
