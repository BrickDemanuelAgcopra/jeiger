/**
 * The fundraising routes (`RSVP-5`; feature map §14 row 6, §28 row 4; P103b).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /events/:eventId/fundraising` | `@Public()`; the event's visibility — the campaign, its totals, your own part |
 * | `GET /events/:eventId/fundraising/donors` | `@Public()`; the event's visibility |
 * | `POST /events/:eventId/fundraising/donations` | none — waived `universal`; `fundraising` in the service; `Idempotency-Key` |
 * | `POST`/`DELETE /events/:eventId/fundraising/pledge` | none — waived `universal`; your own pledge |
 * | `GET /events/:eventId/fundraising/manage` | editors only (404 otherwise) |
 * | `PUT …/fundraising/manage/campaign` | `@Requires('event.create.fundraising')`, editors; audited |
 * | `POST …/fundraising/manage/campaign/close` | none — waived `universal`; editors; audited |
 * | `POST …/fundraising/manage/donations/:donationId/refund` | none — waived `universal`; editors; audited |
 * | `GET /me/donations` | none — a read of your own donations |
 *
 * ## Why only one route carries a key
 *
 * §29 sells **running a fundraiser** — `event.create.fundraising`, gated by the
 * `fundraising` flag — so the route that turns a campaign on or changes what it
 * asks for carries `@Requires()`. Giving is not a capability any tier is sold,
 * so the donor's routes carry none and the service asks the flag in the donor's
 * own context (ADR-104 §9). **Closing early and refunding carry none either**:
 * switching fundraising off must stop new money, never strand money already
 * given — the P85d rule — so an organizer can always stop and give back.
 *
 * No class-level `@ApiBearerAuth()`: two routes are `@Public()` (the ticket
 * routes' arrangement), and the organizer's sit under a `manage/` segment so no
 * literal is shadowed by a parameterised path (P54, P82b).
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  DonationInputSchema,
  DonationRefundInputSchema,
  FundraisingCampaignInputSchema,
  PledgeInputSchema,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { RsvpEventParamDto } from './dto/rsvp.dto.js';
import {
  DonationCheckoutResponse,
  DonationDto,
  DonationParamDto,
  DonationRefundDto,
  DonationResponse,
  DonorListQueryDto,
  DonorListResponse,
  FundraisingCampaignDto,
  FundraisingCampaignResponse,
  FundraisingSummaryResponse,
  FundraisingViewResponse,
  PledgeDto,
  PledgeResponse,
} from './dto/fundraising.dto.js';
import { actorOf, parse, type ActorRequest } from './rsvp.controller.js';
import { translateRsvpError } from './rsvp-errors.js';
import { FundraisingCampaignService } from './fundraising/fundraising-campaign.service.js';
import { FundraisingDonorService } from './fundraising/fundraising-donor.service.js';

@ApiTags('rsvps')
@Controller({ path: 'events/:eventId/fundraising', version: '1' })
export class EventFundraisingController {
  constructor(private readonly donors: FundraisingDonorService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'A fundraising campaign, its totals, and your own part in it (RSVP-5).',
    description:
      'Anybody who may see the event sees the campaign and the totals bar. A signed-in caller also ' +
      'sees their own donations and open pledge; a payment still being decided is settled on the way.',
  })
  @ApiOkResponse({ type: FundraisingViewResponse })
  @ApiNotFoundResponse({ description: 'No such event, or you may not see it.' })
  async view(
    // `@Req()` and not `@CurrentUser()`, which throws on a `@Public()` route.
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<FundraisingViewResponse> {
    const principal = request.user ?? null;
    return translateRsvpError(async () =>
      this.donors.view(
        principal?.id ?? null,
        principal === null ? null : actorOf(principal, request),
        params.eventId,
      ),
    );
  }

  @Get('donors')
  @Public()
  @ApiOperation({
    summary: 'The donor list, newest first (RSVP-5).',
    description:
      'Every gift that arrived. An anonymous donor’s line has no name, for everybody — the ' +
      'organizer included.',
  })
  @ApiOkResponse({ type: DonorListResponse })
  @ApiNotFoundResponse({ description: 'No such event, or you may not see it.' })
  async donorList(
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Query() query: DonorListQueryDto,
  ): Promise<DonorListResponse> {
    return translateRsvpError(async () =>
      this.donors.donors(request.user?.id ?? null, params.eventId, query.page ?? 1),
    );
  }

  @Post('donations')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Give to the campaign and open the payment (RSVP-5).',
    description:
      'The gift plus the donation fee is charged to a card the donor enters on the page: the ' +
      'response carries the Stripe Elements client secret. The gift counts when the money arrives.',
  })
  @ApiOkResponse({ type: DonationCheckoutResponse })
  @ApiConflictResponse({
    description: 'The campaign has closed, fundraising is off, or payouts are not set up.',
  })
  async donate(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: DonationDto,
  ): Promise<DonationCheckoutResponse> {
    const input = parse(DonationInputSchema, body);
    return translateRsvpError(async () =>
      this.donors.donate(actorOf(principal, request), params.eventId, input),
    );
  }

  @Post('pledge')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Promise to give before the campaign closes (RSVP-5).',
    description:
      'No card and no money. One open pledge per person; it is reminded before the deadline, kept ' +
      'by a donation that names it, and expires when the campaign closes.',
  })
  @ApiOkResponse({ type: PledgeResponse })
  @ApiConflictResponse({ description: 'The campaign has closed, or you already have a pledge.' })
  async pledge(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: PledgeDto,
  ): Promise<PledgeResponse> {
    const input = parse(PledgeInputSchema, body);
    return translateRsvpError(async () =>
      this.donors.pledge(actorOf(principal, request), params.eventId, input),
    );
  }

  @Delete('pledge')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw your open pledge (RSVP-5).' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ description: 'You have no open pledge here.' })
  async withdrawPledge(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.donors.withdrawPledge(actorOf(principal, request), params.eventId),
    );
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/fundraising/manage', version: '1' })
export class EventFundraisingManageController {
  constructor(private readonly campaigns: FundraisingCampaignService) {}

  @Get()
  @ApiOperation({
    summary: 'The campaign’s money, every donation and pledge, and the payout (organizers).',
    description:
      'The donations half of §28’s organizer Money page. Tickets, dues and settlements are each ' +
      'their owner’s.',
  })
  @ApiOkResponse({ type: FundraisingSummaryResponse })
  @ApiNotFoundResponse({ description: 'No such event or campaign, or you do not run it.' })
  async summary(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<FundraisingSummaryResponse> {
    return translateRsvpError(async () =>
      this.campaigns.summary(actorOf(principal, request), params.eventId),
    );
  }

  @Put('campaign')
  @Requires('event.create.fundraising')
  @ApiOperation({
    summary: 'Start the campaign, or change its goal, currency or deadline (organizers).',
    description:
      'Only on a fundraising event, and only while the campaign is active. The currency is fixed ' +
      'once anybody has given; moving the deadline moves every pledge reminder with it.',
  })
  @ApiOkResponse({ type: FundraisingCampaignResponse })
  @ApiConflictResponse({
    description: 'Not a fundraising event, closed, or the currency is fixed.',
  })
  async put(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: FundraisingCampaignDto,
  ): Promise<FundraisingCampaignResponse> {
    const input = parse(FundraisingCampaignInputSchema, body);
    return translateRsvpError(async () =>
      this.campaigns.put(actorOf(principal, request), params.eventId, input),
    );
  }

  @Post('campaign/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Close the campaign before its deadline (organizers).',
    description: 'Nothing new is taken, open pledges expire, and the payout is scheduled.',
  })
  @ApiOkResponse({ type: FundraisingCampaignResponse })
  @ApiConflictResponse({ description: 'The campaign has already closed.' })
  async close(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<FundraisingCampaignResponse> {
    return translateRsvpError(async () =>
      this.campaigns.closeEarly(actorOf(principal, request), params.eventId),
    );
  }

  @Post('donations/:donationId/refund')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Refund one donation (organizers).',
    description:
      'Until the campaign is paid out. The donation fee goes back with it while ' +
      '`fundraising.fee_refundable` says so, which it does by default.',
  })
  @ApiNoContentResponse()
  @ApiConflictResponse({ description: 'That donation cannot be refunded.' })
  async refund(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: DonationParamDto,
    @Body() body: DonationRefundDto,
  ): Promise<void> {
    const input = parse(DonationRefundInputSchema, body);
    await translateRsvpError(async () =>
      this.campaigns.refund(
        actorOf(principal, request),
        params.eventId,
        params.donationId,
        input.reason,
      ),
    );
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'me/donations', version: '1' })
export class MeDonationsController {
  constructor(private readonly donors: FundraisingDonorService) {}

  @Get()
  @ApiOperation({ summary: 'Everything you have given, newest first (RSVP-5).' })
  @ApiOkResponse({ type: [DonationResponse] })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
  ): Promise<DonationResponse[]> {
    return translateRsvpError(async () => this.donors.mine(actorOf(principal, request)));
  }
}
