/**
 * `POST /webhooks/veriff` — the ID provider's decision (P70 · `VER-1`).
 *
 * The Stripe webhook's shape: `@Public()` because Veriff has no JEIGER
 * session, verified inside the handler against the raw body
 * (`bootstrap.ts`'s `rawBody: true`), and excluded from the public API
 * document because no client calls it. **No `@Requires()`**: there is no
 * principal to resolve a capability for; the `@Requires` sweep waives it as
 * `signed-callback`.
 *
 * - A bad or missing signature is **401** and changes nothing.
 * - A payload that is not a decision (Veriff's event webhooks) is acknowledged
 *   and ignored — a non-2xx would only make Veriff retry something JEIGER does
 *   not want.
 * - A decision is applied once: the attempt is looked up by session id under
 *   its row lock, and a redelivery finds it already decided (`stale`).
 *
 * Nothing from the body is echoed or logged beyond the outcome: the payload
 * carries a name and a date of birth.
 */

import {
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { PersonVerificationService } from './person-verification.service.js';
import { IdVerificationProviders, type WebhookHeaders } from './providers/id-verification.js';

interface WebhookRequest {
  readonly rawBody?: Buffer;
  readonly body?: unknown;
  readonly headers: WebhookHeaders;
}

@ApiTags('webhooks')
@Controller({ path: 'webhooks', version: '1' })
export class VeriffWebhookController {
  private readonly logger = new Logger(VeriffWebhookController.name);

  constructor(
    private readonly providers: IdVerificationProviders,
    private readonly verification: PersonVerificationService,
  ) {}

  @Post('veriff')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async veriff(@Req() request: WebhookRequest): Promise<{ received: true; status: string }> {
    const adapter = this.providers.byName('veriff');
    if (adapter === null || !adapter.configured()) {
      throw new ServiceUnavailableException('This deployment cannot accept Veriff webhooks.');
    }
    const raw = request.rawBody;
    if (raw === undefined) {
      this.logger.error(
        'No raw body on a Veriff webhook request; NestFactory.create must be given rawBody: true.',
      );
      throw new ServiceUnavailableException('This deployment cannot verify webhook signatures.');
    }
    if (!adapter.verifyWebhook(raw, request.headers)) {
      this.logger.warn('rejected a Veriff webhook with a missing or wrong signature');
      throw new UnauthorizedException('Signature verification failed.');
    }

    const decision = adapter.parseDecision(request.body);
    if (decision === null) return { received: true, status: 'ignored' };

    const status = await this.verification.providerDecision(adapter.name, decision);
    this.logger.log(`Veriff decision for session ${decision.sessionId}: ${status}`);
    return { received: true, status };
  }
}
