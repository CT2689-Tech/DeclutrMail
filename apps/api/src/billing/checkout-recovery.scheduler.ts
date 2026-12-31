import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { runWithBillingReadSignal } from './provider-signal.js';
import { openExecutorSession } from '../db/executor-session.js';
import { BillingReconciliationService } from './billing-reconciliation.service.js';
import { durableCheckoutEnabled } from './checkout-attempts.js';

const RECOVERY_INTERVAL_MS = 60_000;

/** The API alone holds checkout signing secrets. In request mode keep the
 * authenticated request open for the entire sweep, including lock release. */
@Injectable()
export class CheckoutRecoveryScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CheckoutRecoveryScheduler.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = false;
  constructor(private readonly reconciliation: BillingReconciliationService) {}

  private enabled() {
    return !this.stopped && process.env.BILLING_ENABLED === 'true' && durableCheckoutEnabled();
  }

  onModuleInit(): void {
    const mode = process.env.CHECKOUT_RECOVERY_MODE ?? 'timer';
    if (!['timer', 'verify', 'request'].includes(mode))
      throw new Error('Unknown checkout recovery mode');
    if (!this.enabled() || mode !== 'timer') return;
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), RECOVERY_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async trigger() {
    if (!this.enabled()) return false;
    const mode = process.env.CHECKOUT_RECOVERY_MODE;
    if (mode !== 'verify' && mode !== 'request') return false;
    const success = await this.sweep();
    if (success && mode === 'verify')
      console.log(JSON.stringify({ kind: 'billing.checkout_recovery.verified' }));
    return success;
  }

  private async sweep(): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    const mode = process.env.CHECKOUT_RECOVERY_MODE;
    try {
      if (mode !== 'request' && mode !== 'verify') {
        const result = await this.reconciliation.reconcileCheckoutAttempts();
        if (result.checked || result.unavailable)
          this.logger.log(JSON.stringify({ kind: 'billing.checkout_recovery.swept', ...result }));
        return true;
      }
      const loss = new AbortController();
      const signal = AbortSignal.any([loss.signal, AbortSignal.timeout(150000)]);
      const session = await openExecutorSession('recovery', () => loss.abort());
      const check = async () => {
        signal.throwIfAborted();
        if (this.stopped) throw new Error('Recovery stopping');
        try {
          await session.confirm();
        } catch {
          loss.abort();
          throw new Error('Recovery ownership lost');
        }
        signal.throwIfAborted();
      };
      try {
        if (!(await session.acquire())) return false;
        await check();
        const result = await runWithBillingReadSignal(signal, () =>
          this.reconciliation.reconcileCheckoutAttempts(check),
        );
        await check();
        if (result.checked || result.unavailable)
          this.logger.log(JSON.stringify({ kind: 'billing.checkout_recovery.swept', ...result }));
      } finally {
        await session.close();
      }
      console.log(JSON.stringify({ kind: 'billing.checkout_recovery.completed', mode }));
      return true;
    } catch {
      console.error(JSON.stringify({ level: 'error', kind: 'billing.checkout_recovery.failed' }));
      return false;
    } finally {
      this.running = false;
    }
  }
}
