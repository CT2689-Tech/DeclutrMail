import { serviceState, allocation } from '../../scripts/release-pool.mjs';
import { workerPreflight } from './worker-pool-preflight.mjs';
import { pathToFileURL } from 'node:url';
import { finiteNumber, gcpSend } from '../../scripts/infra-observability.mjs';
const project = 'declutrmail-ai-prod';
const roles = { api: 'us-central1', worker: 'us-west1' };

// A revision with its own minimum can incur charges without a traffic percentage.
// Never automatically retire a tag. A worker could be holding an active job.
export function checkService(service, role) {
  const entries = service.trafficStatuses;
  const target = entries?.[0];
  if (
    !service.generation ||
    service.observedGeneration !== service.generation ||
    service.reconciling ||
    service.terminalCondition?.state !== 'CONDITION_SUCCEEDED' ||
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    target?.percent !== 100 ||
    target.tag ||
    !new RegExp('^declutrmail-' + role + '-[a-z0-9-]+$').test(target.revision)
  )
    throw new Error('Unverified routing');
}

// Skip yesterday for export lag. Gross avoids the early-month free tier masking a leak.
export function sql(table) {
  if (
    !/^declutrmail-ai-prod\.billing_ops\.gcp_billing_export_resource_v1_[A-Za-z0-9_]+$/.test(table)
  )
    throw new Error('Unknown export');
  return `SELECT COUNT(DISTINCT DATE(usage_start_time)), COUNTIF(currency IS NULL OR currency != 'USD'),
 TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), MAX(export_time), HOUR),
 SUM(CAST(cost AS NUMERIC)),
 SUM(IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c),0))
 FROM \`${table}\`
 WHERE project.id='declutrmail-ai-prod' AND service.description='Cloud Run'
 AND _PARTITIONTIME >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 12 DAY))
 AND usage_start_time >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 8 DAY))
 AND usage_start_time < TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 1 DAY))`;
}

export function analyze(result) {
  if (!result.jobComplete || result.rows?.length !== 1 || result.rows[0].f.length !== 5)
    throw new Error('Missing usage');
  const [days, invalid, age, gross, credits] = result.rows[0].f.map(({ v }) =>
    finiteNumber(v, 'usage'),
  );
  if (days !== 7 || invalid || age < 0 || age > 72 || gross <= 0)
    throw new Error('Incomplete usage');
  const projected = Math.round(((gross * 31) / 7) * 100) / 100;
  return { projected, net: Math.round((gross + credits) * 100) / 100, over: projected >= 50 };
}

export async function audit(send, mode, log = console.log) {
  let ok = true;
  let worker;
  for (const [role, region] of Object.entries(roles)) {
    try {
      const url =
        'https://run.googleapis.com/v2/projects/' +
        project +
        '/locations/' +
        region +
        '/services/declutrmail-' +
        role;
      const service = await send(url);
      checkService(service, role);
      if (role === 'worker') {
        if (!serviceState(service).stopped) throw Error('Legacy worker still enabled');
        worker = allocation(
          await send(
            url.replace('/services/declutrmail-worker', '/workerPools/declutrmail-worker-pool'),
          ),
        );
      }
      log(role + ' routing OK');
    } catch {
      log(
        '::error::Check ' +
          role +
          ' routing and permissions. Expected one untagged, settled revision at 100%.',
      );
      ok = false;
    }
  }
  if (mode === 'routes') return ok;
  if (mode === 'preflight') {
    if (!(await workerPreflight(send, worker, log))) ok = false;
  }
  try {
    const result = analyze(
      await send(
        'https://bigquery.googleapis.com/bigquery/v2/projects/' + project + '/queries',
        'POST',
        {
          query: sql(process.env.GCP_BILLING_EXPORT_TABLE),
          useLegacySql: false,
          location: 'US',
          timeoutMs: 20000,
          maximumBytesBilled: '268435456',
        },
      ),
    );
    log(
      'Cloud Run 7 days net $' +
        result.net.toFixed(2) +
        ', 31 days projected before credits $' +
        result.projected.toFixed(2),
    );
    if (result.over)
      log('::warning::Cloud Run projects at or above $50 before credits. Check resource usage.');
    if (result.projected > 4.5 * 31) {
      log('::error::Cloud Run exceeds the $4.50/day sustained spending alarm.');
      ok = false;
    }
  } catch {
    log('::error::Missing, stale or incomplete Cloud Run charges. Check export coverage.');
    ok = false;
  }
  return ok;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!(await audit(gcpSend(), process.argv[2]))) process.exitCode = 1;
  } catch {
    console.error('Cloud Run cost check could not authenticate');
    process.exitCode = 1;
  }
}
