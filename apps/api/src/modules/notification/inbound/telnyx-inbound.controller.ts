/**
 * `POST /api/v1/webhooks/sms/telnyx` — a reply to a text (`RST-2` "two-way
 * texting"; ADR-131 §3, its webhook superseded by ADR-175 §3 at TASK-111). The
 * `StripeWebhookController` arrangement, for Telnyx's scheme.
 *
 * - **`@Public()`** — Telnyx holds no JEIGER token. `telnyx-signature-ed25519`
 *   is the authentication: Ed25519 under the account's key over
 *   `telnyx-timestamp|raw body`, refused outside the 300 s window
 *   (`verifyTelnyxSignature`). The URL is not part of what Telnyx signs, so
 *   unlike Twilio's route nothing about it is configured.
 * - **Available when `TELNYX_PUBLIC_KEY` is set**; unset, the route answers 503
 *   and texting stays one-way — the honest state for a deployment nobody
 *   pointed a Messaging Profile at.
 * - **No `@Requires()`, waived `signed-callback`** — there is no user.
 * - **The profile posts every event here** (sent, finalized, received…); only
 *   `message.received` is a reply. Every other verified event is answered 200
 *   and dropped, so Telnyx does not retry it.
 * - **A bad or stale signature is 403.** A verified reply is answered 200
 *   whether or not anybody kept it: a reply to nobody does not become
 *   somebody's by arriving again. A handler that *fails* raises, so Telnyx
 *   retries, and the handler's idempotency on the message id
 *   (`data.payload.id`) makes the retry — or a replay inside the window —
 *   land once.
 * - **Nothing here is logged but ids**: a body is a person's words and `from`
 *   is their number.
 */

import {
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { telnyxPublicKey, verifyTelnyxSignature } from '../../../common/telnyx/telnyx-signature.js';
import { EnvService } from '../../../env/env.service.js';
import { InboundSmsRegistry, type InboundSms } from './inbound-sms.registry.js';

/** What `bootstrap.ts`'s `rawBody: true` puts on the request. */
interface RawBodyRequest {
  readonly rawBody?: Buffer;
}

/** What the route answers; Telnyx reads only the status. */
export interface TelnyxInboundAnswer {
  readonly received: boolean;
}

const E164 = /^\+[1-9]\d{1,14}$/u;

@ApiTags('webhooks')
@Controller({ path: 'webhooks/sms', version: '1' })
export class TelnyxInboundController {
  constructor(
    private readonly env: EnvService,
    private readonly registry: InboundSmsRegistry,
    /** The clock the signature window and `receivedAt` are read from; the tests move it. */
    @Optional() private readonly now: () => number = Date.now,
  ) {}

  @Post('telnyx')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async telnyx(
    @Req() request: RawBodyRequest,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ): Promise<TelnyxInboundAnswer> {
    const configured = this.env.optional('TELNYX_PUBLIC_KEY');
    const key = configured === undefined ? null : telnyxPublicKey(configured);
    if (key === null) {
      throw new ServiceUnavailableException('This deployment does not take inbound texts.');
    }
    const now = this.now();
    if (!verifyTelnyxSignature(key, headers, request.rawBody, now)) {
      throw new ForbiddenException('Signature verification failed.');
    }
    const message = inboundMessage(request.rawBody, now);
    if (message === null) return { received: false };
    await this.registry.dispatch(message);
    return { received: true };
  }
}

/**
 * A `message.received` event read into an {@link InboundSms}, or `null` for any
 * other event or a payload without a sender and an id. Read from the verified
 * bytes, the shape of Telnyx's `inboundMessage` example: `data.event_type`,
 * `data.payload.id`, `data.payload.from.phone_number`, `data.payload.text`.
 */
export function inboundMessage(
  rawBody: Buffer | undefined,
  nowMs: number = Date.now(),
): InboundSms | null {
  if (rawBody === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
  } catch {
    return null;
  }
  const data = field(parsed, 'data');
  if (field(data, 'event_type') !== 'message.received') return null;
  const payload = field(data, 'payload');
  const id = field(payload, 'id');
  const from = field(field(payload, 'from'), 'phone_number');
  const text = field(payload, 'text');
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof from !== 'string' || !E164.test(from)) return null;
  return {
    from,
    body: typeof text === 'string' ? text : '',
    providerMessageId: id,
    receivedAt: new Date(nowMs),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
