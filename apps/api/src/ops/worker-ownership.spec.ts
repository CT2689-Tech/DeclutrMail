import { EventEmitter } from 'node:events';
import type { Client } from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { openExecutorSession, executorClient } from '../db/executor-session.js';
import { admitWorker } from './worker-ownership.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fakeClient() {
  return Object.assign(new EventEmitter(), {
    connect: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(),
  });
}
it('pins a TLS session and rejects an effective transaction port', () => {
  const env = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://synthetic@aws-0-test.pooler.supabase.com:6543/postgres',
  };
  expect(executorClient(env).port).toBe(5432);
  expect(executorClient(env).ssl).toBeTruthy();
  expect(() => executorClient({ ...env, DATABASE_URL: env.DATABASE_URL + '?port=6543' })).toThrow();
});
it('confirms the current backend owns the exact lock without reentering and stops after loss', async () => {
  const client = fakeClient(),
    lost = vi.fn();
  const session = await openExecutorSession('worker', lost, client as unknown as Client);
  client.query
    .mockResolvedValueOnce({ rows: [{ acquired: true }] })
    .mockResolvedValueOnce({ rows: [{ owned: true }] })
    .mockResolvedValueOnce({ rows: [{ owned: false }] });
  expect(await session.acquire()).toBe(true);
  await expect(session.acquire()).rejects.toThrow();
  await session.confirm();
  expect(client.query.mock.calls[1]?.[0]).toContain('pg_backend_pid()');
  await expect(session.confirm()).rejects.toThrow();
  client.emit('error', Error());
  client.emit('end');
  expect(lost).toHaveBeenCalledTimes(1);
  await expect(session.confirm()).rejects.toThrow();
  await session.close();
});
it('leaves standby only after acquisition and checks ownership again after activation', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const standby = vi.fn();
  const session = {
    freshHeartbeat: vi.fn().mockResolvedValue(true),
    acquire: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    confirm: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
  };
  const ready = vi.fn();
  const admitted = admitWorker(standby, async () => session).then(ready);
  await vi.advanceTimersByTimeAsync(100);
  expect(ready).not.toHaveBeenCalled();
  expect(standby).toHaveBeenCalledWith(true);
  expect(log).toHaveBeenCalledWith(JSON.stringify({ kind: 'worker.standby' }));
  await vi.advanceTimersByTimeAsync(500);
  await admitted;
  expect(standby).toHaveBeenLastCalledWith(false);
  expect(session.confirm).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(session.confirm).toHaveBeenCalledTimes(2);
  expect(session.close).not.toHaveBeenCalled();
});
it('does not present a stale owner as healthy and retries pool exhaustion before standby', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const standby = vi.fn();
  const session = {
    freshHeartbeat: vi.fn().mockResolvedValue(false),
    acquire: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    confirm: vi.fn(),
    close: vi.fn(),
  };
  const open = vi.fn().mockRejectedValueOnce(Error('EMAXCONNSESSION')).mockResolvedValue(session);
  const work = admitWorker(standby, open);
  await vi.advanceTimersByTimeAsync(2600);
  await work;
  expect(open).toHaveBeenCalledTimes(2);
  expect(standby).not.toHaveBeenCalledWith(true);
  expect(log).not.toHaveBeenCalledWith(JSON.stringify({ kind: 'worker.standby' }));
});
