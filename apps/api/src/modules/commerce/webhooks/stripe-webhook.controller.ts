/**
 * `POST /api/v1/webhooks/stripe` and `POST /api/v1/webhooks/stripe/connect` —
 * the unauthenticated routes in this module (`PAY-1`; PDD §14 "Webhooks
 * signature-verified and idempotent").
 *
 * ## Two destinations, two secrets (TASK-191)
 *
 * Stripe delivers an Express account's `account.updated` and `payout.*` only
 * to an event destination scoped to *Connected accounts*; one scoped to *Your
 * account* never sees them (docs.stripe.com/connect/webhooks). Each
 * destination signs with its own `whsec_`. So each has its own route and its
 * own secret — `STRIPE_WEBHOOK_SECRET` for the platform's events,
 * `STRIPE_CONNECT_WEBHOOK_SECRET` for connected accounts' — rather than one
 * route trying both: a delivery verifies against exactly one secret, and a
 * leaked secret signs for one destination only. Both feed the same
 * dispatcher, whose claim on the event id keeps either idempotent.
 *
 * ## The signature is verified here, against the real library, in every environment
 *
 * `Stripe.webhooks.constructEvent` is called directly rather than through
 * `STRIPE_GATEWAY`. That is deliberate and it is the one place this module does
 * not go through its port: signature verification is a *security control*, not
 * an API call, and a fake gateway that "verified" a signature would make the
 * integration test prove nothing about the thing most worth proving. The
 * integration suite generates a real `whsec_` secret, signs a payload with
 * `Stripe.webhooks.generateTestHeaderString`, and this code verifies it exactly
 * as it would in production.
 *
 * It needs the **raw** body — a re-serialised JSON object has different
 * whitespace and fails every time — which is why `bootstrap.ts` passes
 * `rawBody: true` to `NestFactory.create`. That flag makes
 * `@nestjs/platform-express` attach a `verify` hook to the JSON parser
 * (`getBodyParserOptions`), so `request.rawBody` survives the explicit
 * `useBodyParser('json', …)` call that sets the size limit.
 *
 * ## Four decorators, each load-bearing
 *
 * - **`@Public()`** — Stripe holds no JEIGER token. The signature *is* the
 *   authentication, and it is stronger than a bearer token would be: it proves
 *   the payload was not altered, which a token does not.
 * - **No `@RequiresIdempotencyKey()`** — Stripe does not send one. Idempotency
 *   here is the `webhook_events` unique index on the provider's own event id,
 *   which is the identifier that actually repeats across a retry.
 * - **No `@Requires()`** — there is no user and therefore no capability to
 *   gate. PDD §6 resolves what a *person* may do.
 * - **No throttle decorator** — the `default` bucket applies. CLAUDE.md names
 *   four surfaces that get a stricter one and this is not among them; a
 *   stricter bucket here would drop legitimate Stripe retries during exactly
 *   the burst (a failed batch being redelivered) that must not be dropped.
 *
 * ## It answers 200 even when the handler failed
 *
 * Once the signature verifies, the delivery is recorded and the response is
 * 200. A non-2xx tells Stripe to retry for three days, and an event this code
 * cannot handle does not become handleable by arriving a thousand more times —
 * what it needs is an operator, and a `failed` row in the webhook log is how
 * they find it. The one case where a retry genuinely helps is the database
 * being unreachable, and *that* fails before the recording, so the request
 * throws and Stripe does retry. The split falls out of the ordering.
 *
 * A **bad signature is a 400**, which Stripe does not retry, and which is the
 * correct answer to a request that is not from Stripe.
 */

import {
  BadRequestException,
  Controller,
  Headers,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Stripe } from 'stripe';

import { Public } from '../../../common/decorators/public.decorator.js';
import { EnvService } from '../../../env/env.service.js';
import { WebhookDispatcherService } from './webhook-dispatcher.service.js';

/** What `bootstrap.ts`'s `rawBody: true` puts on the request. */
interface RawBodyRequest {
  readonly rawBody?: Buffer;
}

/** The `.env.example` placeholder; treated as "not configured", not as a secret. */
const PLACEHOLDER_SECRET = 'whsec_replace_me';

@ApiTags('webhooks')
@Controller({ path: 'webhooks', version: '1' })
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly env: EnvService,
    private readonly dispatcher: WebhookDispatcherService,
  ) {}

  @Post('stripe')
  @Public()
  @ApiOperation({
    summary: 'Stripe event delivery.',
    description:
      'Signature-verified with the endpoint secret and idempotent on the provider event id. A replayed delivery is recorded as a duplicate and changes nothing.',
  })
  // Excluded from the public document: it is not a route any client calls, and
  // publishing its shape only helps somebody probing for an unsigned path.
  @ApiExcludeEndpoint()
  async stripe(
    @Req() request: RawBodyRequest,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ received: true; status: string }> {
    return this.receive(request, signature, this.env.get('STRIPE_WEBHOOK_SECRET'));
  }

  @Post('stripe/connect')
  @Public()
  @ApiOperation({
    summary: 'Stripe event delivery from connected accounts.',
    description:
      'The Connected-accounts destination (account.updated, payout.*), verified with its own secret; otherwise as POST /webhooks/stripe.',
  })
  @ApiExcludeEndpoint()
  async stripeConnect(
    @Req() request: RawBodyRequest,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ received: true; status: string }> {
    // `optional`, not `get`: the key is optional in the schema, and `get` throws
    // on an unset one — a 500 where the unconfigured answer is 503 (TASK-194).
    return this.receive(
      request,
      signature,
      this.env.optional('STRIPE_CONNECT_WEBHOOK_SECRET') ?? '',
    );
  }

  private async receive(
    request: RawBodyRequest,
    signature: string | undefined,
    secret: string,
  ): Promise<{ received: true; status: string }> {
    if (secret.length === 0 || secret === PLACEHOLDER_SECRET) {
      // 503 rather than 400: the request may be perfectly valid; this
      // deployment simply has no endpoint secret to check it against.
      throw new ServiceUnavailableException('This deployment cannot accept Stripe webhooks.');
    }

    const raw = request.rawBody;
    if (raw === undefined) {
      // Only reachable if `rawBody: true` is lost from `bootstrap.ts`. Loud,
      // because the alternative is silently verifying nothing.
      this.logger.error(
        'No raw body on a Stripe webhook request; NestFactory.create must be given rawBody: true.',
      );
      throw new ServiceUnavailableException('This deployment cannot verify webhook signatures.');
    }

    if (signature === undefined) {
      throw new BadRequestException('Missing stripe-signature header.');
    }

    let event: Stripe.Event;
    try {
      event = Stripe.webhooks.constructEvent(raw, signature, secret);
    } catch (error) {
      // A 400, which Stripe does not retry. The message is not echoed: it can
      // name the tolerance window and the expected scheme, which is a free hint
      // to whoever is probing.
      this.logger.warn(
        `rejected a Stripe webhook: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new BadRequestException('Signature verification failed.');
    }

    const outcome = await this.dispatcher.dispatch({
      id: event.id,
      type: event.type,
      payload: event as unknown as Record<string, unknown>,
    });

    return { received: true, status: outcome.status };
  }
}
