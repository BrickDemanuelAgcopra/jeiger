/**
 * `POST /api/v1/webhooks/sms/twilio` — a reply to a text (P97b · `RST-2`
 * "two-way texting"; ADR-131 §3). The `StripeWebhookController` arrangement,
 * for Twilio's scheme.
 *
 * - **`@Public()`** — Twilio holds no JEIGER token. `X-Twilio-Signature` is the
 *   authentication: an HMAC-SHA1, under the account's auth token, of the exact
 *   URL Twilio called and the posted parameters, checked with the SDK's own
 *   `validateRequest` in every environment.
 * - **The URL is configured, not read from the request.** Behind the ingress
 *   the request's host and scheme are not what Twilio signed, so the URL is
 *   `TWILIO_SMS_INBOUND_URL`; unset, the route answers 503 and texting stays
 *   one-way — the honest state for a deployment nobody pointed Twilio at.
 * - **No `@Requires()`, waived `signed-callback`** — there is no user.
 * - **A bad signature is 403**, which Twilio does not retry. A verified message
 *   is answered with an empty TwiML `<Response/>` whether or not anybody kept
 *   it: a reply to nobody does not become somebody's by arriving again. A
 *   handler that *fails* raises, so Twilio retries and the handler's
 *   idempotency on the message id makes the retry land once.
 * - **Nothing here is logged but the message id**: a body is a person's words
 *   and `From` is their number.
 */

import {
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import twilio from 'twilio';

import { Public } from '../../../common/decorators/public.decorator.js';
import { EnvService } from '../../../env/env.service.js';
import { InboundSmsRegistry } from './inbound-sms.registry.js';

/** What the urlencoded parser leaves on the request. */
interface FormRequest {
  readonly body?: unknown;
}

/** The slice of Express's response this route uses: the TwiML's type, on success only. */
interface TypedResponse {
  type(contentType: string): unknown;
}

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

@ApiTags('webhooks')
@Controller({ path: 'webhooks/sms', version: '1' })
export class TwilioInboundController {
  constructor(
    private readonly env: EnvService,
    private readonly registry: InboundSmsRegistry,
  ) {}

  @Post('twilio')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async twilio(
    @Req() request: FormRequest,
    @Headers('x-twilio-signature') signature: string | undefined,
    // `text/xml` is set here rather than by `@Header()`, which would also label
    // a refusal's JSON body as XML (found by the P97b live walk).
    @Res({ passthrough: true }) response?: TypedResponse,
  ): Promise<string> {
    const url = this.env.optional('TWILIO_SMS_INBOUND_URL');
    if (url === undefined) {
      throw new ServiceUnavailableException('This deployment does not take inbound texts.');
    }
    const params = formParams(request.body);
    if (
      signature === undefined ||
      params === null ||
      !twilio.validateRequest(this.env.get('TWILIO_AUTH_TOKEN'), signature, url, params)
    ) {
      throw new ForbiddenException('Signature verification failed.');
    }
    const from = params.From;
    const sid = params.MessageSid;
    if (typeof from === 'string' && typeof sid === 'string' && from.length > 0) {
      await this.registry.dispatch({
        from,
        body: typeof params.Body === 'string' ? params.Body : '',
        providerMessageId: sid,
        receivedAt: new Date(),
      });
    }
    response?.type('text/xml');
    return EMPTY_TWIML;
  }
}

/** A flat string map, as Twilio posts; anything else is not a Twilio request. */
function formParams(body: unknown): Record<string, string> | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const entries = Object.entries(body as Record<string, unknown>);
  if (!entries.every(([, value]) => typeof value === 'string')) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}
