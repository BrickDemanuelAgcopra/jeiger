/**
 * The settlement routes (P77 · `CS-8`, `PAY-3`; feature map §12 "Settlement:
 * Pay", §28 "Organizer Money page", "Receive payouts", "Super Admin finance";
 * ADR-085).
 *
 * | Route | Gate | Why |
 * |---|---|---|
 * | `GET /me/settlements`, `GET /me/settlements/charges/:id` | authenticated | your own shares and the events you organize |
 * | `POST /me/settlements/charges/:id/intent` | none — **self-service** + `Idempotency-Key` | paying what you already agreed to owe; a plan that could withhold it would strand the venue |
 * | `GET /events/:eventId/settlement` | the organizer, or a payer (own line) | the organizer's Money view |
 * | `GET /pay/:chargeId?t=`, `POST /pay/:chargeId/intent` | `@Public()` + the link token, `InvitationThrottle()`, `Idempotency-Key` on the intent | a payer invited by address has no account (the P53 link rule) |
 * | `GET /businesses/:businessId/settlements` | `permission.billing.manage` at that business | the venue's payouts, beside its payout account |
 * | `/admin/settlements…` | `@AdminOnly()` + `permission.finance.manage`; refund/cancel `permission.refund.issue` | Money ▸ Cost-Share Settlements |
 *
 * No route here carries `@Requires()`: the two payer writes are waived in
 * `test/requires-sweep.e2e.test.ts` (`self-service`, `signed-callback`), and the
 * admin routes are gated by internal RBAC.
 */

import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiGoneResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { StripeCallError, StripeNotConfiguredError } from '../stripe/stripe.gateway.js';
import { SettlementPayService } from './settlement-pay.service.js';
import { SettlementPayoutService } from './settlement-payout.service.js';
import { SettlementViewsService } from './settlement-views.service.js';
import {
  AdminSettlementDetailResponse,
  AdminSettlementListQueryDto,
  AdminSettlementListResponse,
  AdminSettlementResponse,
  BusinessSettlementListResponse,
  EventSettlementResponse,
  MySettlementChargeResponse,
  MySettlementsResponse,
  PayIntentDto,
  PayIntentResponse,
  PayLinkQueryDto,
  PayLinkViewResponse,
  SettlementListQueryDto,
} from './settlement.dto.js';
import { SettlementRejectedError, SettlementService } from './settlement.service.js';

/** Every settlement refusal as the status a client acts on, with its `reason`. */
export function mapSettlementError(error: unknown): unknown {
  if (error instanceof StripeNotConfiguredError) {
    return new ServiceUnavailableException({ message: error.message, reason: 'not_configured' });
  }
  if (error instanceof StripeCallError) {
    return new ServiceUnavailableException({
      message: 'The payment provider could not be reached. Try again shortly.',
      reason: 'provider',
    });
  }
  if (!(error instanceof SettlementRejectedError)) return error;
  const body = { message: error.message, reason: error.reason };
  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(body);
    case 'closed':
      return new GoneException(body);
    case 'not_configured':
      return new ServiceUnavailableException(body);
    case 'payments_frozen':
      return new ForbiddenException(body);
    default:
      return new ConflictException(body);
  }
}

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapSettlementError(error);
  }
}

@ApiTags('settlements')
@ApiBearerAuth()
@Controller({ path: 'me/settlements', version: '1' })
export class MeSettlementsController {
  constructor(
    private readonly views: SettlementViewsService,
    private readonly pay: SettlementPayService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Shares you owe or paid, and the settlements of events you organize (CS-8).',
  })
  @ApiOkResponse({ type: MySettlementsResponse })
  async mine(@CurrentUser() principal: Principal): Promise<MySettlementsResponse> {
    return this.views.mine(principal.id);
  }

  @Get('charges/:chargeId')
  @ApiOperation({ summary: 'One share you owe or paid.' })
  @ApiOkResponse({ type: MySettlementChargeResponse })
  @ApiNotFoundResponse({ description: 'Not a share of yours.' })
  async charge(
    @CurrentUser() principal: Principal,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ): Promise<MySettlementChargeResponse> {
    const charge = await this.views.myCharge(principal.id, chargeId);
    if (charge === null)
      throw new NotFoundException({ message: 'No such payment.', reason: 'not_found' });
    return charge;
  }

  @Post('charges/:chargeId/intent')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Pay your share in the app: a PaymentIntent for Stripe Elements.',
    description: 'Reuses the intent you already opened for this share, if any.',
  })
  @ApiOkResponse({ type: PayIntentResponse })
  @ApiNotFoundResponse({ description: 'Not a share of yours.' })
  @ApiConflictResponse({ description: '`already_paid` or `not_payable_yet`.' })
  @ApiGoneResponse({ description: '`closed`: recorded unpaid, or the event was cancelled.' })
  async intent(
    @CurrentUser() principal: Principal,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ): Promise<PayIntentResponse> {
    return answer(() => this.pay.intent(chargeId, { userId: principal.id }));
  }
}

@ApiTags('settlements')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/settlement', version: '1' })
export class EventSettlementController {
  constructor(private readonly views: SettlementViewsService) {}

  @Get()
  @ApiOperation({
    summary: 'The organizer’s Money view of an event’s cost share (CS-8).',
    description:
      'Every party’s line for the organizer — a name from the apportionment table, never a contact; a payer sees their own line only.',
  })
  @ApiOkResponse({ type: EventSettlementResponse })
  @ApiNotFoundResponse({ description: 'No settlement, or not yours to see.' })
  async read(
    @CurrentUser() principal: Principal,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ): Promise<EventSettlementResponse> {
    const view = await this.views.forEvent(eventId, principal.id);
    if (view === null)
      throw new NotFoundException({ message: 'No such settlement.', reason: 'not_found' });
    return view;
  }
}

@ApiTags('settlements')
@Public()
@InvitationThrottle()
@Controller({ path: 'pay/:chargeId', version: '1' })
export class PayLinkController {
  constructor(private readonly pay: SettlementPayService) {}

  @Get()
  @ApiOperation({
    summary: 'What a pay link asks for (CS-8). Reading never pays anything.',
    description: 'The link is the identity: no session is read.',
  })
  @ApiOkResponse({ type: PayLinkViewResponse })
  @ApiNotFoundResponse({ description: 'No such payment, or a token not issued for it.' })
  async view(
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
    @Query() query: PayLinkQueryDto,
  ): Promise<PayLinkViewResponse> {
    return answer(() => this.pay.linkView(chargeId, query.t));
  }

  @Post('intent')
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Open the PaymentIntent a pay link confirms with Stripe Elements.' })
  @ApiOkResponse({ type: PayIntentResponse })
  @ApiNotFoundResponse({ description: 'No such payment, or a token not issued for it.' })
  @ApiConflictResponse({ description: '`already_paid` or `not_payable_yet`.' })
  @ApiGoneResponse({ description: '`closed`.' })
  async intent(
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
    @Body() body: PayIntentDto,
  ): Promise<PayIntentResponse> {
    return answer(() => this.pay.intent(chargeId, { token: body.token }));
  }
}

@ApiTags('business-settlements')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/settlements', version: '1' })
export class BusinessSettlementsController {
  constructor(private readonly views: SettlementViewsService) {}

  @Get()
  @RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'This venue’s cost-share payouts (CS-8, PAY-3).',
    description:
      'Collected, the settlement and venue-booking commissions, what was transferred and any deposit kept from a cancellation. No payer is named.',
  })
  @ApiOkResponse({ type: BusinessSettlementListResponse })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: SettlementListQueryDto,
  ): Promise<BusinessSettlementListResponse> {
    return this.views.forBusiness(businessId, {
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }
}

@ApiTags('admin-settlements')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/settlements', version: '1' })
export class AdminSettlementsController {
  constructor(
    private readonly views: SettlementViewsService,
    private readonly settlements: SettlementService,
    private readonly payouts: SettlementPayoutService,
  ) {}

  @Get()
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Money ▸ Cost-Share Settlements: every settlement, with per-currency totals.',
  })
  @ApiOkResponse({ type: AdminSettlementListResponse })
  async list(@Query() query: AdminSettlementListQueryDto): Promise<AdminSettlementListResponse> {
    return this.views.forAdmin({
      status: query.status,
      eventId: query.eventId,
      businessId: query.businessId,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Get(':settlementId')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'One settlement: its charges, the transition log and the actions it admits.',
  })
  @ApiOkResponse({ type: AdminSettlementDetailResponse })
  @ApiNotFoundResponse({ description: 'No such settlement.' })
  async detail(
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<AdminSettlementDetailResponse> {
    const detail = await this.views.adminDetail(settlementId);
    if (detail === null)
      throw new NotFoundException({ message: 'No such settlement.', reason: 'not_found' });
    return detail;
  }

  @Post(':settlementId/release')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Release a hold (audited). Refused while a card dispute is open (ADR-009 q2).',
  })
  @ApiOkResponse({ type: AdminSettlementResponse })
  @ApiConflictResponse({ description: '`not_allowed` or `disputed`.' })
  async release(
    @CurrentUser() principal: Principal,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<AdminSettlementResponse> {
    return answer(async () => {
      await this.settlements.releaseHold(settlementId, { type: 'admin', id: principal.id });
      return this.one(settlementId);
    });
  }

  @Post(':settlementId/payout')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Retry a failed payout, or pay a venue whose booking was never accepted (audited).',
  })
  @ApiOkResponse({ type: AdminSettlementResponse })
  @ApiConflictResponse({ description: '`not_allowed` — no payout to retry.' })
  async payout(
    @CurrentUser() principal: Principal,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<AdminSettlementResponse> {
    return answer(async () => {
      await this.payouts.retryPayout(settlementId, principal.id);
      return this.one(settlementId);
    });
  }

  @Post(':settlementId/refund')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({
    summary: 'Refund every paid share in full and close the settlement (audited).',
    description: 'Unpaid shares are cancelled. Refused while a card dispute is open.',
  })
  @ApiOkResponse({ type: AdminSettlementResponse })
  @ApiConflictResponse({ description: '`not_allowed`.' })
  async refund(
    @CurrentUser() principal: Principal,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<AdminSettlementResponse> {
    return answer(async () => {
      await this.payouts.refundByAdmin(settlementId, principal.id);
      return this.one(settlementId);
    });
  }

  @Post(':settlementId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({ summary: 'Close a settlement nobody has paid into (audited).' })
  @ApiOkResponse({ type: AdminSettlementResponse })
  @ApiConflictResponse({ description: '`not_allowed` — somebody has paid; refund instead.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ): Promise<AdminSettlementResponse> {
    return answer(async () => {
      await this.payouts.cancelByAdmin(settlementId, principal.id);
      return this.one(settlementId);
    });
  }

  private async one(settlementId: string): Promise<AdminSettlementResponse> {
    const view = await this.views.adminOne(settlementId);
    if (view === null) throw new SettlementRejectedError('not_found', 'No such settlement.');
    return view;
  }
}
