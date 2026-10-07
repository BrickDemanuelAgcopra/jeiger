/**
 * Email ad inventory for the Super Admin (P106e · `MON-3`; feature map §39
 * "Email & newsletter advertising": "email ad inventory, slot manager,
 * frequency caps, suppression for premium members, reporting"; §40
 * Advertising; ADR-166 §4–§5).
 *
 * Reads ask `permission.ad.read`, writes `permission.ad.manage` and are
 * audited. The frequency cap is the `ads.email.frequency_cap` config row at
 * `/admin/config`, per region; premium suppression is the `ads.free` plan
 * capability, so neither is a route here.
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
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EmailAdDecisionSchema,
  EmailAdRejectionSchema,
  EmailAdSlotPatchSchema,
  EmailAdSlotWriteSchema,
  type EmailAdBooking,
  type EmailAdBookingPage,
  type EmailAdReport,
  type EmailAdSlot,
  type EmailAdSlotList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { assertWindow, plain } from '../syndication/admin-ad-networks.controller.js';
import { EmailAdBookingsService } from './email-ad-bookings.service.js';
import {
  EmailAdBookingListQueryDto,
  EmailAdDecisionDto,
  EmailAdRejectionDto,
  EmailAdReportQueryDto,
  EmailAdSlotPatchDto,
  EmailAdSlotWriteDto,
} from './email-ads.dto.js';

const READ = 'permission.ad.read';
const MANAGE = 'permission.ad.manage';
const REPORT_MAX_DAYS = 366;

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads/email', version: '1' })
export class AdminEmailAdsController {
  constructor(private readonly bookings: EmailAdBookingsService) {}

  @Get('slots')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every email ad slot.' })
  @ApiOkResponse({ description: '`EmailAdSlotListSchema`.' })
  async slots(): Promise<EmailAdSlotList> {
    return { items: await this.bookings.slots({ openOnly: false }) };
  }

  @Post('slots')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Add a slot to an email template, as a draft.',
    description: 'One slot per template and position (`slot_taken`).',
  })
  @ApiOkResponse({ description: 'The slot.' })
  async createSlot(
    @Body() body: EmailAdSlotWriteDto,
    @CurrentUser() principal: Principal,
  ): Promise<EmailAdSlot> {
    const write = parseOrRefuse(EmailAdSlotWriteSchema, plain(body));
    return answer(() => this.bookings.createSlot(write, principal.id));
  }

  @Put('slots/:slotId')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Open, close or rename a slot.',
    description:
      'A closed slot is filled in no email and takes no booking; bookings keep their terms.',
  })
  @ApiOkResponse({ description: 'The slot.' })
  async updateSlot(
    @Param('slotId', ParseUUIDPipe) slotId: string,
    @Body() body: EmailAdSlotPatchDto,
    @CurrentUser() principal: Principal,
  ): Promise<EmailAdSlot> {
    const patch = parseOrRefuse(EmailAdSlotPatchSchema, plain(body));
    return answer(() => this.bookings.updateSlot(slotId, patch, principal.id));
  }

  @Get('bookings')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Email bookings, newest first.' })
  @ApiOkResponse({ description: '`EmailAdBookingPageSchema`.' })
  list(@Query() query: EmailAdBookingListQueryDto): Promise<EmailAdBookingPage> {
    return this.bookings.list({
      status: query.status ?? null,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Post('bookings/:bookingId/approve')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Approve a booking: it fills its slot from its first day.' })
  @ApiOkResponse({ description: 'The booking, `approved`.' })
  async approve(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: EmailAdDecisionDto,
    @CurrentUser() principal: Principal,
  ): Promise<EmailAdBooking> {
    const decision = parseOrRefuse(EmailAdDecisionSchema, plain(body));
    return answer(() => this.bookings.approve(bookingId, principal.id, decision.note ?? null));
  }

  @Post('bookings/:bookingId/reject')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'Reject a booking, saying why.' })
  @ApiOkResponse({ description: 'The booking, `rejected`.' })
  async reject(
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: EmailAdRejectionDto,
    @CurrentUser() principal: Principal,
  ): Promise<EmailAdBooking> {
    const decision = parseOrRefuse(EmailAdRejectionSchema, plain(body));
    return answer(() => this.bookings.reject(bookingId, principal.id, decision.note));
  }

  @Get('report')
  @RequiresPermission(READ)
  @ApiOperation({
    summary:
      'Each slot’s days: recipients considered, filled, suppressed as premium, capped, unfilled, clicks.',
    description: 'At most 366 days.',
  })
  @ApiOkResponse({ description: '`EmailAdReportSchema`.' })
  async report(@Query() query: EmailAdReportQueryDto): Promise<EmailAdReport> {
    assertWindow(query.from, query.to, REPORT_MAX_DAYS);
    return this.bookings.report(query.from, query.to);
  }
}
