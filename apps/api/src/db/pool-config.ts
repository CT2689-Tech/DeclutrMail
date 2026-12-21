/** Explicit per-instance client cap; transaction-pool clients are not backends. */
export function apiPoolOptions(env: NodeJS.ProcessEnv = process.env): { max: number } {
  const raw = env.API_DB_POOL_MAX;
  if (raw === undefined || raw.trim() === '') return { max: 10 };
  const max = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(max) || max < 1 || max > 20) {
    throw new Error('API_DB_POOL_MAX must be an integer between 1 and 20');
  }
  return { max };
}

/**
 * Client-side deadline for one node-postgres query, in milliseconds.
 *
 * Bounds a query sent on a socket that went silent: no reply, no error,
 * no close. Without it the query, its request and its pool slot wait
 * forever (2026-12-20: the API stopped serving for ~2h with CPU idle).
 * The default sits well above every server-side `statement_timeout` and
 * `lock_timeout` the API sets (15s at most), so a slow but live query
 * still ends with Postgres's own error, never this one.
 */
export function apiQueryTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.API_DB_QUERY_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') return 60_000;
  const ms = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(ms) || ms < 500 || ms > 300_000) {
    throw new Error('API_DB_QUERY_TIMEOUT_MS must be an integer between 500 and 300000');
  }
  return ms;
}
