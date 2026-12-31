// Scheduled Cloud Run guard only. Reuse the verified ops email channel and
// log condition. Isolate deduplication from the independent vendor digest.
import { contains, listAll } from '../../scripts/alert-email-routing.mjs';
import {
  dailyWarningPolicy,
  DIGEST_POLICY,
  notificationPolicy,
} from '../../scripts/alert-notification-policy.mjs';
import { finiteNumber } from '../../scripts/infra-observability.mjs';
import { events } from '../../scripts/executor-rollout.mjs';

const project = 'declutrmail-ai-prod';
const logName = 'projects/' + project + '/logs/declutrmail-alert-digest';
const logging = 'https://logging.googleapis.com/v2/entries:';
const dayMs = 86400000;
const date = (t) => new Date(t).toISOString().slice(0, 10);
const first = Date.parse('2027-01-01T00:00:00Z');
const reportDay = first + 8 * dayMs;
const money = (n) => '$' + n.toFixed(2);
const check = (condition) => {
  if (!condition) throw Error('Incomplete Cloud Run evidence');
};

// The daily job uses one bounded query with the same columns and partition
// limit as the cost guard. Keep daily totals private, including credit amounts.
export function spending(result, now = Date.now()) {
  check(result.jobComplete && !result.pageToken && result.rows?.length);
  const today = Date.parse(date(now));
  const byDay = new Map();
  for (const row of result.rows) {
    const [day, invalid, age, gross, credits, hours] = row.f.map((c) => c.v);
    check(row.f.length === 6 && /^\d{4}-\d\d-\d\d$/.test(day) && !byDay.has(day));
    check(finiteNumber(invalid, 'currency') === 0 && finiteNumber(hours, 'hours') === 24);
    const charge = finiteNumber(gross, 'gross'),
      discount = finiteNumber(credits, 'credits'),
      lag = finiteNumber(age, 'age');
    check(charge > 0 && lag >= 0);
    byDay.set(day, { charge, discount, lag });
  }
  function summarize(start, stop) {
    let gross = 0,
      credits = 0;
    for (let d = start; d < stop; d += dayMs) {
      const r = byDay.get(date(d));
      check(r);
      gross += r.charge;
      credits += r.discount;
    }
    const days = (stop - start) / dayMs;
    check(days > 0);
    const projected = (31 * gross) / days;
    return {
      from: date(start),
      through: date(stop - dayMs),
      days,
      gross,
      credits,
      net: gross + credits,
      projected,
      over: projected >= 50,
    };
  }
  const stop = today - dayMs;
  const week = summarize(today - 8 * dayMs, stop);
  check(byDay.get(week.through).lag <= 72);
  // Pre-cutover days are never evidence of new overspend.
  const current = stop > first ? summarize(Math.max(today - 8 * dayMs, first), stop) : null;
  const january =
    today >= reportDay && today <= reportDay + 3 * dayMs
      ? summarize(first, first + 7 * dayMs)
      : null;
  return { week, current, january };
}

export function figures(x) {
  return (
    x.from +
    ' to ' +
    x.through +
    ' UTC. Gross ' +
    money(x.gross) +
    ', credits ' +
    money(x.credits) +
    ', net ' +
    money(x.net) +
    '. Daily gross ' +
    money(x.gross / x.days) +
    '. 31-day projection before credits ' +
    money(x.projected) +
    ' (' +
    money(Math.abs(x.projected - 50)) +
    (x.over ? ' at or above' : ' below') +
    ' the $50 target).'
  );
}

export async function recoveryHealth(send, api, pool, now = Date.now()) {
  const checks = [
    [api, 'billing.checkout_recovery.completed', 'billing.checkout_recovery.failed'],
    [pool, 'worker.checkout_recovery_ack', 'worker.checkout_recovery_failed'],
  ];
  for (const [revision, success, failure] of checks) {
    const rows = await events(
      revision,
      now - 600000,
      [success, failure, 'worker.ownership_lost', 'worker.boot_failed'],
      send,
    );
    const good = rows.filter(
      (e) => e.kind === success && (revision !== api || e.mode === 'request'),
    );
    check(
      rows.length === good.length &&
        good.length >= 2 &&
        good.at(-1).at >= now - 180000 &&
        good.at(-1).at - good[0].at >= 45000,
    );
    if (revision === pool)
      check(good[0].instance && good.every((e) => e.instance === good[0].instance));
  }
}

async function seen(send, filter, since) {
  const tokens = new Set();
  let pageToken;
  do {
    const r = await send(logging + 'list', 'POST', {
      resourceNames: ['projects/' + project],
      filter:
        'logName="' +
        logName +
        '" AND timestamp>="' +
        since +
        'T00:00:00Z" AND jsonPayload.kind="ops.alert_daily_summary" AND ' +
        filter,
      orderBy: 'timestamp desc',
      pageSize: 1,
      pageToken,
    });
    if (r.entries?.length) return true;
    pageToken = r.nextPageToken;
    check(!tokens.has(pageToken) && tokens.size < 10);
    tokens.add(pageToken);
  } while (pageToken);
  return false;
}

async function verifyRoute(send) {
  const channels = await listAll(send, 'notificationChannels');
  const admins = channels.filter(
    (c) =>
      c.type === 'email' &&
      c.enabled !== false &&
      c.labels?.email_address === 'admin@declutrmail.ai',
  );
  const inventory = await listAll(send, 'alertPolicies');
  const policies = inventory.filter((p) => p.displayName === DIGEST_POLICY);
  const d = policies[0];
  check(
    admins.length === 1 &&
      policies.length === 1 &&
      d.userLabels?.delivery_verified === 'true' &&
      d.notificationChannels?.length === 1 &&
      d.notificationChannels[0] === admins[0].name &&
      contains(
        d,
        notificationPolicy(
          { ...dailyWarningPolicy(), enabled: true, combiner: 'OR' },
          admins[0].name,
        ),
      ),
  );
  // These detectors send through the existing watchdog or page directly.
  // Surface disabled protection without duplicating their incident emails.
  return [
    ['API sustained high latency', 'daily'],
    ['Cloud Run memory pressure', 'daily'],
    ['API sustained server errors', 'immediate'],
    ['API unavailable', 'immediate'],
    ['API not ready', 'immediate'],
    ['worker heartbeat stale', 'immediate'],
  ].every(([name, route]) =>
    inventory.some(
      (p) =>
        p.displayName === 'DeclutrMail ' + name &&
        p.enabled === true &&
        p.userLabels?.notification_route === route &&
        (route === 'daily' || p.notificationChannels?.includes(admins[0].name)),
    ),
  );
}

// The first complete January week is a requested report even under budget.
// The daily notice and the one-time report share one entry on January 9.
// Missing data leaves the report key free for the next scheduled retry.
export async function digest(send, { billing, healthy, now = Date.now(), publish = false }) {
  const covered = await verifyRoute(send);
  const today = date(now);
  const pending = now >= reportDay && now < reportDay + 4 * dayMs;
  const reportFilter = 'jsonPayload.januaryReview=true';
  const dailyKey = 'cloud-run-' + today;
  const report = pending && !(await seen(send, reportFilter, '2027-01-09'));
  if (covered && !report && billing && !billing.current?.over && healthy) return 'quiet';
  if (await seen(send, 'jsonPayload.day="' + dailyKey + '"', today)) return 'already published';
  const include = report && billing?.january;
  const lines = ['DeclutrMail Cloud Run ' + today + ' UTC.'];
  if (include) lines.push('January billing review.', figures(include));
  else if (report) lines.push('January 1-7 billing incomplete. Retry pending.');
  if (!billing) lines.push('Billing unavailable. Inspect the Cloud Run cost guard.');
  else if (
    billing.current &&
    (!include || (billing.current.over && billing.current.from !== include.from))
  )
    lines.push(figures(billing.current));
  else if (!billing.current) lines.push('No complete post-cutover billing days yet.');
  lines.push(
    healthy
      ? 'API routing, worker allocation and recent checkout recovery verified.'
      : 'Check API routing, worker allocation and checkout recovery. Verification failed.',
  );
  if (!covered)
    lines.push('Inspect latency, memory, availability, error and heartbeat alert coverage.');
  if (!publish) return 'preview';
  const entry = {
    insertId: 'declutrmail-' + dailyKey,
    severity: 'WARNING',
    jsonPayload: {
      kind: 'ops.alert_daily_summary',
      day: dailyKey,
      januaryReview: Boolean(include),
      warningCount: 1,
      summary: lines.join(' '),
    },
  };
  await send(logging + 'write', 'POST', {
    logName,
    resource: { type: 'global', labels: { project_id: project } },
    entries: [entry],
  });
  return include ? 'January report submitted' : 'warning submitted';
}
