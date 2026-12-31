import {
  Controller,
  Headers,
  HttpCode,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { googleOAuthClient } from '../gmail/google-oauth-client.js';
import { CheckoutRecoveryScheduler } from './checkout-recovery.scheduler.js';
import { RECOVERY_ENDPOINT, RECOVERY_IDENTITY } from './checkout-recovery.trigger.js';

@Controller('internal/checkout-recovery')
export class CheckoutRecoveryController {
  private readonly verifier = googleOAuthClient({});
  constructor(private readonly scheduler: CheckoutRecoveryScheduler) {}
  @Post()
  @HttpCode(204)
  async run(@Headers('authorization') authorization?: string) {
    const idToken =
      authorization &&
      authorization.length <= 8192 &&
      /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization)?.[1];
    if (!idToken) throw new UnauthorizedException();
    // Verification errors can include token material. Return only a generic
    // status and never attach provider exceptions to logs or responses.
    const ticket = await this.verifier
      .verifyIdToken({ idToken, audience: RECOVERY_ENDPOINT })
      .catch(() => null);
    const claims = ticket?.getPayload();
    const now = Math.floor(Date.now() / 1000);
    if (
      !claims ||
      !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
      claims.aud !== RECOVERY_ENDPOINT ||
      claims.email !== RECOVERY_IDENTITY ||
      claims.email_verified !== true ||
      !Number.isSafeInteger(claims.exp) ||
      !Number.isSafeInteger(claims.iat) ||
      claims.exp <= now ||
      claims.iat > now + 60
    )
      throw new UnauthorizedException();
    if (!(await this.scheduler.trigger())) throw new ServiceUnavailableException();
  }
}
