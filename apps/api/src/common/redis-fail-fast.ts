import { Redis, type RedisOptions } from 'ioredis';

/**
 * Redis settings for API clients that a request waits on.
 *
 * Two separate failures need two separate bounds. A command sent on a
 * socket that has gone silent (no FIN, no RST: a dropped NAT mapping or a
 * dead network path) never errors on its own; ioredis waits forever.
 *
 * - `commandTimeout` stops the CALLER waiting: the command rejects.
 * - `socketTimeout` stops the CONNECTION waiting: with no reply after a
 *   write, ioredis destroys the socket and reconnects. Without it a
 *   timed-out command leaves the dead socket in place, so every later
 *   command times out too, forever.
 *
 * `socketTimeout` only runs while a reply is owed, so an idle healthy
 * connection is never closed by it. Never give it to a connection that
 * runs blocking commands (BullMQ worker fetches block for seconds by
 * design); see `apiQueueConnection` for API-side queue producers.
 */
export function failFastRedisOptions(): RedisOptions {
  return {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5_000,
    commandTimeout: 2_000,
    socketTimeout: 5_000,
  };
}

/**
 * A Redis connection for a BullMQ Queue the API enqueues to.
 *
 * Keeps BullMQ's worker defaults (`maxRetriesPerRequest: null`, offline
 * queue on), so an enqueue during an outage is held and sent on
 * recovery rather than lost. Adds `socketTimeout` so a silent socket is
 * replaced instead of holding the enqueue forever; ioredis resends the
 * unanswered command on the new connection. Producer-only: no blocking
 * commands run here.
 */
export function apiQueueConnection(url: string): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: null,
    connectTimeout: 5_000,
    socketTimeout: 10_000,
  });
}
