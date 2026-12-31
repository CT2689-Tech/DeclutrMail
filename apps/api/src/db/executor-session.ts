import { isPoolFull } from './pool-full-retry.js';
import { Client } from 'pg';
import { nodePostgresPoolOptions } from './api-database.js';
import { toSessionPoolUrl } from './session-pool-url.js';

// Dedicated two-key namespace, separate from mailbox locks.
// Never use a pool here. A silent reconnect would discard session ownership.
const NAMESPACE = 169491289;
const roles = { worker: 1, recovery: 2 } as const;

// Boot errors reach telemetry. Keep driver details and DSNs out of the cause chain.
function connectionFailure(err: unknown) {
  return new Error(isPoolFull(err) ? 'EMAXCONNSESSION' : 'Executor connection failed');
}

export function executorClient(env: NodeJS.ProcessEnv = process.env) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL required');
  const options = nodePostgresPoolOptions({
    ...env,
    DATABASE_URL: toSessionPoolUrl(env.DATABASE_URL),
  });
  const client = new Client({ ...options, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  if (env.NODE_ENV === 'production' && client.port !== 5432)
    throw new Error('Expected a session connection');
  return client;
}

export async function openExecutorSession(
  role: keyof typeof roles,
  onLoss: () => void,
  client = executorClient(),
) {
  let connected = false;
  let closed = false;
  let lost = false;
  let owned = false;
  const keys = [NAMESPACE, roles[role]];
  const lose = () => {
    if (closed || lost) return;
    lost = true;
    if (connected) onLoss();
  };
  client.on('error', lose);
  client.on('end', lose);
  const close = async () => {
    try {
      if (role === 'recovery' && owned && !lost) {
        const result = await client.query(
          'SELECT pg_advisory_unlock($1::int,$2::int) AS released',
          keys,
        );
        if (result.rows[0]?.released !== true) throw new Error('Recovery release unconfirmed');
      }
    } finally {
      closed = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          client.end(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Executor close timeout')), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  };
  try {
    await client.connect();
    if (lost) throw new Error('Session unavailable');
    connected = true;
  } catch (err) {
    await close().catch(() => undefined);
    throw connectionFailure(err);
  }
  return {
    close,
    async freshHeartbeat() {
      const result = await client.query(`SELECT EXISTS (SELECT 1 FROM cron_runs
       WHERE run_key='WorkerHeartbeat:singleton' AND status='succeeded'
       AND finished_at BETWEEN now()-interval '180 seconds' AND now()) AS fresh`);
      return !lost && result.rows[0]?.fresh === true;
    },
    async acquire() {
      if (closed || lost || owned) throw new Error('Invalid lock acquisition');
      const result = await client.query(
        'SELECT pg_try_advisory_lock($1::int,$2::int) AS acquired',
        keys,
      );
      if (lost || typeof result.rows[0]?.acquired !== 'boolean')
        throw new Error('Ownership unknown');
      owned = result.rows[0].acquired;
      return owned;
    },
    async confirm() {
      if (!owned || lost || closed) throw new Error('Executor unavailable');
      // Re-acquiring a lock is reentrant, so inspect ownership instead.
      const result = await client.query(
        `SELECT EXISTS (
        SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted
          AND pid=pg_backend_pid() AND classid=$1::oid AND objid=$2::oid AND objsubid=2
      ) AS owned`,
        keys,
      );
      if (lost || result.rows[0]?.owned !== true) throw new Error('Executor ownership lost');
    },
  };
}
