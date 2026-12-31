export const RECOVERY_ENDPOINT = 'https://api.declutrmail.com/api/internal/checkout-recovery';
export const RECOVERY_IDENTITY = 'declutrmail-api@declutrmail-ai-prod.iam.gserviceaccount.com';

export async function requestCheckoutRecovery(request = fetch) {
  const url = new URL(
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity',
  );
  url.searchParams.set('audience', RECOVERY_ENDPOINT);
  url.searchParams.set('format', 'full');
  const response = await request(url, {
    headers: { 'Metadata-Flavor': 'Google' },
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!response.ok || response.headers.get('metadata-flavor') !== 'Google')
    throw new Error('Runtime identity unavailable');
  const token = await response.text();
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error('Invalid runtime identity');
  const result = await request(RECOVERY_ENDPOINT, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(240_000),
  });
  if (result.status !== 204) throw new Error('Recovery request failed');
}

export function startRecoveryTrigger(send = requestCheckoutRecovery) {
  let pending = false;
  let stopped = false;
  const tick = async () => {
    if (pending || stopped) return;
    pending = true;
    try {
      await send();
      console.log(JSON.stringify({ kind: 'worker.checkout_recovery_ack' }));
    } catch {
      console.error(JSON.stringify({ level: 'error', kind: 'worker.checkout_recovery_failed' }));
    } finally {
      pending = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
