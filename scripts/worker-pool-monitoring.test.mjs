import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandConditions,
  expandMetric,
  expandDashboard,
  reconcile,
} from './worker-pool-monitoring.mjs';
const r = 'resource.type="cloud_run_revision"',
  a = 'resource.labels.service_name="declutrmail-api"',
  w = 'resource.labels.service_name="declutrmail-worker"';
const prom = 'monitored_resource="cloud_run_revision",service_name="declutrmail-worker"';
const selector =
  'logging_googleapis_com:user_ops_collection_completed{' +
  prom +
  ',source="queue",queue="initial-sync"}[20m]';
const condition = {
  name: 'existing',
  displayName: 'test',
  conditionThreshold: {
    thresholdValue: 2,
    filter:
      'metric.type="logging.googleapis.com/user/ops_scheduler_success_age" AND ' + r + ' AND ' + w,
    aggregations: [{ groupByFields: ['resource.label.service_name', 'metric.label.worker'] }],
  },
};
test('worker, mixed and generic log selectors retain the original and scope the addition', () => {
  for (const s of [r, r + ' AND ' + w, r + ' AND (' + a + ' OR ' + w + ')']) {
    const f = s + ' AND jsonPayload.kind="fixed"';
    const result = expandMetric(f);
    assert.ok(result.startsWith('(' + f + ') OR (resource.type="cloud_run_worker_pool"'));
    assert.equal(result.split('jsonPayload.kind').length, 3);
    assert.equal(result, expandMetric(result));
  }
  assert.equal(expandMetric(r + ' AND ' + a), r + ' AND ' + a);
});
test('OR thresholds retain service conditions with a new unnamed equivalent and revised grouping', () => {
  const out = expandConditions([condition]);
  assert.deepEqual(out[0], condition);
  assert.equal(out[1].name, undefined);
  assert.deepEqual(out[1].conditionThreshold.aggregations[0].groupByFields, [
    'resource.label.worker_pool_name',
    'metric.label.worker',
  ]);
  assert.deepEqual(expandConditions(out), out);
  const scheduler = Array(5).fill(condition);
  const migrated = expandConditions(scheduler, 'pool');
  assert.equal(migrated.length, 5);
  assert.match(migrated[0].conditionThreshold.filter, /worker_pool_name/);
  assert.deepEqual(expandConditions(migrated, 'service'), scheduler);
});
test('collector absence requires both missing per source and preserves the suppression', () => {
  for (const [query, op] of [
    ['absent_over_time(m{' + prom + '}[45m])', ' and on() '],
    ['sum(increase(m{' + prom + '}[15m])) > 0', ' or '],
    [
      'sum(increase(' + selector + ')) or absent_over_time(' + selector + ') unless on() ready',
      ' and on() ',
    ],
  ]) {
    const c = expandConditions([{ conditionPrometheusQueryLanguage: { query } }]);
    const out = c[0].conditionPrometheusQueryLanguage.query;
    assert.ok(out.includes(op) && out.includes('worker_pool_name'));
    if (query.includes('unless'))
      assert.ok(out.endsWith('unless on() ready') && out.includes(' or increase('));
    assert.deepEqual(expandConditions(c), c);
  }
});
test('dashboard keeps original data and labels, no duplicate datasets on retry', () => {
  const ds = {
    timeSeriesQuery: { timeSeriesFilter: { filter: condition.conditionThreshold.filter } },
  };
  const d = { gridLayout: { widgets: [{ xyChart: { dataSets: [ds] } }] } };
  const expanded = expandDashboard(d);
  assert.equal(expanded.gridLayout.widgets[0].xyChart.dataSets.length, 2);
  assert.deepEqual(expandDashboard(expanded), expanded);
});
test('dry run follows later pages, issues validation only and skips API-only conditions', async () => {
  const calls = [];
  const send = async (url, verb = 'GET') => {
    calls.push(verb);
    if (url.endsWith('/metrics')) return { metrics: [{ filter: r }] };
    if (url.endsWith('/alertPolicies')) return { alertPolicies: [], nextPageToken: 'next' };
    if (url.endsWith('=next'))
      return { alertPolicies: [{ conditions: [condition], combiner: 'OR' }] };
    return {
      dashboards: [
        {
          displayName: 'DeclutrMail — infrastructure, cost and recovery',
          gridLayout: { widgets: [] },
        },
      ],
    };
  };
  assert.deepEqual(await reconcile(false, send), { metrics: 1, policies: 1, dashboards: 0 });
  assert.deepEqual(calls, ['GET', 'GET', 'GET', 'GET']);
});
