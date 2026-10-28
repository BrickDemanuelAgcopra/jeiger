/**
 * `POST /api/v1/webhooks/voice/:provider/:event` — a telephony provider
 * telling the AI receptionist what happened on a call (P99a · `AIP-1`;
 * ADR-133 §2; Telnyx since TASK-111, ADR-175 §5). The `TelnyxInboundController`
 * arrangement, for voice.
 *
 * - **`@Public()`, no `@Requires()`, waived `signed-callback`**: the provider
 *   holds no JEIGER token and there is no user — the business's add-on is
 *   asked of its owner inside, on every call. The adapter named by the path verifies the
 *   provider's signature over whatever its scheme signs — Telnyx's covers the
 *   raw body and a timestamp; the URL, rebuilt from the configured webhook base
 *   plus the request's own query string (behind the ingress the request's host
 *   is not the public one), travels with it for a scheme that signs that.
 * - An unknown provider or event is 404; a provider whose credentials or
 *   public base are not deployed is 503; a bad signature is 403 (not retried);
 *   parameters that are not a well-formed event are 400.
 * - **The answer is the provider's markup** (TeXML), typed here rather than by
 *   `@Header()` so a refusal's JSON is not labelled XML (P97b's live walk).
 * - **Nothing is logged but ids**: a caller's words and number are theirs.
 */

import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { RECEPTIONIST_WEBHOOK_EVENTS, type ReceptionistWebhookEvent } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { ReceptionistCallService } from './receptionist-call.service.js';
import { TelephonyRegistry } from './telephony/telephony.port.js';

/** What the urlencoded parser, `rawBody: true` and Express leave on the request. */
interface WebhookRequest {
  readonly body?: unknown;
  readonly rawBody?: Buffer;
  readonly originalUrl?: string;
}

/** The slice of Express's response this route uses. */
interface TypedResponse {
  type(contentType: string): unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

@ApiTags('webhooks')
@Controller({ path: 'webhooks/voice', version: '1' })
export class ReceptionistWebhookController {
  constructor(
    private readonly telephony: TelephonyRegistry,
    private readonly calls: ReceptionistCallService,
  ) {}

  @Post(':provider/:event')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async voice(
    @Param('provider') provider: string,
    @Param('event') event: string,
    @Query('call') call: string | undefined,
    @Req() request: WebhookRequest,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Res({ passthrough: true }) response?: TypedResponse,
  ): Promise<string> {
    const adapter = this.telephony.byName(provider);
    if (adapter === undefined || !isEvent(event)) throw new NotFoundException();
    if (!adapter.isConfigured()) {
      throw new ServiceUnavailableException('This deployment does not take receptionist calls.');
    }
    const params = formParams(request.body);
    const url = `${adapter.webhookUrl(event)}${queryOf(request.originalUrl)}`;
    if (params === null || !adapter.verify({ url, params, headers, rawBody: request.rawBody })) {
      throw new ForbiddenException('Signature verification failed.');
    }
    const parsed = adapter.parse(event, params);
    if (parsed === null) throw new BadRequestException('Not a well-formed call event.');
    const callId = typeof call === 'string' && UUID.test(call) ? call : null;

    const rendered = await this.calls.handle(adapter, parsed, callId);
    response?.type(rendered.contentType);
    return rendered.body;
  }
}

function isEvent(value: string): value is ReceptionistWebhookEvent {
  return (RECEPTIONIST_WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/** The query string exactly as it was called, `?` included, or nothing. */
function queryOf(originalUrl: string | undefined): string {
  if (originalUrl === undefined) return '';
  const index = originalUrl.indexOf('?');
  return index < 0 ? '' : originalUrl.slice(index);
}

/** A flat string map, as providers post; anything else is not a provider request. */
function formParams(body: unknown): Record<string, string> | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const entries = Object.entries(body as Record<string, unknown>);
  if (!entries.every(([, value]) => typeof value === 'string')) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}
