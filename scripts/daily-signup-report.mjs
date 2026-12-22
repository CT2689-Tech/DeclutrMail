#!/usr/bin/env node
/**
 * Daily signup report: where new people came from and how far they got,
 * emailed to the founder each morning.
 *
 * Same rules as weekly-numbers-report.mjs, whose database session and
 * delivery it reuses: counts only, read-only session, figures go ONLY to the
 * email (this repository's Actions logs are public), and an unreadable
 * database is UNVERIFIED and exit 1, never zero.
 *
 * Env: SUPABASE_SESSION_DSN, RESEND_API_KEY, WEEKLY_REPORT_TO (same recipient).
 * DAILY_REPORT_DRY_RUN=true prints the report for a local run.
 */
import { pathToFileURL } from 'node:url';

import { count, queryDb, send } from './weekly-numbers-report.mjs';

const since = (column, window) => `${column} >= now() - interval '${window}'`;

/** One person counts once per window, however often they repeat a step. */
const STEPS = [
  ['signups', 'Signed up', (w) => `SELECT count(*) FROM users WHERE ${since('created_at', w)}`],
  [
    'ready',
    'First scan finished',
    (w) =>
      `SELECT count(DISTINCT user_id) FROM product_events WHERE event = 'first_sync_ready' AND ${since('occurred_at', w)}`,
  ],
  [
    'cleaned',
    'Accounts that completed a cleanup',
    (w) =>
      `SELECT count(DISTINCT m.workspace_id) FROM action_jobs a JOIN mailbox_accounts m ON m.id = a.mailbox_account_id WHERE a.status = 'done' AND a.direction = 'forward' AND ${since('a.created_at', w)}`,
  ],
  [
    'limit',
    'People who hit the free limit',
    (w) =>
      `SELECT count(DISTINCT user_id) FROM product_events WHERE event = 'free_cap_hit' AND ${since('occurred_at', w)}`,
  ],
  [
    'checkouts',
    'Checkouts started',
    (w) => `SELECT count(*) FROM billing_checkout_attempts WHERE ${since('created_at', w)}`,
  ],
  [
    'purchases',
    'Purchases completed',
    (w) => `SELECT count(*) FROM billing_checkout_attempts WHERE ${since('fulfilled_at', w)}`,
  ],
];

// Fixed buckets. The raw campaign value is visitor-supplied text, so it is
// never printed; the order below decides which bucket a signup lands in.
const SOURCE_BUCKET = `CASE
    WHEN signup_attribution_utm_source ILIKE 'chatgpt%' OR signup_attribution_heard_from = 'ai_assistant' THEN 'ai'
    WHEN signup_attribution_utm_medium = 'directory' THEN 'directory'
    WHEN signup_attribution_utm_source ILIKE 'google%' OR signup_attribution_heard_from = 'google' THEN 'google'
    WHEN signup_attribution_ref IS NOT NULL OR signup_attribution_utm_source IS NOT NULL
      OR signup_attribution_heard_from NOT IN ('skipped') THEN 'other'
    ELSE 'unknown' END`;

const SOURCES = [
  ['ai', 'ChatGPT and other AI assistants'],
  ['google', 'Google'],
  ['directory', 'Directories'],
  ['other', 'Other known sources'],
  ['unknown', 'Unknown'],
];

export const DAILY_SQL = `SELECT json_build_object(
${STEPS.flatMap(([key, , q]) => [
  `  '${key}_24h', (${q('24 hours')})`,
  `  '${key}_7d', (${q('7 days')})`,
]).join(',\n')},
${SOURCES.map(
  ([key]) =>
    `  'from_${key}', (SELECT count(*) FROM users WHERE ${since('created_at', '7 days')} AND ${SOURCE_BUCKET} = '${key}')`,
).join(',\n')},
  'signups_total', (SELECT count(*) FROM users)
);`;

export function formatDaily(stdout, date) {
  let row;
  try {
    row = JSON.parse(String(stdout).trim());
  } catch {
    throw new Error('database returned no readable counts');
  }
  const n = (key) => count(row?.[key], key);
  const report = [
    `DeclutrMail daily signups, ${date}`,
    '',
    'Last 24 hours (last 7 days)',
    ...STEPS.map(([key, label]) => `  ${label}: ${n(`${key}_24h`)} (${n(`${key}_7d`)})`),
    '',
    'Where the last 7 days of signups came from',
    ...SOURCES.map(([key, label]) => `  ${label}: ${n(`from_${key}`)}`),
    '',
    `Signups, all time: ${n('signups_total')}`,
    '',
    'Each step counts activity in the window, so a step can include people who signed up earlier.',
    'Counts include founder and test accounts. Purchases are not net of refunds.',
    '',
  ].join('\n');
  return { report, signups: n('signups_24h') };
}

async function main() {
  const env = process.env;
  const date = new Date().toISOString().slice(0, 10);
  let report;
  let subject;
  let failed = false;
  try {
    if (!env.SUPABASE_SESSION_DSN) throw new Error('missing SUPABASE_SESSION_DSN');
    const daily = formatDaily(await queryDb(env, DAILY_SQL), date);
    report = daily.report;
    subject = `DeclutrMail: ${daily.signups} new signup${daily.signups === 1 ? '' : 's'}, ${date}`;
  } catch (err) {
    failed = true;
    report = `DeclutrMail daily signups, ${date}\n\nUNVERIFIED: ${String(err?.message ?? err).slice(0, 200)}\nThe database could not be read. This is not zero signups.\n`;
    subject = `DeclutrMail daily signups UNVERIFIED, ${date}`;
  }
  // Status only: figures and error detail stay out of the public log.
  console.log(`Database (Supabase): ${failed ? 'UNVERIFIED' : 'OK'}`);
  if (env.DAILY_REPORT_DRY_RUN === 'true') process.stdout.write(`\n${report}`);
  else {
    try {
      await send(report, env, subject);
      console.log('Report emailed.');
    } catch (err) {
      failed = true;
      console.log(`::error title=Daily report not delivered::${err.message}`);
    }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
