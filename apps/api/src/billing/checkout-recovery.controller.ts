import {
  Controller,
  Headers,
  HttpCode,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PubSubOidcVerifier } from '../webhooks/oidc-verifier.js';
import { CheckoutRecoveryScheduler } from './checkout-recovery.scheduler.js';
import { RECOVERY_ENDPOINT, RECOVERY_IDENTITY } from './checkout-recovery.trigger.js';

@Controller('internal/checkout-recovery')
export class CheckoutRecoveryController {
  private readonly verifier = new PubSubOidcVerifier({
    audience: RECOVERY_ENDPOINT,
    serviceAccountEmail: RECOVERY_IDENTITY,
  });
  constructor(private readonly scheduler: CheckoutRecoveryScheduler) {}
  @Post()
  @HttpCode(204)
  async run(@Headers('authorization') authorization?: string) {
    const proof = await this.verifier.verify(authorization);
    if (
      !proof.ok ||
      !Number.isSafeInteger(proof.claims.exp) ||
      !Number.isSafeInteger(proof.claims.iat) ||
      proof.claims.exp <= Math.floor(Date.now() / 1000)
    )
      throw new UnauthorizedException();
    if (!(await this.scheduler.trigger())) throw new ServiceUnavailableException();
  }
}
