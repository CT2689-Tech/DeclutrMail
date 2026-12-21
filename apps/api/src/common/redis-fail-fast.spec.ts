import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { Redis } from 'ioredis';
import { createRedisProducerConnection } from '@declutrmail/workers';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiQueueConnection, failFastRedisOptions } from './redis-fail-fast.js';

/**
 * A minimal Redis that can stop answering on the connections it already
 * holds while still serving new ones: what a dropped NAT mapping or a dead
 * TCP path looks like from the client. No FIN, no RST, no `close` event.
 */
async function startFakeRedis() {
  const sockets = new Set<Socket>();
  const silenced = new WeakSet<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      if (silenced.has(socket)) return;
      // Each command is a RESP array; its first bulk string is the name.
      for (const name of chunk.toString().matchAll(/\*\d+\r\n\$\d+\r\n([A-Za-z]+)\r\n/g)) {
        const command = name[1]!.toUpperCase();
        if (command === 'INFO') {
          const body = '# Server\r\nloading:0\r\n';
          socket.write(`$${Buffer.byteLength(body)}\r\n${body}\r\n`);
        } else if (command === 'PING') {
          socket.write('+PONG\r\n');
        } else {
          socket.write('+OK\r\n');
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `redis://127.0.0.1:${port}`,
    silenceExisting: () => sockets.forEach((socket) => silenced.add(socket)),
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const opened: Array<{ disconnect(): void }> = [];
const servers: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  opened.splice(0).forEach((client) => client.disconnect());
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function pingsAgain(client: Redis) {
  await vi.waitFor(async () => expect(await client.ping()).toBe('PONG'), {
    timeout: 15_000,
    interval: 200,
  });
}

describe('Redis clients on the API request path', () => {
  it('fail a command fast and reconnect when the connection stops answering', async () => {
    const redis = await startFakeRedis();
    servers.push(redis);
    const client = new Redis(redis.url, failFastRedisOptions());
    opened.push(client);
    client.on('error', () => undefined);
    await once(client, 'ready');
    expect(await client.ping()).toBe('PONG');

    redis.silenceExisting();
    const started = Date.now();
    await expect(client.ping()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3_000);

    // The old socket never answers again; only a new connection can.
    await pingsAgain(client);
  }, 30_000);

  it('a request-path producer connection also drops a silent socket and reconnects', async () => {
    const redis = await startFakeRedis();
    servers.push(redis);
    const client = createRedisProducerConnection(redis.url);
    opened.push(client);
    client.on('error', () => undefined);
    expect(client.options.socketTimeout).toBeGreaterThan(0);
    await once(client, 'ready');
    expect(await client.ping()).toBe('PONG');

    redis.silenceExisting();
    await expect(client.ping()).rejects.toThrow();
    await pingsAgain(client);
  }, 40_000);

  it('an API queue connection replaces a silent socket and still delivers the command', async () => {
    const redis = await startFakeRedis();
    servers.push(redis);
    const client = apiQueueConnection(redis.url);
    opened.push(client);
    client.on('error', () => undefined);
    await once(client, 'ready');
    expect(await client.ping()).toBe('PONG');

    redis.silenceExisting();
    // Held, not lost: the unanswered command is resent on the new socket.
    expect(await client.ping()).toBe('PONG');
  }, 40_000);
});
