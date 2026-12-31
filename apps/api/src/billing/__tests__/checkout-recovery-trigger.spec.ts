import 'reflect-metadata';
import { createPublicKey } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestKey, pubsubClaims } from '../../webhooks/__tests__/jwt-helpers.js';
import { CheckoutRecoveryController } from '../checkout-recovery.controller.js';
import { CheckoutRecoveryScheduler } from '../checkout-recovery.scheduler.js';
import type { BillingReconciliationService } from '../billing-reconciliation.service.js';
import {
  RECOVERY_ENDPOINT,
  RECOVERY_IDENTITY,
  requestCheckoutRecovery,
  startRecoveryTrigger,
} from '../checkout-recovery.trigger.js';
import { openExecutorSession } from '../../db/executor-session.js';

vi.mock('../../db/executor-session.js', () => ({ openExecutorSession: vi.fn() }));
const key = createTestKey('synthetic');
const auth = (claims = {}) =>
  'Bearer ' +
  key.signJwt({}, pubsubClaims({ aud: RECOVERY_ENDPOINT, email: RECOVERY_IDENTITY, ...claims }));
const session = { freshHeartbeat: vi.fn(), acquire: vi.fn(), close: vi.fn(), confirm: vi.fn() };
function setup(mode = 'request') {
  vi.stubEnv('CHECKOUT_RECOVERY_MODE', mode);
  const reconcileCheckoutAttempts = vi.fn().mockResolvedValue({ checked: 0 });
  const scheduler = new CheckoutRecoveryScheduler({
    reconcileCheckoutAttempts,
  } as unknown as BillingReconciliationService);
  const controller = new CheckoutRecoveryController(scheduler);
  scheduler.onModuleInit();
  return { scheduler, controller, reconcileCheckoutAttempts };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('BILLING_ENABLED', 'true');
  vi.stubEnv('BILLING_CHECKOUT_ATTEMPTS_ENABLED', 'true');
  session.acquire.mockResolvedValue(true);
  session.close.mockResolvedValue(undefined);
  session.confirm.mockResolvedValue(undefined);
  vi.mocked(openExecutorSession).mockResolvedValue(session);
  vi.spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync').mockResolvedValue({
    certs: {
      synthetic: createPublicKey(key.privateKey).export({ type: 'spki', format: 'pem' }).toString(),
    },
    format: 'PEM' as Awaited<ReturnType<OAuth2Client['getFederatedSignonCertsAsync']>>['format'],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
describe('authenticated recovery', () => {
  it('never sweeps from a timer in request mode and rejects absent, wrong and expired credentials', async () => {
    const { controller, reconcileCheckoutAttempts } = setup();
    await vi.advanceTimersByTimeAsync(180000);
    for (const header of [
      undefined,
      'bad',
      auth({ email: 'other' }),
      auth({ email_verified: false }),
      auth({ aud: 'https://api.declutrmail.com' }),
      auth({ exp: 0 }),
      auth({ iss: 'bad' }),
      auth({ iat: 2e10 }),
      auth().slice(0, -5) + 'xxxxx',
    ]) {
      await expect(controller.run(header)).rejects.toMatchObject({ status: 401 });
    }
    expect(reconcileCheckoutAttempts).not.toHaveBeenCalled();
    expect(openExecutorSession).not.toHaveBeenCalled();
  });
  it('responds only after provider work and lock release, refuses overlapping and stopped calls', async () => {
    const { controller, scheduler, reconcileCheckoutAttempts } = setup();
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    reconcileCheckoutAttempts.mockImplementationOnce(async () => {
      await pending;
      return { checked: 1 };
    });
    const finished = vi.fn();
    const result = controller.run(auth()).then(finished);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconcileCheckoutAttempts).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
    release();
    await result;
    expect(session.close).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
    await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
  });
  it('verification uses only signed requests and never leaves a timer running', async () => {
    const { controller, scheduler, reconcileCheckoutAttempts } = setup('verify');
    await vi.advanceTimersByTimeAsync(0);
    expect(reconcileCheckoutAttempts).toHaveBeenCalledTimes(0);
    await controller.run(auth());
    expect(reconcileCheckoutAttempts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reconcileCheckoutAttempts).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
  });
  it('rejects other owner, unavailable database and sweep failures, then recovers', async () => {
    const { controller, reconcileCheckoutAttempts } = setup();
    session.acquire.mockResolvedValueOnce(false);
    await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
    session.confirm.mockRejectedValueOnce(Error('unknown owner'));
    await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
    expect(reconcileCheckoutAttempts).not.toHaveBeenCalled();
    reconcileCheckoutAttempts.mockRejectedValueOnce(Error('provider'));
    await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
    await controller.run(auth());
    expect(session.close).toHaveBeenCalledTimes(4);
  });
  it('honors both billing switches and refuses an unknown mode', async () => {
    const { controller, reconcileCheckoutAttempts } = setup();
    for (const flag of ['BILLING_CHECKOUT_ATTEMPTS_ENABLED', 'BILLING_ENABLED']) {
      vi.stubEnv(flag, 'false');
      await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
      vi.stubEnv(flag, 'true');
    }
    expect(reconcileCheckoutAttempts).not.toHaveBeenCalled();
    expect(() => setup('typo')).toThrow();
  });
});
describe('worker trigger', () => {
  it('uses a fixed audience and destination with no redirects and insists on 204', async () => {
    const identity = () => new Response('a.b.c', { headers: { 'metadata-flavor': 'Google' } });
    const send = vi
      .fn()
      .mockResolvedValueOnce(identity())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await requestCheckoutRecovery(send);
    expect(send.mock.calls[0]?.[0].searchParams.get('audience')).toBe(RECOVERY_ENDPOINT);
    expect(send.mock.calls[1]).toMatchObject([
      RECOVERY_ENDPOINT,
      { method: 'POST', redirect: 'error', headers: { authorization: 'Bearer a.b.c' } },
    ]);
    send.mockResolvedValueOnce(identity()).mockResolvedValueOnce(new Response('', { status: 200 }));
    await expect(requestCheckoutRecovery(send)).rejects.toThrow('Recovery request failed');
    send.mockResolvedValueOnce(new Response('a.b.c'));
    await expect(requestCheckoutRecovery(send)).rejects.toThrow('identity');
    expect(send).toHaveBeenCalledTimes(5);
  });
  it('skips a busy tick, retries next tick after an error and stops on shutdown', async () => {
    let release!: () => void;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((r) => {
            release = r;
          }),
      )
      .mockRejectedValueOnce(Error())
      .mockResolvedValue(undefined);
    const stop = startRecoveryTrigger(send);
    await vi.advanceTimersByTimeAsync(60000);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(120000);
    stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
it('fails the tick when ownership vanishes during provider work or lock release fails', async () => {
  const { controller, reconcileCheckoutAttempts } = setup();
  reconcileCheckoutAttempts.mockImplementationOnce(async (check: () => Promise<void>) => {
    vi.mocked(openExecutorSession).mock.calls.at(-1)?.[1]();
    await check();
    return { checked: 1 };
  });
  await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
  session.close.mockRejectedValueOnce(Error());
  await expect(controller.run(auth())).rejects.toMatchObject({ status: 503 });
  await controller.run(auth());
  expect(session.close).toHaveBeenCalledTimes(3);
});
