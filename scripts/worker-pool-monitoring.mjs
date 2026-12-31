import { setTimeout as delay } from 'node:timers/promises';
// Extend existing production observability without creating policies, metrics,
// notification routes, dashboards or service accounts. Default is a dry run.
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { gcpSend } from './infra-observability.mjs';

const project = 'projects/declutrmail-ai-prod';
const original = 'resource.type="cloud_run_revision"';
const worker = 'resource.labels.service_name="declutrmail-worker"';
const api = 'resource.labels.service_name="declutrmail-api"';
const pool =
  'resource.type="cloud_run_worker_pool" AND resource.labels.worker_pool_name="declutrmail-worker-pool"';
const prom = 'monitored_resource="cloud_run_revision",service_name="declutrmail-worker"';
const promPool =
  'monitored_resource="cloud_run_worker_pool",worker_pool_name="declutrmail-worker-pool"';
const scoped = (f) =>
  f.includes(original) && !f.includes(pool) && (!f.includes(api) || f.includes(worker));
function poolFilter(f) {
  const result = f
    .replace(original + ' AND (' + api + ' OR ' + worker + ')', pool)
    .replace(original + ' AND ' + worker, pool)
    .replace(original, pool);
  if (result.includes('resource.labels.service_name') || !result.includes(pool))
    throw Error('Unexpected monitored resource');
  return result;
}
export function expandMetric(filter) {
  return scoped(filter) ? '(' + filter + ') OR (' + poolFilter(filter) + ')' : filter;
}
function groups(t) {
  for (const a of [t.aggregation, t.secondaryAggregation, ...(t.aggregations ?? [])])
    if (a?.groupByFields)
      a.groupByFields = a.groupByFields.map((x) =>
        x === 'resource.label.service_name' ? 'resource.label.worker_pool_name' : x,
      );
}
export function expandConditions(conditions, scheduler = 'preserve') {
  // This existing policy already uses five of six condition slots. Switch
  // its five filters together on confirmed activation, preserving thresholds.
  if (
    conditions.length === 5 &&
    conditions.every((c) => c.conditionThreshold?.filter.includes('/ops_scheduler_success_'))
  ) {
    const next = structuredClone(conditions);
    for (const { conditionThreshold: t } of next) {
      if (scheduler === 'pool' && scoped(t.filter)) {
        t.filter = poolFilter(t.filter);
        groups(t);
      }
      if (scheduler === 'service' && t.filter.includes(pool)) {
        t.filter = t.filter.replace(pool, original + ' AND ' + worker);
        for (const a of t.aggregations)
          a.groupByFields = a.groupByFields?.map((x) =>
            x === 'resource.label.worker_pool_name' ? 'resource.label.service_name' : x,
          );
      }
    }
    return next;
  }
  const result = structuredClone(conditions);
  for (const c of result.slice()) {
    const q = c.conditionPrometheusQueryLanguage;
    if (q?.query.includes(prom) && !q.query.includes(promPool)) {
      // Absence requires both resource types to be silent.
      const op = q.query.startsWith('absent_over_time(') ? ' and on() ' : ' or ';
      if (q.query.includes('user_ops_collection_completed')) {
        // Preserve each expected source and the existing uptime suppression.
        q.query = q.query.replace(
          /(increase|absent_over_time)\(logging_googleapis_com:user_ops_collection_completed\{[^}]+\}\[20m\]\)/g,
          (term, fn) =>
            '(' +
            term +
            (fn === 'increase' ? ' or ' : ' and on() ') +
            term.replace(prom, promPool) +
            ')',
        );
        if (!q.query.includes(promPool)) throw Error('Unexpected collector query');
      } else q.query = '(' + q.query + ')' + op + '(' + q.query.replaceAll(prom, promPool) + ')';
    }
    const filter = c.conditionThreshold?.filter;
    if (!filter || !scoped(filter)) continue;
    const next = poolFilter(filter);
    if (result.some((other) => other.conditionThreshold?.filter === next)) continue;
    const extra = structuredClone(c);
    delete extra.name;
    extra.displayName = c.displayName + ' (worker pool)';
    extra.conditionThreshold.filter = next;
    groups(extra.conditionThreshold);
    result.push(extra);
  }
  return result;
}
export function expandDashboard(source) {
  const d = structuredClone(source);
  for (const w of d.gridLayout.widgets) {
    const sets = w.xyChart?.dataSets ?? [];
    for (const ds of sets.slice()) {
      const f = ds.timeSeriesQuery?.timeSeriesFilter?.filter;
      if (!f || !scoped(f)) continue;
      const next = poolFilter(f);
      if (sets.some((s) => s.timeSeriesQuery?.timeSeriesFilter?.filter === next)) continue;
      const copy = structuredClone(ds),
        t = copy.timeSeriesQuery.timeSeriesFilter;
      t.filter = next;
      groups(t);
      sets.push(copy);
    }
    if (w.logsPanel?.filter) w.logsPanel.filter = expandMetric(w.logsPanel.filter);
  }
  return d;
}
export async function reconcile(apply = false, send = gcpSend(), scheduler = 'preserve') {
  const logging = 'https://logging.googleapis.com/v2/' + project + '/metrics';
  const monitoring = 'https://monitoring.googleapis.com/v3/';
  const dashboards = 'https://monitoring.googleapis.com/v1/';
  const counts = { metrics: 0, policies: 0, dashboards: 0 };
  async function list(url, key) {
    const values = [];
    let cursor = '';
    for (let i = 0; i < 20; i++) {
      const response = await send(url + (cursor ? '?pageToken=' + encodeURIComponent(cursor) : ''));
      values.push(...(response[key] ?? []));
      if (!response.nextPageToken && values.length) return values;
      if (!response.nextPageToken) break;
      cursor = response.nextPageToken;
    }
    throw Error('Incomplete monitoring inventory');
  }
  const metrics = await list(logging, 'metrics');
  const policies = await list(monitoring + project + '/alertPolicies', 'alertPolicies');
  const boards = (await list(dashboards + project + '/dashboards', 'dashboards')).filter(
    (d) => d.displayName === 'DeclutrMail — infrastructure, cost and recovery',
  );
  if (boards.length !== 1) throw Error('Dashboard scope');
  for (const m of metrics) {
    const filter = expandMetric(m.filter);
    if (filter === m.filter) continue;
    counts.metrics++;
    if (!apply) continue;
    const url = logging + '/' + m.name;
    const current = await send(url);
    if (current.updateTime !== m.updateTime || current.filter !== m.filter)
      throw Error('Metric changed');
    const body = { ...current, filter };
    for (const key of ['createTime', 'updateTime', 'resourceName']) delete body[key];
    await send(url, 'PUT', body);
    const updated = await send(url);
    if (
      updated.filter !== filter ||
      !isDeepStrictEqual(current.labelExtractors, updated.labelExtractors) ||
      current.valueExtractor !== updated.valueExtractor
    )
      throw Error('Metric readback');
  }
  // Cloud Monitoring may lag Logging. Do not change alert conditions
  // while a metric is still rejected for the new resource type.
  let queried = false;
  if (apply)
    for (const policy of policies) {
      if (isDeepStrictEqual(policy.conditions, expandConditions(policy.conditions, scheduler)))
        continue;
      for (const condition of expandConditions(policy.conditions, scheduler)) {
        const query = condition.conditionPrometheusQueryLanguage?.query;
        if (!query?.includes(promPool)) continue;
        if (queried) await delay(18000);
        queried = true;
        const check = await send(
          'https://monitoring.googleapis.com/v1/' +
            project +
            '/location/global/prometheus/api/v1/query?' +
            new URLSearchParams({ query }),
        );
        if (check.status !== 'success' || check.warnings?.length)
          throw Error('Prometheus validation failed');
      }
    }
  for (const policy of policies) {
    const conditions = expandConditions(policy.conditions, scheduler);
    if (isDeepStrictEqual(conditions, policy.conditions)) continue;
    if (policy.combiner !== 'OR' || conditions.length > 6) throw Error('Unexpected combiner');
    counts.policies++;
    if (!apply) continue;
    const url = monitoring + policy.name;
    if (!isDeepStrictEqual((await send(url)).conditions, policy.conditions))
      throw Error('Policy changed');
    await send(url + '?updateMask=conditions', 'PATCH', { name: policy.name, conditions });
    const after = await send(url);
    if (
      !isDeepStrictEqual(after.notificationChannels, policy.notificationChannels) ||
      after.enabled !== policy.enabled ||
      after.conditions.length !== conditions.length ||
      !conditions.every((c) =>
        after.conditions.some((a) => isDeepStrictEqual(a, { ...c, name: a.name })),
      )
    )
      throw Error('Policy readback');
  }
  const prior = boards[0],
    target = expandDashboard(prior);
  if (!isDeepStrictEqual(prior, target)) {
    counts.dashboards++;
    const url = dashboards + prior.name;
    await send(url + '?validateOnly=true', 'PATCH', target);
    if (apply) {
      await send(url, 'PATCH', target);
      const updated = await send(url);
      if (!isDeepStrictEqual(updated, expandDashboard(updated))) throw Error('Dashboard readback');
    }
  }
  return counts;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const apply = process.argv[2] === '--apply';
    const scheduler = process.argv.includes('--scheduler-pool')
      ? 'pool'
      : process.argv.includes('--scheduler-service')
        ? 'service'
        : 'preserve';
    if (apply && scheduler !== 'preserve') {
      const { inspect } = await import('./release-pool.mjs');
      if (Boolean((await inspect()).revision) !== (scheduler === 'pool'))
        throw Error('Wrong scheduler target');
    }
    const counts = await reconcile(apply, undefined, scheduler);
    console.log(apply ? 'Updated' : 'Pending', counts);
    if (process.argv[2] === '--check' && Object.values(counts).some(Boolean)) process.exitCode = 1;
  } catch (err) {
    const status = /HTTP ([45]\d\d)\b/.exec(err.message);
    console.error(
      status ? 'Monitoring operation failed ' + status[1] : 'Monitoring verification failed',
    );
    process.exitCode = 1;
  }
}
