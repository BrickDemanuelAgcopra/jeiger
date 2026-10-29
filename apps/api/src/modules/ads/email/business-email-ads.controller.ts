/**
 * A business buying email placements (P106e · `MON-3`; feature map §39 "Email &
 * newsletter advertising": advertisers "buy email placements"; ADR-166 §4).
 *
 * `permission.marketing.manage` at the business. Requesting a booking carries
 * `@Requires('ads.campaigns')` and asks `email_ads` in the service; reading
 * and cancelling do not, so a lapsed plan can still stop a booking.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EmailAdBookingRequestSchema,
  type EmailAdBooking,
  type EmailAdBookingReport,
  type EmailAdSlot,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import type { AdsHttpRequest } from '../ads.controller.js';
import { answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { plain } from '../syndication/admin-ad-networks.controller.js';
import { EmailAdBookingsService } from './email-ad-bookings.service.js';
import { EmailAdBookingRequestDto } from './email-ads.dto.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';

const MARKETING = 'permission.marketing.manage';
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-ads')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/ads/email', version: '1' })
export class BusinessEmailAdsController {
  constructor(private readonly bookings: EmailAdBookingsService) {}

  @Get('slots')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'The email slots taking bookings.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async slots(): Promise<{ items: EmailAdSlot[] }> {
    return { items: await this.bookings.slots({ openOnly: true }) };
  }

  @Get('bookings')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'This business’s email bookings, newest first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: EmailAdBooking[] }> {
    return { items: await this.bookings.bookingsOf(businessId) };
  }

  @Post('bookings')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('ads.campaigns')
  @ApiOperation({
    summary: 'Book one of the business’s auction campaigns into an email slot.',
    description:
      'Priced per thousand sends by the `ad_email` fee row, fixed now; needs a billable advertiser; ' +
      'reviewed before it runs.',
  })
  @ApiOkResponse({ description: 'The booking, `in_review`.' })
  async request(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: EmailAdBookingRequestDto,
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
  ): Promise<EmailAdBooking> {
    const write = parseOrRefuse(EmailAdBookingRequestSchema, plain(body));
    return answer(() =>
      this.bookings.request(businessId, write, principal.id, buildFlagContext(request)),
    );
  }

  @Get('bookings/:bookingId')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'A booking and its days: sends and clicks.' })
  @ApiOkResponse({ description: '`EmailAdBookingReportSchema`.' })
  async report(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ): Promise<EmailAdBookingReport> {
    return answer(() => this.bookings.reportOf(businessId, bookingId));
  }

  @Post('bookings/:bookingId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Cancel a booking. Sends already made stay counted.' })
  @ApiOkResponse({ description: 'The booking, `cancelled`.' })
  async cancel(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @CurrentUser() principal: Principal,
  ): Promise<EmailAdBooking> {
    return answer(() => this.bookings.cancel(businessId, bookingId, principal.id));
  }
}
