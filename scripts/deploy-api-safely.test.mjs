import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assertServingDriver,
  deployApi,
  smokeApi,
  trafficAssignment,
} from './deploy-api-safely.mjs';
const old = 'declutrmail-api-old';
const next = 'declutrmail-api-new';
const args = [
  '--region=us-central1',
  '--project=test',
  '--image=registry/image',
  '--set-env-vars=NODE_ENV=production,API_DB_DRIVER=postgres-js',
];
const snapshot = (traffic, latest = old) => ({
  status: { traffic, latestReadyRevisionName: latest, url: 'https://service.run.app' },
});
const initial = snapshot([{ revisionName: old, percent: 100, latestRevision: true }]);
function harness({
  smokeFailure,
  promotionFailure = false,
  rollbackFailure = false,
  deployFailure = false,
} = {}) {
  const calls = [],
    smokes = [];
  let state = initial;
  const run = async (command) => {
    calls.push(command);
    if (command[1] === 'revisions') return JSON.stringify({ spec: { containers: [{}] } });
    if (command.includes('describe')) return JSON.stringify(state);
    if (command[1] === 'deploy') {
      if (deployFailure) throw new Error('deploy failure');
      state = snapshot(
        [
          ...initial.status.traffic,
          { tag: 'verify-test', revisionName: next, url: 'https://candidate.run.app' },
        ],
        next,
      );
    }
    if (command.includes(`--to-revisions=${next}=100`)) {
      state = snapshot([{ revisionName: next, percent: 100 }], next);
      if (promotionFailure) throw new Error('CLI failed after applying promotion');
    }
    if (command.includes('--to-revisions=declutrmail-api-original=100'))
      state = snapshot([{ revisionName: 'declutrmail-api-original', percent: 100 }]);
    if (command.includes(`--to-revisions=${old}=100`)) {
      if (rollbackFailure) throw new Error('rollback failed');
      state = initial;
    }
    return '';
  };
  const smoke = async (url) => {
    smokes.push(url);
    if (smokes.length === smokeFailure) throw new Error('smoke failed');
  };
  return { calls, smokes, options: { args, run, smoke, tag: 'verify-test', log() {} } };
}

test('snapshots resolved revisions, including splits, rather than movable LATEST', () => {
  assert.equal(
    trafficAssignment(
      snapshot([
        { revisionName: old, percent: 80, latestRevision: true },
        { revisionName: next, percent: 20 },
      ]),
    ),
    `${next}=20,${old}=80`,
  );
  assert.throws(() => trafficAssignment(snapshot([{ percent: 100, latestRevision: true }])));
  assert.throws(() => trafficAssignment(snapshot([{ revisionName: old, percent: 90 }])));
});
test('stages without traffic, smokes candidate, promotes explicit revision and removes its tag', async () => {
  const h = harness();
  await deployApi(h.options);
  assert.ok(h.calls.find((c) => c[1] === 'deploy').includes('--no-traffic'));
  assert.deepEqual(h.smokes, ['https://candidate.run.app', 'https://service.run.app']);
  assert.ok(h.calls.some((c) => c.includes(`--to-revisions=${next}=100`)));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('failed candidate cannot receive production traffic', async () => {
  const h = harness({ smokeFailure: 1 });
  await assert.rejects(deployApi(h.options), /smoke failed/);
  assert.ok(!h.calls.some((c) => c.some((a) => a.startsWith('--to-revisions='))));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('post-promotion smoke failure restores old revision before cleanup', async () => {
  const h = harness({ smokeFailure: 2 });
  await assert.rejects(deployApi(h.options), /smoke failed/);
  assert.ok(h.calls.some((c) => c.includes(`--to-revisions=${old}=100`)));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('uncertain promotion failure still rolls back', async () => {
  const h = harness({ promotionFailure: true });
  await assert.rejects(deployApi(h.options));
  assert.ok(h.calls.some((c) => c.includes(`--to-revisions=${old}=100`)));
});
test('rollback failure explicitly requires operator attention', async () => {
  const h = harness({ smokeFailure: 2, rollbackFailure: true });
  await assert.rejects(deployApi(h.options), /rollback could not be verified/);
});
test('deploy failure cleans tag without promoting', async () => {
  const h = harness({ deployFailure: true });
  await assert.rejects(deployApi(h.options));
  assert.ok(!h.calls.some((c) => c.some((a) => a.startsWith('--to-revisions='))));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('rejects externally supplied staging/async options before touching cloud', async () => {
  for (const flag of ['--async', '--tag=other', '--no-traffic']) {
    const h = harness();
    h.options.args = [...args, flag];
    await assert.rejects(deployApi(h.options));
    assert.equal(h.calls.length, 0);
  }
});
test('smoke requires real dependencies and canonical unauthenticated error, not just HTTP codes', async () => {
  const replies = [
    [200, { status: 'ok' }],
    [200, { status: 'ok', checks: { database: 'ok', redis: 'ok' } }],
    [401, { error: { code: 'UNAUTHORIZED' } }],
  ];
  await smokeApi('https://candidate.run.app', async (_url, options) => {
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    const [status, body] = replies.shift();
    return { status, json: async () => body };
  });
  await assert.rejects(
    smokeApi('https://candidate.run.app', async () => ({
      status: 200,
      json: async () => ({ status: 'ok', checks: { database: 'ok', redis: 'not_configured' } }),
    })),
    /readyz/,
  );
});
test('smoke retries a timed-out read with a fresh deadline and bounded delay', async () => {
  const calls = [],
    delays = [],
    logs = [];
  const replies = [
    [200, { status: 'ok' }],
    [200, { status: 'ok', checks: { database: 'ok', redis: 'ok' } }],
    [401, { error: { code: 'UNAUTHORIZED' } }],
  ];
  await smokeApi(
    'https://candidate.run.app',
    async (url, options) => {
      calls.push({ path: url.pathname, signal: options.signal });
      assert.equal(options.method, 'GET');
      if (calls.length === 1) throw new DOMException('private diagnostic', 'TimeoutError');
      const [status, body] = replies.shift();
      return { status, json: async () => body };
    },
    { sleep: async (ms) => delays.push(ms), log: (message) => logs.push(message) },
  );
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/healthz', '/api/healthz', '/api/readyz', '/api/auth/me'],
  );
  assert.notEqual(calls[0].signal, calls[1].signal);
  assert.deepEqual(delays, [1000]);
  assert.match(logs.join('\n'), /healthz.*1\/3/);
  assert.doesNotMatch(logs.join('\n'), /private diagnostic/);
});
test('persistent timeout stops after three GETs and identifies the endpoint', async () => {
  let calls = 0;
  const delays = [];
  await assert.rejects(
    smokeApi(
      'https://candidate.run.app',
      async () => {
        calls++;
        throw new DOMException('private diagnostic', 'TimeoutError');
      },
      { sleep: async (ms) => delays.push(ms), log() {} },
    ),
    /timed out at \/api\/healthz after 3 attempts/,
  );
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 1000]);
});
test('a timeout while reading the body gets the same bounded recovery', async () => {
  let calls = 0;
  await smokeApi(
    'https://candidate.run.app',
    async () => {
      calls++;
      return {
        status: calls < 4 ? 200 : 401,
        json: async () => {
          if (calls === 1) throw new DOMException('private diagnostic', 'TimeoutError');
          if (calls === 2) return { status: 'ok' };
          if (calls === 3) return { status: 'ok', checks: { database: 'ok', redis: 'ok' } };
          return { error: { code: 'UNAUTHORIZED' } };
        },
      };
    },
    { sleep: async () => {}, log() {} },
  );
  assert.equal(calls, 4);
});
test('unhealthy, malformed and unexpected transport failures fail immediately without retry', async () => {
  for (const kind of ['unhealthy', 'malformed', 'network', 'null']) {
    let calls = 0;
    const delays = [];
    await assert.rejects(
      smokeApi(
        'https://candidate.run.app',
        async () => {
          calls++;
          if (kind === 'network') throw new TypeError('private diagnostic');
          return {
            status: kind === 'unhealthy' ? 503 : 200,
            json: async () => {
              if (kind === 'unhealthy') assert.fail('Bad HTTP status must fail before body read');
              if (kind === 'malformed') throw new SyntaxError('private diagnostic');
              return null;
            },
          };
        },
        { sleep: async (ms) => delays.push(ms), log() {} },
      ),
      (error) => {
        assert.match(error.message, /\/api\/healthz/);
        assert.doesNotMatch(error.message, /private diagnostic/);
        if (kind === 'malformed' || kind === 'network')
          assert.equal(error.cause.message, 'private diagnostic');
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  }
});
test('post-promotion persistent probe timeout still restores traffic before tag cleanup', async () => {
  const h = harness();
  h.options.smoke = async (url) => {
    if (url.includes('candidate')) return;
    await smokeApi(
      url,
      async () => {
        throw new DOMException('deadline', 'TimeoutError');
      },
      { sleep: async () => {}, log() {} },
    );
  };
  await assert.rejects(deployApi(h.options), /timed out at \/api\/healthz after 3 attempts/);
  assert.ok(h.calls.some((c) => c.includes(`--to-revisions=${old}=100`)));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('workflow gates worker boot through HTTP, preserves production OAuth identity, and uses API helper', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /release-pool\.mjs declutrmail-worker-pool/);
  assert.match(workflow, /--liveness-probe="httpGet.path=\/api\/healthz/);
  assert.match(workflow, /node scripts\/deploy-api-safely.mjs/);
  assert.match(
    workflow,
    /GOOGLE_REDIRECT_URI=https:\/\/api.declutrmail.com\/api\/auth\/google\/callback/,
  );
  const worker = workflow.slice(
    workflow.indexOf('node scripts/release-pool.mjs declutrmail-worker-pool'),
    workflow.indexOf('- name: Deploy declutrmail-api'),
  );
  assert.doesNotMatch(worker, /--no-traffic|--tag=/);
  const api = workflow.slice(
    workflow.indexOf('- name: Deploy declutrmail-api'),
    workflow.indexOf('- name: Verify billing notice API producers'),
  );
  // The code no longer reads these three flags (retired 2026-11-17), but the
  // deploy keeps setting them for at least one release. The documented
  // rollback (`gcloud run services update --image=<older sha>`) keeps the
  // current env, and pre-retirement code with the flags absent would make
  // Pro purchasable and restore the old 50-action Free cap. Drop them only
  // once no rollback target predates 890b8f6c.
  for (const block of [worker, api]) {
    assert.match(block, /PRICING_V2=true/);
    assert.match(block, /METER_V2=true/);
    assert.match(block, /BILLING_PASS_ENABLED=true/);
  }
  assert.match(api, /scripts\/live-india-billing-env\.mjs --api-env/);
  assert.match(api, /BILLING_GEO_HMAC_SECRET: \$\{\{ secrets\.BILLING_GEO_HMAC_SECRET \}\}/);
  assert.doesNotMatch(worker, /live-india-billing-env/);
  assert.doesNotMatch(worker, /BILLING_GEO_HMAC_SECRET/);
  assert.doesNotMatch(worker, /PADDLE_LIVE_INDIA_/);
  const vercel = workflow.slice(workflow.indexOf('- name: Bind live India billing env on Vercel'));
  assert.match(vercel, /scripts\/live-india-billing-env\.mjs --vercel/);
  assert.match(vercel, /secrets\.VERCEL_TOKEN/);
  assert.match(vercel, /secrets\.VERCEL_TEAM_ID/);
  assert.match(vercel, /secrets\.BILLING_GEO_HMAC_SECRET/);
});

test('API full-replacement env preserves required webhook, release, gate, and billing settings', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
    'utf8',
  );
  const apiStep = workflow.slice(
    workflow.indexOf('- name: Deploy declutrmail-api'),
    workflow.indexOf('- name: Verify billing notice API producers'),
  );
  const base = /^\s+API_ENV_BASE="([^"]+)" \\$/m.exec(apiStep)?.[1];
  assert.ok(base, 'API deployment must define its full-replacement env base');
  const entries = base.split(',').map((assignment) => assignment.split(/=(.*)/s).slice(0, 2));
  const env = new Map(entries);
  assert.equal(env.size, entries.length, 'duplicate env names must not shadow required values');
  for (const [name, value] of Object.entries({
    PUBSUB_WEBHOOK_ENABLED: 'true',
    PUBSUB_PUSH_AUDIENCE: 'https://api.declutrmail.com',
    PUBSUB_PUSH_SA_EMAIL: '$PUBSUB_OIDC_SERVICE_ACCOUNT',
    SENTRY_RELEASE: '$GITHUB_SHA',
    BETA_GATE_ENABLED: 'false',
    BILLING_ENABLED: 'true',
    PADDLE_ENV: 'production',
    BILLING_CHECKOUT_ATTEMPTS_ENABLED: 'true',
    BILLING_CHECKOUT_CANCEL_ENABLED: 'true',
    // MCP connector (ADR-0048): on for everyone since 2026-11-20, after
    // the spec §9 security review passed. Pinned so a deploy cannot
    // silently drop it, and API_URL is the OAuth issuer it needs.
    MCP_ENABLED: 'true',
    API_URL: 'https://api.declutrmail.com',
  })) {
    assert.equal(env.get(name), value, `${name} must survive --set-env-vars`);
  }
});

test('missing candidate identity fails closed without promotion', async () => {
  const h = harness();
  const run = h.options.run;
  let described = 0;
  h.options.run = async (command) => {
    const result = await run(command);
    if (command[1] === 'services' && command.includes('describe') && ++described === 2)
      return JSON.stringify(initial);
    return result;
  };
  await assert.rejects(deployApi(h.options), /Cannot identify ready candidate/);
  assert.equal(h.smokes.length, 0);
  assert.ok(!h.calls.some((c) => c.some((a) => a.startsWith('--to-revisions='))));
});
test('missing mandatory dependency cannot pass even with HTTP 200', async () => {
  let call = 0;
  await assert.rejects(
    smokeApi('https://candidate.run.app', async () => ({
      status: 200,
      json: async () =>
        ++call === 1
          ? { status: 'ok' }
          : { status: 'ok', checks: { database: 'ok', redis: 'not_configured' } },
    })),
    /readyz/,
  );
});

test('production deploys serialize across triggers and reject non-main dispatches', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
    'utf8',
  );
  assert.match(
    workflow,
    /concurrency:\s*\n {2}group: deploy-cloud-run-production\s*\n {2}cancel-in-progress: false/,
  );
  const ciGate = workflow.slice(
    workflow.indexOf('  await-ci:'),
    workflow.indexOf('  build-and-deploy:'),
  );
  assert.match(ciGate, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(ciGate, /packages\/db\/migrations/);
  assert.match(ciGate, /migration-apply\.yml/);
  const deployJob = workflow.slice(workflow.indexOf('  build-and-deploy:'));
  assert.match(deployJob, /^ {2}build-and-deploy:\s*\n {4}needs: await-ci/);
});

test('driver preflight checks every resolved serving revision and ignores zero-traffic tags', async () => {
  const calls = [];
  const service = snapshot([
    { revisionName: old, percent: 95 },
    { revisionName: next, percent: 5 },
    { revisionName: 'declutrmail-api-unused', percent: 0, tag: 'diagnostic' },
  ]);
  const run = async (command) => {
    calls.push(command);
    return JSON.stringify({
      spec: { containers: [{ env: [{ name: 'API_DB_DRIVER', value: 'node-postgres' }] }] },
    });
  };
  await assertServingDriver({
    service,
    expected: 'node-postgres',
    scope: ['--region=test', '--project=test'],
    run,
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(new Set(calls.map((c) => c[3])), new Set([old, next]));
});

test('mixed drivers, unknown configuration and failed readback stop before any deployment', async () => {
  const service = snapshot([
    { revisionName: old, percent: 95 },
    { revisionName: next, percent: 5 },
  ]);
  for (const resource of [
    { spec: { containers: [{ env: [{ name: 'API_DB_DRIVER', value: 'node-postgres' }] }] } },
    {
      spec: { containers: [{ env: [{ name: 'API_DB_DRIVER', value: 'synthetic-secret-value' }] }] },
    },
    {
      spec: { containers: [{ env: [{ name: 'API_DB_DRIVER', valueFrom: { secretKeyRef: {} } }] }] },
    },
    {
      spec: {
        containers: [
          {
            env: [
              { name: 'API_DB_DRIVER', value: 'postgres-js' },
              { name: 'API_DB_DRIVER', value: 'postgres-js' },
            ],
          },
        ],
      },
    },
    {},
    null,
  ]) {
    const h = harness();
    h.options.run = async (command) => {
      h.calls.push(command);
      if (command[1] === 'services') return JSON.stringify(service);
      if (command[3] === old) return JSON.stringify({ spec: { containers: [{}] } });
      if (resource === null) throw new Error('synthetic read failure');
      return JSON.stringify(resource);
    };
    await assert.rejects(
      deployApi(h.options),
      (error) => !error.message.includes('synthetic-secret-value'),
    );
    assert.ok(!h.calls.some((c) => c[1] === 'deploy' || c.includes('update-traffic')));
    assert.equal(h.smokes.length, 0);
  }
});

test('absent driver means postgres-js, but cannot overwrite an opted-in serving revision', async () => {
  const run = async () => JSON.stringify({ spec: { containers: [{}] } });
  await assertServingDriver({ service: initial, expected: 'postgres-js', scope: [], run });
  await assert.rejects(
    assertServingDriver({ service: initial, expected: 'node-postgres', scope: [], run }),
    /differs/,
  );
});

test('deployment rejects missing, repeated, unknown or conflicting driver declarations', async () => {
  for (const envArgs of [
    [],
    ['--set-env-vars=NODE_ENV=production'],
    ['--set-env-vars=API_DB_DRIVER='],
    ['--set-env-vars=API_DB_DRIVER=postgres-js,API_DB_DRIVER=node-postgres'],
    ['--set-env-vars=API_DB_DRIVER=synthetic-secret-value'],
    ['--set-env-vars=API_DB_DRIVER=postgres-js', '--set-env-vars=API_DB_DRIVER=node-postgres'],
    ['--set-env-vars=API_DB_DRIVER=postgres-js', '--update-env-vars=API_DB_DRIVER=node-postgres'],
    ['--set-env-vars=API_DB_DRIVER=postgres-js', '--env-vars-file=synthetic.yaml'],
    ['--set-env-vars=API_DB_DRIVER=postgres-js', '--update-secrets=API_DB_DRIVER=synthetic:latest'],
  ]) {
    const h = harness();
    h.options.args = [...args.slice(0, 3), ...envArgs];
    await assert.rejects(
      deployApi(h.options),
      (error) => !error.message.includes('synthetic-secret-value'),
    );
    assert.ok(!h.calls.some((c) => c[1] === 'deploy' || c.includes('update-traffic')));
  }
});

test('staged driver mismatch never receives traffic', async () => {
  const h = harness();
  const run = h.options.run;
  h.options.run = async (command) => {
    if (command[1] === 'revisions' && command[3] === next) {
      h.calls.push(command);
      return JSON.stringify({
        spec: { containers: [{ env: [{ name: 'API_DB_DRIVER', value: 'node-postgres' }] }] },
      });
    }
    return run(command);
  };
  await assert.rejects(deployApi(h.options), /Staged API driver differs/);
  assert.equal(h.smokes.length, 0);
  assert.ok(!h.calls.some((c) => c.some((a) => a.startsWith('--to-revisions='))));
});

test('serving traffic changes during smoke cannot be overwritten by promotion', async () => {
  const h = harness();
  const run = h.options.run;
  h.options.run = async (command) => {
    const result = await run(command);
    if (command[1] === 'services' && command.includes('describe') && h.smokes.length) {
      return JSON.stringify(snapshot([{ revisionName: 'declutrmail-api-external', percent: 100 }]));
    }
    return result;
  };
  await assert.rejects(
    deployApi({ ...h.options, firstActivationRollback: 'declutrmail-api-original=100' }),
    /rollback could not be verified/,
  );
  assert.ok(!h.calls.some((c) => c.some((a) => a.startsWith('--to-revisions='))));
});

test('workflow keeps the verified API selector and runs preflight before build and worker release', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/deploy-cloud-run.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /API_DB_DRIVER: node-postgres/);
  assert.match(workflow, /API_DB_DRIVER=\$API_DB_DRIVER/);
  assert.ok(workflow.indexOf('--check-driver=') < workflow.indexOf('docker build --platform'));
  assert.ok(
    workflow.indexOf('--check-driver=') <
      workflow.indexOf('node scripts/release-pool.mjs declutrmail-worker-pool'),
  );
  const worker = workflow.slice(
    workflow.indexOf('node scripts/release-pool.mjs declutrmail-worker-pool'),
    workflow.indexOf('- name: Deploy declutrmail-api'),
  );
  assert.doesNotMatch(worker, /API_DB_DRIVER=/);
});
test('failed recovery evidence rolls the API back after successful HTTP smoke', async () => {
  const h = harness();
  await assert.rejects(
    deployApi({
      ...h.options,
      verifyRecovery: async (rev) => {
        assert.equal(rev, next);
        throw Error('missing sweep');
      },
    }),
    /missing sweep/,
  );
  assert.ok(h.calls.some((c) => c.includes('--to-revisions=' + old + '=100')));
  assert.ok(h.calls.at(-1).includes('--remove-tags=verify-test'));
});
test('first CPU activation restores pre-verification timer on failure', async () => {
  const h = harness({ smokeFailure: 2 });
  await assert.rejects(
    deployApi({ ...h.options, firstActivationRollback: 'declutrmail-api-original=100' }),
    /smoke failed/,
  );
  assert.ok(h.calls.some((c) => c.includes('--to-revisions=declutrmail-api-original=100')));
});
