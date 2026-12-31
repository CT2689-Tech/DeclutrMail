import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyMinimum } from './cloud-run-minimum.mjs';
const service = {
  metadata: { generation: 4, annotations: { 'run.googleapis.com/minScale': '1' } },
  status: {
    observedGeneration: 4,
    traffic: [{ percent: 100, revisionName: 'declutrmail-worker-current' }],
    conditions: [{ type: 'Ready', status: 'True' }],
  },
};
const rev = {
  metadata: {
    name: 'declutrmail-worker-current',
    annotations: {
      'run.googleapis.com/cpu-throttling': 'false',
      'autoscaling.knative.dev/maxScale': '1',
    },
  },
};
test('requires a settled service floor and verifies the actual serving revision', async () => {
  const verify = (s = service, r = rev, after = true) =>
    verifyMinimum('worker', after, async (type, name, region) => {
      assert.equal(region, 'us-west1');
      if (type === 'services') return s;
      assert.equal(name, service.status.traffic[0].revisionName);
      return r;
    });
  await verify();
  await verify({ ...service, metadata: { generation: 4 } }, rev, false);
  await assert.rejects(verify({ ...service, metadata: { generation: 4 } }));
  await assert.rejects(
    verify(service, { metadata: { ...rev.metadata, name: 'declutrmail-worker-other' } }),
  );
  for (const annotation of [
    { 'autoscaling.knative.dev/minScale': '1' },
    { 'run.googleapis.com/cpu-throttling': 'true' },
    { 'autoscaling.knative.dev/maxScale': '2' },
  ]) {
    await assert.rejects(
      verify(service, {
        metadata: { ...rev.metadata, annotations: { ...rev.metadata.annotations, ...annotation } },
      }),
    );
  }
  for (const change of [
    { observedGeneration: 3 },
    { conditions: [] },
    { traffic: [] },
    { traffic: [...service.status.traffic, { tag: 'old' }] },
    { traffic: [{ ...service.status.traffic[0], tag: 'old' }] },
  ])
    await assert.rejects(
      verify({ ...service, status: { ...service.status, ...change } }, rev, false),
    );
});
test('API remains warm with request-based CPU and max three', async () => {
  const name = 'declutrmail-api-abc';
  await verifyMinimum('api', true, async (type, resource, region) => {
    assert.equal(region, 'us-central1');
    if (type === 'services')
      return {
        ...service,
        status: { ...service.status, traffic: [{ percent: 100, revisionName: name }] },
      };
    assert.equal(resource, name);
    return {
      metadata: {
        name,
        annotations: {
          ...rev.metadata.annotations,
          'run.googleapis.com/cpu-throttling': 'true',
          'autoscaling.knative.dev/maxScale': '3',
        },
      },
    };
  });
});
test('deployment refuses retained targets before building and checks both floors after rollout', () => {
  const yaml = readFileSync(
    new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
    'utf8',
  );
  const check = yaml.indexOf('node scripts/cloud-run-minimum.mjs before');
  assert.ok(check > 0 && check < yaml.indexOf('docker build --platform'));
  assert.ok(
    yaml.indexOf('node scripts/cloud-run-minimum.mjs after') >
      yaml.indexOf('gcloud run deploy declutrmail-api'),
  );
  assert.equal(yaml.match(/--no-cpu-throttling \\/g)?.length, 1);
  assert.match(yaml, /--cpu-throttling /);
  assert.match(yaml, /CHECKOUT_RECOVERY_MODE=request/);
});
