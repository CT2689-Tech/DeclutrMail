#!/usr/bin/env node
/**
 * Weekly numbers report: signups, connected mailboxes, syncs, actions,
 * errors and PostHog events, emailed to the founder once a week.
 *
 * Read-only and aggregate-only. Every number is a count; no address, name,
 * subject, sender, mailbox id or user id is ever selected, so none can reach
 * the report. This repository is public, and so are Actions logs: the
 * numbers go ONLY to the email. The log carries section names and
 * OK/UNVERIFIED, never a figure. `WEEKLY_REPORT_DRY_RUN=true` prints the
 * report to stdout for a local run.
 *
 * A source that cannot be read prints UNVERIFIED by name in the email and
 * fails the run (exit 1). A zero is never invented for a source that
 * returned nothing (CLAUDE.md 8.4).
 *
 * Env:
 *   SUPABASE_SESSION_DSN         database counts, via psql, read-only session
 *   SENTRY_AUTH_TOKEN + SENTRY_ORG   accepted error events
 *   POSTHOG_API_KEY + POSTHOG_PROJECT_ID (+ POSTHOG_HOST)   event counts
 *   RESEND_API_KEY               delivery
 *   WEEKLY_REPORT_TO             recipient, default admin@declutrmail.ai
 *                                (the ops address already in the repo)
 */
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const TIMEOUT_MS = 20_000;
const FROM = 'DeclutrMail <hello@send.declutrmail.com>';
const DEFAULT_TO = 'admin@declutrmail.ai';

// One read-only statement. Counts only.
export const DB_SQL = `SELECT json_build_object(
  'signups_7d', (SELECT count(*) FROM users WHERE created_at >= now() - interval '7 days'),
  'signups_total', (SELECT count(*) FROM users),
  'mailboxes_connected_7d', (SELECT count(*) FROM mailbox_accounts WHERE created_at >= now() - interval '7 days'),
  'mailboxes_active', (SELECT count(*) FROM mailbox_accounts WHERE status = 'active'),
  'syncs_succeeded_7d', (SELECT count(*) FROM sync_runs WHERE status = 'succeeded' AND finished_at >= now() - interval '7 days'),
  'syncs_failed_7d', (SELECT count(*) FROM sync_runs WHERE status = 'failed' AND finished_at >= now() - interval '7 days'),
  'actions_done_7d', (SELECT count(*) FROM action_jobs WHERE status = 'done' AND created_at >= now() - interval '7 days'),
  'actions_failed_7d', (SELECT count(*) FROM action_jobs WHERE status = 'failed' AND created_at >= now() - interval '7 days')
);`;

const DB_FIELDS = [
  ['signups_7d', 'Signups, last 7 days'],
  ['signups_total', 'Signups, all time'],
  ['mailboxes_connected_7d', 'Mailboxes connected, last 7 days'],
  ['mailboxes_active', 'Mailboxes active now'],
  ['syncs_succeeded_7d', 'Syncs succeeded, last 7 days'],
  ['syncs_failed_7d', 'Syncs failed, last 7 days'],
  ['actions_done_7d', 'Cleanup actions done, last 7 days'],
  ['actions_failed_7d', 'Cleanup actions failed, last 7 days'],
];

export const count = (v, field) => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${field} is not a count`);
  return n;
};

export function parseDbCounts(stdout) {
  let row;
  try {
    row = JSON.parse(String(stdout).trim());
  } catch {
    throw new Error('database returned no readable counts');
  }
  return DB_FIELDS.map(([key, label]) => [label, count(row?.[key], key)]);
}

export function parseSentryCounts(res) {
  const groups = res?.groups;
  if (!Array.isArray(groups)) throw new Error('Sentry answer has no groups list');
  // Empty is "could not see", not "zero errors": same rule as the vendor watchdog.
  if (groups.length === 0) throw new Error('Sentry returned no outcome groups');
  const sum = (outcome) =>
    groups
      .filter((g) => g?.by?.outcome === outcome)
      .reduce((n, g) => n + count(g?.totals?.['sum(quantity)'], 'sum(quantity)'), 0);
  return [
    ['Errors accepted by Sentry, last 7 days', sum('accepted')],
    ['Errors dropped by Sentry (rate limited), last 7 days', sum('rate_limited')],
  ];
}

export function parsePosthogCounts(res) {
  const rows = res?.results;
  if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(rows[0]))
    throw new Error('PostHog answer has no result row');
  return [
    ['PostHog events, last 7 days', count(rows[0][0], 'events')],
    ['PostHog distinct event names, last 7 days', count(rows[0][1], 'event names')],
  ];
}

/** Runs one statement in a read-only session. Shared with daily-signup-report.mjs. */
export async function queryDb(env, sql) {
  const base = env.SUPABASE_SESSION_DSN;
  const dsn = base + (base.includes('?') ? '&' : '?') + 'sslmode=require';
  return new Promise((resolve, reject) => {
    execFile(
      'psql',
      [dsn, '-At', '--quiet', '-c', sql],
      // A read-only session: this script could not write even by mistake.
      {
        timeout: TIMEOUT_MS,
        env: { ...process.env, PGOPTIONS: '-c default_transaction_read_only=on' },
      },
      (err, stdout, stderr) =>
        err
          ? reject(
              new Error(
                `psql failed (${err.code ?? 'killed'}): ${String(stderr).replaceAll(base, '***').slice(0, 160)}`,
              ),
            )
          : resolve(stdout),
    );
  });
}

const readDb = async (env) => parseDbCounts(await queryDb(env, DB_SQL));

async function getJson(url, init, source) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${source} answered HTTP ${res.status}`);
  return JSON.parse(text);
}

async function readSentry(env) {
  const url = new URL(`https://sentry.io/api/0/organizations/${env.SENTRY_ORG}/stats_v2/`);
  url.searchParams.set('field', 'sum(quantity)');
  url.searchParams.set('groupBy', 'outcome');
  url.searchParams.set('category', 'error');
  url.searchParams.set('project', '-1'); // all projects the token can read
  url.searchParams.set('interval', '1d');
  url.searchParams.set('statsPeriod', '7d');
  return parseSentryCounts(
    await getJson(url, { headers: { Authorization: `Bearer ${env.SENTRY_AUTH_TOKEN}` } }, 'Sentry'),
  );
}

async function readPosthog(env) {
  const host = env.POSTHOG_HOST || 'https://us.posthog.com';
  return parsePosthogCounts(
    await getJson(
      `${host}/api/projects/${env.POSTHOG_PROJECT_ID}/query/`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.POSTHOG_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: {
            kind: 'HogQLQuery',
            query:
              'SELECT count(), count(DISTINCT event) FROM events WHERE timestamp >= now() - INTERVAL 7 DAY',
          },
        }),
      },
      'PostHog',
    ),
  );
}

export const SOURCES = [
  { name: 'Database (Supabase)', requires: ['SUPABASE_SESSION_DSN'], read: readDb },
  { name: 'Sentry', requires: ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG'], read: readSentry },
  { name: 'PostHog', requires: ['POSTHOG_API_KEY', 'POSTHOG_PROJECT_ID'], read: readPosthog },
];

/** Reads one source; a missing key or any failure is UNVERIFIED, never zero. */
export async function collect(source, env) {
  const missing = source.requires.filter((k) => !env[k]);
  if (missing.length) return { name: source.name, error: `missing ${missing.join(', ')}` };
  try {
    return { name: source.name, rows: await source.read(env) };
  } catch (err) {
    return { name: source.name, error: String(err?.message ?? err).slice(0, 200) };
  }
}

export function formatReport(sections, date) {
  const lines = [`DeclutrMail weekly numbers, week ending ${date}`, ''];
  for (const s of sections) {
    lines.push(s.name);
    if (s.error) lines.push(`  UNVERIFIED: ${s.error}`);
    else for (const [label, n] of s.rows) lines.push(`  ${label}: ${n}`);
    lines.push('');
  }
  lines.push(
    'Counts include founder and test accounts. UNVERIFIED means that source could not be read; it is not zero.',
  );
  return lines.join('\n') + '\n';
}

export async function send(report, env, subject) {
  if (!env.RESEND_API_KEY) throw new Error('missing RESEND_API_KEY, report NOT delivered');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: FROM,
      to: [env.WEEKLY_REPORT_TO || DEFAULT_TO],
      subject,
      text: report,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Resend answered HTTP ${res.status}, report NOT delivered`);
}

async function main() {
  const env = process.env;
  const date = new Date().toISOString().slice(0, 10);
  const sections = await Promise.all(SOURCES.map((s) => collect(s, env)));
  const report = formatReport(sections, date);
  let failed = sections.some((s) => s.error);
  // Status only. Figures AND error text (psql stderr can name a host) stay out
  // of the public log; the detail goes into the private email.
  for (const s of sections) console.log(`${s.name}: ${s.error ? 'UNVERIFIED' : 'OK'}`);
  if (env.WEEKLY_REPORT_DRY_RUN === 'true') process.stdout.write(`\n${report}`);
  else {
    try {
      await send(report, env, `DeclutrMail weekly numbers, ${date}`);
      console.log('Report emailed.');
    } catch (err) {
      failed = true;
      console.log(`::error title=Weekly report not delivered::${err.message}`);
    }
  }
  if (sections.some((s) => s.error))
    console.log('::error title=Weekly report has UNVERIFIED sections::see the section list above');
  if (failed) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
