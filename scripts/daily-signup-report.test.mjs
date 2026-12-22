import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DAILY_SQL, formatDaily } from './daily-signup-report.mjs';

const keys = [...DAILY_SQL.matchAll(/^ {2}'([a-z0-9_]+)', \(/gm)].map((m) => m[1]);
const row = Object.fromEntries(keys.map((k, i) => [k, i]));

test('the query selects counts only and cannot write', () => {
  assert.equal(keys.length, 18);
  assert.doesNotMatch(DAILY_SQL, /\b(email|subject|sender|insert|update|delete)\b/i);
  assert.match(DAILY_SQL, /^SELECT json_build_object\(/);
});

test('every selected count reaches the report', () => {
  const { report, signups } = formatDaily(JSON.stringify(row), '2026-12-23');
  assert.equal(signups, 0);
  assert.match(report, /Signed up: 0 \(1\)/);
  assert.match(report, /Purchases completed: 10 \(11\)/);
  assert.match(report, /Signups, all time: 17/);
});

test('an unreadable or partial answer throws, never becomes zero', () => {
  for (const bad of ['', 'not json', '{}', JSON.stringify({ ...row, limit_24h: null })])
    assert.throws(() => formatDaily(bad, '2026-12-23'), undefined, bad);
});

test('starved CLI: exits 1, says UNVERIFIED, prints no detail', () => {
  const run = spawnSync(process.execPath, ['scripts/daily-signup-report.mjs'], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /Database \(Supabase\): UNVERIFIED$/m);
  assert.doesNotMatch(run.stdout, /missing SUPABASE/);
  assert.match(run.stdout, /missing RESEND_API_KEY, report NOT delivered/);
});
