import test from 'node:test';
import assert from 'node:assert/strict';
import {
  events,
  waitForAcks,
  waitForActive,
  waitForRecovery,
  recoveryReady,
} from './executor-rollout.mjs';
import { releaseWorker, guarded } from './release-worker.mjs';
const none = async () => {};
const ownership = { instance: 'w', kind: 'worker.ownership_acquired' };
const ready = { instance: 'w', kind: 'worker.active' };
const verified = { kind: 'billing.checkout_recovery.verified', at: 1 };
const completed = { kind: 'billing.checkout_recovery.completed', mode: 'request', at: 1 };
test('identity probes, timer completions and request completions are separate gates', async () => {
  const pair = [verified, { ...verified, at: 60000 }];
  assert.equal(recoveryReady(pair, 'verify'), false);
  assert.equal(recoveryReady([...pair, completed], 'verify'), false);
  assert.ok(recoveryReady([...pair, { ...completed, mode: 'verify' }], 'verify'));
  assert.equal(recoveryReady(pair, 'request'), false);
  assert.equal(recoveryReady([completed, completed], 'request'), false);
  assert.ok(recoveryReady([completed, { ...completed, at: 60000 }], 'request'));
  await assert.rejects(waitForRecovery('rev', 'request', async () => [completed], none));
  await assert.rejects(
    waitForRecovery(
      'rev',
      'request',
      async () => [
        completed,
        { ...completed, at: 60000 },
        { kind: 'billing.checkout_recovery.failed' },
      ],
      none,
    ),
  );
});
test('requires acquisition then active on the actual revision, no later loss or truncated reads', async () => {
  for (const r of [[], [ready], [ownership], [ownership, ready, { kind: 'worker.shutdown' }]]) {
    await assert.rejects(waitForActive('rev', 0, async () => r, none));
  }
  await waitForActive('rev', 0, async () => [ownership, ready], none);
  await assert.rejects(
    events('declutrmail-worker-001', 0, ['worker.active'], async () => ({
      nextPageToken: 'truncated',
    })),
  );
  const records = await events(
    'declutrmail-worker-pool-001',
    0,
    ['worker.active'],
    async (_, method, body) => {
      assert.equal(method, 'POST');
      assert.match(body.filter, /cloud_run_worker_pool/);
      assert.match(body.filter, /revision_name="declutrmail-worker-pool-001"/);
      return {
        entries: [
          {
            timestamp: '2026-01-01T00:00:00Z',
            jsonPayload: { instance: 'w', kind: 'worker.active', private: 'do not print' },
          },
        ],
      };
    },
  );
  assert.doesNotMatch(JSON.stringify(records), /private|do not print/);
});
const legacy = 'declutrmail-worker-00350-g7c',
  old = 'declutrmail-worker-old',
  next = 'declutrmail-worker-new',
  held = 'declutrmail-worker-held';
function harness(previous) {
  let current = previous;
  const calls = [];
  const run = (cmd) => {
    if (cmd[0] === 'revisions') {
      const env =
        cmd[2] === held
          ? [{ name: 'WORKER_ADMISSION_HELD', value: 'true' }]
          : [
              { name: 'WORKER_OWNERSHIP', value: 'required' },
              { name: 'CHECKOUT_RECOVERY_TRIGGER', value: 'true' },
            ];
      return JSON.stringify({ spec: { containers: [{ env }] } });
    }
    if (cmd[1] === 'describe')
      return JSON.stringify({
        status: {
          latestCreatedRevisionName: current,
          latestReadyRevisionName: current,
          traffic: [{ revisionName: current, percent: 100 }],
        },
      });
    if (cmd[1] === 'update') current = held;
    else if (cmd[0] === 'deploy') current = next;
    else if (cmd[1] === 'update-traffic') current = cmd.at(-1).split('=')[1];
    else throw Error('Unexpected command');
    calls.push(current);
  };
  return { run, calls };
}
test('initial handoff proves legacy shutdown before deployment and will not roll back to unguarded work after admission', async () => {
  const h = harness(legacy);
  await releaseWorker(
    [],
    h.run,
    async () => [{ instance: 'w', kind: 'worker.shutdown' }],
    none,
    async (ms) => h.calls.push(ms),
  );
  assert.deepEqual(h.calls, [held, 12000, next]);
  const failure = harness(legacy);
  await assert.rejects(
    releaseWorker(
      [],
      failure.run,
      async (_r, _s, k) => (k[0] === 'ops.collection' ? [{ instance: 'w' }] : []),
      none,
      none,
    ),
  );
  assert.deepEqual(failure.calls, [held, legacy]);
  const late = harness(legacy);
  await assert.rejects(
    releaseWorker(
      [],
      late.run,
      async () => [{ instance: 'w', kind: 'worker.shutdown' }],
      async () => {
        throw Error();
      },
      none,
    ),
  );
  assert.deepEqual(late.calls, [held, next]);
});
test('steady release automatically restores a guarded owner on failed smoke', async () => {
  const h = harness(old);
  await assert.rejects(
    releaseWorker(
      [],
      h.run,
      none,
      async (r) => {
        if (r === next) throw Error('not active');
      },
      none,
    ),
  );
  assert.deepEqual(h.calls, [next, old]);
  assert.equal(
    guarded({ spec: { containers: [{ env: [{ name: 'WORKER_OWNERSHIP', value: 'required' }] }] } }),
    false,
  );
});
test('rejects ambiguous pre-handoff activity and mismatched ownership evidence', async () => {
  const h = harness(legacy);
  await assert.rejects(
    releaseWorker([], h.run, async () => [{ instance: 'a' }, { instance: 'b' }], none, none),
  );
  assert.deepEqual(h.calls, []);
  await assert.rejects(
    waitForActive('rev', 0, async () => [ownership, { ...ready, instance: 'other' }], none),
  );
});
test('resumes verified held revision without routing to the unguarded owner', async () => {
  const h = harness(held);
  const run = (cmd) =>
    cmd[0] === 'revisions' && cmd[2] === held
      ? JSON.stringify({
          spec: {
            containers: [
              {
                env: [
                  { name: 'WORKER_ADMISSION_HELD', value: 'true' },
                  { name: 'WORKER_LEGACY_DRAIN', value: legacy },
                  { name: 'WORKER_HOLD_AT', value: String(Date.now() - 60000) },
                ],
              },
            ],
          },
        })
      : h.run(cmd);
  await releaseWorker(
    [],
    run,
    async () => [{ instance: 'w', kind: 'worker.shutdown' }],
    none,
    none,
  );
  assert.deepEqual(h.calls, [next]);
});
test('a replacement during the grace window prevents activation', async () => {
  const h = harness(legacy);
  await assert.rejects(
    releaseWorker(
      [],
      h.run,
      async (_r, _s, k) => [
        { instance: 'w', kind: 'worker.shutdown' },
        ...(k.length > 1 ? [{ instance: 'other', kind: 'worker.listening' }] : []),
      ],
      none,
      none,
    ),
  );
  assert.ok(!h.calls.includes(next));
});
test('an early deploy failure leaves the hold intact for guarded retry', async () => {
  const h = harness(legacy);
  await assert.rejects(
    releaseWorker(
      [],
      (cmd) => {
        if (cmd[0] === 'deploy') throw Error('failed deploy');
        return h.run(cmd);
      },
      async () => [{ instance: 'w', kind: 'worker.shutdown' }],
      none,
      none,
    ),
  );
  assert.deepEqual(h.calls, [held]);
});

test('one live owner must confirm both recovery runs', async () => {
  const a = { kind: 'worker.checkout_recovery_ack', instance: 'one', at: 0 };
  const b = { ...a, at: 60000 };
  await waitForAcks('test', 0, async () => [a, b], none, 'one');
  for (const signals of [
    [a, { ...b, instance: 'other' }],
    [a, b, { kind: 'worker.ownership_lost' }],
    [a, { kind: 'worker.shutdown' }, b],
  ]) {
    await assert.rejects(waitForAcks('test', 0, async () => signals, none, 'one'));
  }
});
