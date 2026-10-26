/**
 * `POST /api/v1/notifications/ses-events` — Amazon SNS delivering SES bounces
 * and complaints (TASK-174 · `NOT-3`; PRD §12 q1279).
 *
 * - **`@Public()`** — SNS holds no JEIGER token; the message signature, the
 *   certificate's host and the expected topic are the authentication
 *   (`SesEventsService`).
 * - **No `@Requires()`** — there is no person to ask `can()` about (the
 *   requires sweep's `signed-callback` waiver).
 * - **A text body** — SNS posts `text/plain; charset=UTF-8`, which the JSON
 *   parser leaves alone; `bootstrap.ts` gives this one path a text parser with
 *   the same 256 kB limit, so the body arrives as the exact string SNS sent.
 * - **Answers** — 204 for a message handled, a duplicate or one deliberately
 *   ignored (a transient bounce: retrying it changes nothing); 403 for a
 *   message that is not from an expected topic or does not verify, which SNS
 *   does not retry and which is the right answer to a forgery; a failure
 *   while acting on a verified message is a 5xx, so SNS retries it.
 */

import {
  BadRequestException,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { SesEventsService } from './ses-events.service.js';

/** The path `bootstrap.ts` gives a text parser. */
export const SES_EVENTS_PATH = '/api/v1/notifications/ses-events';

interface TextRequest {
  readonly body?: unknown;
}

@ApiTags('webhooks')
@Controller({ path: 'notifications/ses-events', version: '1' })
export class SesEventsController {
  constructor(private readonly events: SesEventsService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiExcludeEndpoint()
  async receive(@Req() request: TextRequest): Promise<void> {
    if (typeof request.body !== 'string' || request.body.length === 0) {
      throw new BadRequestException('An SNS message is a text body.');
    }
    const result = await this.events.handle(request.body);
    if (result.kind === 'rejected') {
      throw new ForbiddenException(`This message was refused (${result.why}).`);
    }
  }
}
