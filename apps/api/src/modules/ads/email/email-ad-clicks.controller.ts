/**
 * `POST /ads/email/clicks` — the page an email unit opened reports the click
 * (P106e · `MON-3`; ADR-166 §5).
 *
 * The unit's link is the promoted page **on JEIGER** with `?eac=<token>` (q503),
 * so the link works whether or not this call is ever made; the page sends the
 * token here. It carries no `@Requires()`: `@Public()` and waived `beacon`
 * in the sweep, because the token is a server-minted
 * id naming a send group, never a person, and it is the only credential. A
 * click is counted once per viewer and day, and the answer is the same 204
 * whatever happened — an unknown token, a repeat, a counted click.
 */

import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { buildRequestContext } from '../../identity/request-context.js';
import type { AdsHttpRequest } from '../ads.controller.js';
import { EmailAdBookingsService } from './email-ad-bookings.service.js';
import { EmailAdClickDto } from './email-ads.dto.js';

@ApiTags('ads')
@Controller({ path: 'ads/email', version: '1' })
export class EmailAdClicksController {
  constructor(private readonly bookings: EmailAdBookingsService) {}

  @Post('clicks')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Report a click on an email ad unit (the `eac` token of its link).' })
  @ApiNoContentResponse({ description: 'Always.' })
  async click(@Req() request: AdsHttpRequest, @Body() body: EmailAdClickDto): Promise<void> {
    const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
    await this.bookings.click(body.token, {
      ...(client.ip === undefined ? {} : { ip: client.ip }),
      ...(client.userAgent === undefined ? {} : { userAgent: client.userAgent }),
    });
  }
}
