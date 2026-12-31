import { retryWhilePoolFull, POOL_FULL_RETRY_DELAYS_MS } from '../db/pool-full-retry.js';
import { openExecutorSession } from '../db/executor-session.js';

function terminate(): never {
  console.error(JSON.stringify({ level: 'error', kind: 'worker.ownership_lost' }));
  process.exit(1);
}

// Keep the session until process exit, including every shutdown path. No
// successor may bootstrap while the prior worker is still draining.
export async function admitWorker(
  standby: (waiting: boolean) => void,
  open = openExecutorSession,
  fatal: () => never = terminate,
) {
  const session = await retryWhilePoolFull(() => open('worker', fatal), {
    delaysMs: POOL_FULL_RETRY_DELAYS_MS,
    onRetry: () => console.warn(JSON.stringify({ kind: 'worker.ownership_pool_full' })),
  });
  const deadline = performance.now() + 180_000;
  let announcedAt = -Infinity;
  while (!(await session.acquire())) {
    if (performance.now() >= deadline) return fatal();
    const fresh = await session.freshHeartbeat();
    standby(fresh);
    if (fresh && performance.now() - announcedAt >= 5000) {
      console.log(JSON.stringify({ kind: 'worker.standby' }));
      announcedAt = performance.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  standby(false);
  await session.confirm();
  const check = async () => {
    try {
      await session.confirm();
    } catch {
      return fatal();
    }
    setTimeout(() => void check(), 5000).unref();
  };
  setTimeout(() => void check(), 5000).unref();
  console.log(JSON.stringify({ kind: 'worker.ownership_acquired' }));
}
