import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  collect,
  formatReport,
  parseDbCounts,
  parsePosthogCounts,
  parseSentryCounts,
  SOURCES,
  DB_SQL,
} from './weekly-numbers-report.mjs';

const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const dbRow = {
  signups_7d: 3,
  signups_total: 40,
  mailboxes_connected_7d: 2,
  mailboxes_active: 30,
  syncs_succeeded_7d: 5,
  syncs_failed_7d: '1',
  actions_done_7d: 9,
  actions_failed_7d: 0,
};

test('database counts parse into labelled integers', () => {
  const rows = parseDbCounts(JSON.stringify(dbRow));
  assert.equal(rows.length, 8);
  assert.deepEqual(rows[5], ['Syncs failed, last 7 days', 1]);
});

test('the database query selects counts only and cannot write', () => {
  assert.doesNotMatch(DB_SQL, /\b(email|subject|sender|insert|update|delete)\b/i);
  assert.match(DB_SQL, /^SELECT json_build_object\(/);
});

test('an unreadable or non-count database answer throws, never becomes zero', () => {
  for (const bad of [
    '',
    'not json',
    '{}',
    JSON.stringify({ ...dbRow, signups_7d: null }),
    JSON.stringify({ ...dbRow, signups_7d: -1 }),
  ])
    assert.throws(() => parseDbCounts(bad), undefined, bad);
});

test('Sentry: empty groups are UNVERIFIED territory, not zero errors', () => {
  assert.throws(() => parseSentryCounts({ groups: [] }), /no outcome groups/);
  assert.throws(() => parseSentryCounts({}), /no groups list/);
  const rows = parseSentryCounts({
    groups: [{ by: { outcome: 'accepted' }, totals: { 'sum(quantity)': 7 } }],
  });
  assert.deepEqual(rows, [
    ['Errors accepted by Sentry, last 7 days', 7],
    ['Errors dropped by Sentry (rate limited), last 7 days', 0],
  ]);
});

test('PostHog: a missing result row throws', () => {
  assert.throws(() => parsePosthogCounts({ results: [] }), /no result row/);
  assert.deepEqual(
    parsePosthogCounts({ results: [[120, 14]] }).map((r) => r[1]),
    [120, 14],
  );
});

test('starved: a missing key is UNVERIFIED by source name, and the report says so', async () => {
  const sections = await Promise.all(SOURCES.map((s) => collect(s, {})));
  assert.ok(sections.every((s) => s.error?.startsWith('missing ')));
  const text = formatReport(sections, '2026-12-14');
  for (const s of SOURCES) assert.match(text, new RegExp(`${esc(s.name)}\\n  UNVERIFIED: missing`));
});

test('starved: a source that throws is UNVERIFIED, not zero', async () => {
  const s = await collect(
    {
      name: 'X',
      requires: [],
      read: async () => {
        throw new Error('HTTP 401');
      },
    },
    {},
  );
  assert.deepEqual(s, { name: 'X', error: 'HTTP 401' });
});

test('starved CLI: no credentials exits 1, names each source, prints no figures', () => {
  const run = spawnSync(process.execPath, ['scripts/weekly-numbers-report.mjs'], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  for (const s of SOURCES) assert.match(run.stdout, new RegExp(`${esc(s.name)}: UNVERIFIED$`, 'm'));
  assert.doesNotMatch(run.stdout, /missing SUPABASE|missing SENTRY|missing POSTHOG/);
  assert.match(run.stdout, /missing RESEND_API_KEY, report NOT delivered/);
});
