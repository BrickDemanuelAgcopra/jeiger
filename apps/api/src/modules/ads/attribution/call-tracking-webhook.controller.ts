/**
 * `POST /api/v1/webhooks/voice/:provider/tracking/:event` — a telephony
 * provider telling the ads module about a call to a **tracking number**
 * (P101d · `ADS-3`; ADR-144). The receptionist's webhook arrangement
 * (`ReceptionistWebhookController`, ADR-133 §2), one path segment deeper, so
 * neither route can ever match the other's requests.
 *
 * - **`@Public()`, no `@Requires()`, waived `signed-callback`**: the provider
 *   holds no JEIGER token; `enterprise.ads` was asked when the number was bought. The adapter named by
 *   the path verifies its signature over the exact URL it called — rebuilt
 *   from the configured webhook base and the request's own query string.
 * - An unknown provider or event is 404; an unconfigured provider 503; a bad
 *   signature 403; parameters that are not a well-formed event 400.
 * - **Nothing is logged but ids**, and the caller's number is never kept.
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
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  CALL_TRACKING_WEBHOOK_EVENTS,
  TelephonyRegistry,
  type CallTrackingWebhookEvent,
} from '../../ai/receptionist/telephony/telephony.port.js';
import { CallTrackingService } from './call-tracking.service.js';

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

@ApiTags('webhooks')
@Controller({ path: 'webhooks/voice', version: '1' })
export class CallTrackingWebhookController {
  constructor(
    private readonly telephony: TelephonyRegistry,
    private readonly calls: CallTrackingService,
  ) {}

  @Post(':provider/tracking/:event')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async tracking(
    @Param('provider') provider: string,
    @Param('event') event: string,
    @Req() request: WebhookRequest,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Res({ passthrough: true }) response?: TypedResponse,
  ): Promise<string> {
    const adapter = this.telephony.byName(provider);
    if (adapter === undefined || !isEvent(event)) throw new NotFoundException();
    if (!adapter.isConfigured()) {
      throw new ServiceUnavailableException('This deployment does not take tracked calls.');
    }
    const params = formParams(request.body);
    const url = `${adapter.trackingWebhookUrl(event)}${queryOf(request.originalUrl)}`;
    if (params === null || !adapter.verify({ url, params, headers, rawBody: request.rawBody })) {
      throw new ForbiddenException('Signature verification failed.');
    }
    const parsed = adapter.parse(event, params);
    if (parsed === null) throw new BadRequestException('Not a well-formed call event.');

    const rendered = await this.calls.handle(adapter, parsed);
    response?.type(rendered.contentType);
    return rendered.body;
  }
}

function isEvent(value: string): value is CallTrackingWebhookEvent {
  return (CALL_TRACKING_WEBHOOK_EVENTS as readonly string[]).includes(value);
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
