import { drizzle as postgresJsDrizzle } from 'drizzle-orm/postgres-js';
import { drizzle as nodePostgresDrizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { schema } from '@declutrmail/db';
import { Client, Pool, type PoolClient } from 'pg';
import type { ConnectionOptions } from 'node:tls';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

import { apiPoolOptions, apiQueryTimeoutMs } from './pool-config.js';

/** Common ORM contract; worker composition and its session pools keep postgres-js. */
export type DrizzleDb = PgDatabase<PgQueryResultHKT, typeof schema>;
export type ApiDbDriver = 'postgres-js' | 'node-postgres';
export interface ApiDatabaseConnection {
  readonly db: DrizzleDb;
  readonly driver: ApiDbDriver;
  close(): Promise<void>;
}

/** Per-process client slots, not PostgreSQL backend connections or SQL time. */
export interface ApiPoolDiagnostics {
  driver: 'node-postgres';
  total: number;
  idle: number;
  waiting: number;
  checkedOut: number;
  oldestCheckoutMs: number;
}

const diagnostics = new WeakMap<DrizzleDb, () => ApiPoolDiagnostics>();

/** Optional operational context; never change a response if diagnostics fail. */
export function readApiPoolDiagnostics(db: DrizzleDb): ApiPoolDiagnostics | undefined {
  try {
    return diagnostics.get(db)?.();
  } catch {
    return undefined;
  }
}

export function apiDbDriver(env: NodeJS.ProcessEnv = process.env): ApiDbDriver {
  const value = env.API_DB_DRIVER?.trim();
  if (!value || value === 'postgres-js') return 'postgres-js';
  if (value === 'node-postgres') return value;
  throw new Error('API_DB_DRIVER must be postgres-js or node-postgres');
}

export function nodePostgresPoolOptions(env: NodeJS.ProcessEnv = process.env) {
  let url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — see .env.example.');
  // A connection-string option can override a pg Client option. Do not let
  // a DSN turn on pipelining: the shared transaction pooler cannot support it.
  try {
    const parsed = new URL(url);
    if (
      !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
      parsed.searchParams.has('pipeline')
    ) {
      throw new Error();
    }
    if (env.NODE_ENV === 'production') {
      const modes = parsed.searchParams.getAll('sslmode');
      if (
        modes.length > 1 ||
        (modes.length === 1 && !['require', 'verify-full'].includes(modes[0]!)) ||
        (modes.length === 0 && parsed.searchParams.has('ssl')) ||
        parsed.searchParams.has('uselibpqcompat') ||
        env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
      )
        throw new Error();
      // Enforce verified TLS when the shared DSN omits a mode; do not change
      // that secret or the worker's connection settings. Pin require to its
      // current verified semantics across pg parser upgrades.
      // Duplicate options are last-wins in pg, unlike URLSearchParams.get().
      parsed.searchParams.set('sslmode', 'verify-full');
      // pg reads sslrootcert from the DSN; a separate ssl object would be
      // overwritten by sslmode. Scope this CA to Supabase, not global TLS.
      // Query-string host overrides win in pg (including the last duplicate).
      // Use the driver's effective host rather than the URL authority.
      const host = new Client({ connectionString: parsed.href }).host.toLowerCase();
      if (
        !parsed.searchParams.has('sslrootcert') &&
        (host.endsWith('.pooler.supabase.com') || /^db\.[a-z0-9]+\.supabase\.co$/.test(host))
      ) {
        parsed.searchParams.set(
          'sslrootcert',
          fileURLToPath(new URL('../../certificates/supabase-root-2021.crt', import.meta.url)),
        );
      }
      url = parsed.href;
      const ssl = new Client({ connectionString: url }).ssl as boolean | ConnectionOptions;
      if (
        !ssl ||
        (typeof ssl === 'object' && (ssl.rejectUnauthorized === false || ssl.checkServerIdentity))
      )
        throw new Error();
    }
  } catch {
    throw new Error(
      'DATABASE_URL must be a PostgreSQL URL without a pipeline option; production node-postgres requires verified TLS',
    );
  }
  return {
    connectionString: url,
    ...apiPoolOptions(env),
    pipeline: false,
    // postgres-js retains idle connections by default. Avoid pg's ten-second
    // idle expiry reintroducing connection setup on the next screen visit.
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 30_000,
    maxLifetimeSeconds: 30 * 60,
    // A silent socket (no FIN, no RST) never fails a query on its own.
    // The read deadline fails the query; `endTimedOutClient` below then
    // closes that client so the pool opens a fresh connection. TCP
    // keepalive lets the OS notice a dead idle socket before it is used.
    query_timeout: apiQueryTimeoutMs(env),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  };
}

const READ_TIMEOUT_MESSAGE = 'Query read timeout';

/**
 * Close a pooled client whose query hit the read deadline.
 *
 * pg rejects the timed-out query but keeps the socket. Ending the client
 * marks it closed, so the pool discards it instead of handing the silent
 * socket to the next request, and any later statement on it (a
 * transaction's ROLLBACK) fails at once.
 */
function endTimedOutClient(client: PoolClient): void {
  const query = client.query as (...args: unknown[]) => unknown;
  client.query = function (this: PoolClient, ...args: unknown[]) {
    const result = query.apply(this, args);
    if (result instanceof Promise) {
      result.catch((error: unknown) => {
        if (error instanceof Error && error.message === READ_TIMEOUT_MESSAGE) {
          client.end().catch(() => undefined);
        }
      });
    }
    return result;
  } as PoolClient['query'];
}

type ConnectCallback = (error: Error | undefined, client?: PoolClient, done?: unknown) => void;

/**
 * Give every checkout a `release` that is safe to call twice, so a client
 * that dies while checked out can be returned without its holder's help.
 *
 * Drizzle's `transaction` runs BEGIN outside its try/finally: if BEGIN
 * fails, it never releases the client. pg-pool also never reclaims a
 * checked-out client whose connection ended. Each such failure therefore
 * lost a pool slot for the life of the process; enough of them and every
 * request waits for a slot that never frees.
 */
function releaseDeadCheckouts(pool: Pool, checkedOut: ReadonlyMap<PoolClient, number>): void {
  const releaseOnce = (client: PoolClient) => {
    const release = client.release;
    let released = false;
    client.release = (error?: Error | boolean) => {
      if (released) return;
      released = true;
      release(error);
    };
  };
  const connect = pool.connect.bind(pool) as (callback?: ConnectCallback) => Promise<PoolClient>;
  (pool as { connect: unknown }).connect = (callback?: ConnectCallback) => {
    if (callback) {
      return connect((error, client, done) => {
        if (client) releaseOnce(client);
        callback(error, client, client ? client.release : done);
      });
    }
    return connect().then((client) => {
      releaseOnce(client);
      return client;
    });
  };
  pool.on('connect', (client: PoolClient) => {
    client.once('end', () => {
      if (checkedOut.has(client)) client.release(new Error('connection ended while checked out'));
    });
  });
}

/** Explicit opt-in adapter, with one pool owner and idempotent shutdown. */
export function createApiDatabase(env: NodeJS.ProcessEnv = process.env): ApiDatabaseConnection {
  const driver = apiDbDriver(env);
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set — see .env.example.');
  let close: () => Promise<void>;
  let db: DrizzleDb;
  if (driver === 'node-postgres') {
    const pool = new Pool(nodePostgresPoolOptions(env));
    // Observe driver lifecycle events only. Keep no SQL, request, client ID or
    // acquisition stack, and add no polling timer. The one deadline is the
    // per-query read timeout above; see `endTimedOutClient`.
    const checkedOut = new Map<PoolClient, number>();
    pool.on('connect', endTimedOutClient);
    releaseDeadCheckouts(pool, checkedOut);
    const acquire = (client: PoolClient) => checkedOut.set(client, performance.now());
    const release = (_error: unknown, client: PoolClient) => checkedOut.delete(client);
    const remove = (client: PoolClient) => checkedOut.delete(client);
    pool.on('acquire', acquire);
    pool.on('release', release);
    pool.on('remove', remove);
    // Idle socket errors are emitted rather than rejecting a request. pg
    // removes that connection; a listener prevents a process-level crash.
    // Never log the message, connection, SQL, DSN or bound values.
    pool.on('error', (error: Error & { code?: string }) => {
      const code = error.code;
      console.error(
        JSON.stringify({
          level: 'error',
          kind: 'database.pool_error',
          driver,
          code:
            code && /^(?:[0-9A-Z]{5}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)$/.test(code)
              ? code
              : 'unknown',
        }),
      );
    });
    // No query names or .prepare(name): Drizzle executes unnamed statements.
    // SSL settings come from the DSN; certificate verification is not weakened.
    db = nodePostgresDrizzle(pool, { schema });
    diagnostics.set(db, () => {
      const now = performance.now();
      let oldestCheckoutMs = 0;
      for (const acquiredAt of checkedOut.values()) {
        oldestCheckoutMs = Math.max(oldestCheckoutMs, now - acquiredAt);
      }
      return {
        driver,
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
        checkedOut: checkedOut.size,
        oldestCheckoutMs: Math.max(0, Math.round(oldestCheckoutMs)),
      };
    });
    close = async () => {
      try {
        await pool.end();
      } finally {
        diagnostics.delete(db);
        checkedOut.clear();
        pool.off('acquire', acquire);
        pool.off('release', release);
        pool.off('remove', remove);
      }
    };
  } else {
    // Required by ADR-0022 for Supabase transaction pooling.
    const client = postgres(url, { prepare: false, ...apiPoolOptions(env) });
    db = postgresJsDrizzle(client, { schema });
    close = () => client.end({ timeout: 5 });
  }
  let closing: Promise<void> | undefined;
  return { db, driver, close: () => (closing ??= close()) };
}
