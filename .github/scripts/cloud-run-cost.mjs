import { digest, spending, recoveryHealth } from './cloud-run-cost-digest.mjs';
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
export function sql(table, daily = false) {
  if (
    !/^declutrmail-ai-prod\.billing_ops\.gcp_billing_export_resource_v1_[A-Za-z0-9_]+$/.test(table)
  )
    throw new Error('Unknown export');
  const start = daily
    ? "IF(CURRENT_DATE() BETWEEN DATE '2027-01-09' AND DATE '2027-01-12', DATE '2027-01-01', DATE_SUB(CURRENT_DATE(), INTERVAL 8 DAY))"
    : 'DATE_SUB(CURRENT_DATE(), INTERVAL 8 DAY)';
  return `SELECT ${daily ? 'DATE(usage_start_time)' : 'COUNT(DISTINCT DATE(usage_start_time))'}, COUNTIF(currency IS NULL OR currency != 'USD'),
 TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), MAX(export_time), HOUR),
 SUM(CAST(cost AS NUMERIC)),
 SUM(IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) c),0))${daily ? ', COUNT(DISTINCT TIMESTAMP_TRUNC(usage_start_time, HOUR))' : ''}
 FROM \`${table}\`
 WHERE project.id='declutrmail-ai-prod' AND service.description='Cloud Run'
 AND _PARTITIONTIME >= TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 12 DAY))
 AND usage_start_time >= TIMESTAMP(${start})
 AND usage_start_time < TIMESTAMP(DATE_SUB(CURRENT_DATE(), INTERVAL 1 DAY))${daily ? ' GROUP BY 1 ORDER BY 1' : ''}`;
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

export async function audit(send, mode, log = console.log, publish = false) {
  let ok = true;
  let worker, api, billing;
  const daily = mode === 'daily' || mode === 'preview';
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
      if (role === 'api') api = service.trafficStatuses[0].revision;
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
    const response = await send(
      'https://bigquery.googleapis.com/bigquery/v2/projects/' + project + '/queries',
      'POST',
      {
        query: sql(process.env.GCP_BILLING_EXPORT_TABLE, daily),
        ...(mode === 'preview' ? { dryRun: true } : {}),
        useLegacySql: false,
        location: 'US',
        timeoutMs: 20000,
        maximumBytesBilled: '268435456',
      },
    );
    if (mode === 'preview') {
      if (
        !response.jobComplete ||
        !Number.isFinite(Number(response.totalBytesProcessed)) ||
        Number(response.totalBytesProcessed) > 268435456
      )
        throw Error();
      log('Daily query dry run passed');
    } else {
      if (daily) billing = spending(response);
      const result = daily ? billing.week : analyze(response);
      log(
        'Cloud Run 7 days net $' +
          result.net.toFixed(2) +
          ', 31 days projected before credits $' +
          result.projected.toFixed(2),
      );
      if (daily ? billing.current?.over : result.over)
        log('::warning::Cloud Run projects at or above $50 before credits. Check resource usage.');
      if (result.projected > 4.5 * 31) {
        log('::error::Cloud Run exceeds the $4.50/day sustained spending alarm.');
        ok = false;
      }
    }
  } catch {
    ok = false;
    log('::error::Missing, stale or incomplete Cloud Run charges. Check export coverage.');
  }
  if (daily) {
    let healthy = Boolean(api && worker);
    if (healthy)
      try {
        await recoveryHealth(send, api, worker);
        log('Recurring checkout recovery confirmed on API and pool');
      } catch {
        healthy = false;
      }
    if (!healthy) {
      ok = false;
      log('::error::Cloud Run health evidence incomplete');
    }
    try {
      const outcome = await digest(send, {
        billing,
        healthy,
        publish: publish && mode === 'daily',
      });
      log('Cloud Run admin notification ' + outcome);
    } catch {
      ok = false;
      log('::error::Cloud Run admin notification unavailable');
    }
  }
  return ok;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2];
    const scheduled =
      process.env.GITHUB_EVENT_NAME === 'schedule' &&
      process.env.GITHUB_REF === 'refs/heads/main' &&
      process.env.GITHUB_REPOSITORY === 'CT2689-Tech/DeclutrMail';
    if (mode === 'daily' && !scheduled) throw Error();
    if (!(await audit(gcpSend(), mode, console.log, scheduled))) process.exitCode = 1;
  } catch {
    console.error('Cloud Run cost check could not authenticate');
    process.exitCode = 1;
  }
}
