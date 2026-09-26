/**
 * `/api/v1/me/subscriptions` and `/api/v1/me/purchases` — the subscriber's own
 * lifecycle (`PLAN-3`; feature map §29's lifecycle row).
 *
 * **`@RequiresIdempotencyKey()` on the two routes that move money.** CLAUDE.md:
 * "Idempotency keys required on payment/invitation endpoints." Creating a
 * subscription and changing a plan both charge a card; a double-submitted
 * checkout without the header is refused with a 400 that says so, rather than
 * being taken twice.
 *
 * The key is used **twice**, and the two uses are different guarantees.
 * `IdempotencyInterceptor` replays JEIGER's own recorded response without
 * re-running the handler; the key is *also* passed through to Stripe, which
 * protects the case the interceptor cannot see — a retry that reaches Stripe
 * after JEIGER's own attempt has already created the subscription but timed out
 * upstream. Both are needed and neither subsumes the other.
 *
 * **No `@Requires()` on any route.** Subscribing is how an account *acquires*
 * capabilities; gating it on one would be a loop with no entrance. The only
 * gate is `payments_frozen` (`TS-2`), which fails closed.
 *
 * **A subscription that is not the caller's is a 404, not a 403.** Telling a
 * caller that an id exists but belongs to somebody else is an enumeration
 * oracle — the same rule `CaseService` applies to a case on another desk.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CancelSubscriptionInputSchema } from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { mapBillingError } from '../billing/me-billing.controller.js';
import { BillingRejectedError } from '../billing/billing.service.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import {
  CancelSubscriptionDto,
  ChangeSubscriptionDto,
  CreateSubscriptionDto,
  LifetimePurchaseDto,
  LifetimePurchaseResponse,
  SnoozeSubscriptionDto,
  SubscriptionIdParamDto,
  SubscriptionListResponse,
  SubscriptionResponse,
} from '../dto/commerce.dto.js';
import { LifetimePurchaseService } from './lifetime-purchase.service.js';
import { SubscriptionRejectedError, SubscriptionService } from './subscription.service.js';

@ApiTags('subscriptions')
@ApiBearerAuth()
@Controller({ path: 'me', version: '1' })
export class MeSubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionService,
    private readonly lifetime: LifetimePurchaseService,
  ) {}

  @Get('subscriptions')
  @ApiOperation({
    summary: 'Every subscription this account has ever held.',
    description:
      'Feature map §29’s "purchase history". Cancelled and expired rows are included: what somebody used to pay for is part of their history.',
  })
  @ApiOkResponse({ type: SubscriptionListResponse })
  async list(@CurrentUser() principal: Principal): Promise<SubscriptionListResponse> {
    const items = await this.subscriptions.historyFor(principal.id);
    return { items: items as unknown as SubscriptionResponse[] };
  }

  @Post('subscriptions')
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({ summary: 'Subscribe to a plan.' })
  @ApiCreatedResponse({ type: SubscriptionResponse })
  @ApiConflictResponse({ description: 'That plan is already active on this account.' })
  @ApiBadRequestResponse({
    description:
      'No payment method, a coupon that cannot be used, or a plan that is not sellable here. `reason` is machine-readable.',
  })
  async subscribe(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: CreateSubscriptionDto,
  ): Promise<SubscriptionResponse> {
    try {
      const created = await this.subscriptions.subscribe({
        userId: principal.id,
        input: {
          planId: body.planId,
          ...(body.paymentMethodId == null ? {} : { paymentMethodId: body.paymentMethodId }),
          ...(body.couponCode == null ? {} : { couponCode: body.couponCode }),
          surface: body.surface ?? 'checkout',
          ...(body.adPromptId == null ? {} : { adPromptId: body.adPromptId }),
        },
        ...(regionOf(request) === undefined ? {} : { region: regionOf(request) }),
        ...(idempotencyKeyOf(request, 'subscribe') === undefined
          ? {}
          : { idempotencyKey: idempotencyKeyOf(request, 'subscribe') }),
      });
      return created as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  /**
   * TASK-092b · a lifetime plan, bought once. Its own route rather than a branch
   * of `POST /me/subscriptions`, because it answers a payment (a client secret,
   * a status) rather than a subscription, and Stripe refuses a subscription on a
   * one-off price.
   */
  @Post('lifetime-purchases')
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Buy a lifetime plan.',
    description:
      'One payment, never renewed (feature map §39). The plan is granted when the charge succeeds — at once for a saved card, otherwise when Stripe confirms. A plan that renews answers 400 `recurring_plan`; one already held, 409 `already_subscribed`.',
  })
  @ApiCreatedResponse({ type: LifetimePurchaseResponse })
  @ApiConflictResponse({ description: 'That plan is already active on this account.' })
  async buyLifetime(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: LifetimePurchaseDto,
  ): Promise<LifetimePurchaseResponse> {
    try {
      const result = await this.lifetime.purchase({
        userId: principal.id,
        request: {
          planId: body.planId,
          ...(body.paymentMethodId == null ? {} : { paymentMethodId: body.paymentMethodId }),
          surface: body.surface ?? 'checkout',
          ...(body.adPromptId == null ? {} : { adPromptId: body.adPromptId }),
        },
        ...(regionOf(request) === undefined ? {} : { region: regionOf(request) }),
        ...(idempotencyKeyOf(request, 'lifetime') === undefined
          ? {}
          : { idempotencyKey: idempotencyKeyOf(request, 'lifetime') }),
      });
      return result as unknown as LifetimePurchaseResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  /** TASK-092b · the self-service refund of a lifetime purchase, which ends it. */
  @Post('subscriptions/:id/refund')
  // A transition of an existing row, not a creation: 200, not Nest's 201 (P88c).
  @HttpCode(HttpStatus.OK)
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Refund a lifetime purchase and give the plan back.',
    description:
      'Within `billing.lifetime_refund_policy.windowDays` of the purchase (region-scoped). A recurring subscription is cancelled instead (409 `not_refundable`); a store purchase is refunded by the store (409 `managed_by_store`); after the window, 409 `window_closed`.',
  })
  @ApiOkResponse({ type: SubscriptionResponse })
  @ApiConflictResponse({
    description: '`not_refundable`, `managed_by_store` or `window_closed`; `reason` says which.',
  })
  async refundLifetime(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Param() params: SubscriptionIdParamDto,
  ): Promise<SubscriptionResponse> {
    try {
      const refunded = await this.lifetime.refund({
        userId: principal.id,
        subscriptionId: params.id,
        ...(idempotencyKeyOf(request, 'lifetime-refund') === undefined
          ? {}
          : { idempotencyKey: idempotencyKeyOf(request, 'lifetime-refund') }),
      });
      return refunded as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  @Patch('subscriptions/:id')
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Move a subscription to another plan.',
    description:
      'One verb for upgrade and downgrade: the direction follows from the two prices, and how the change is billed is `billing.proration_behavior` — a policy, not a choice the request makes.',
  })
  @ApiOkResponse({ type: SubscriptionResponse })
  async change(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Param() params: SubscriptionIdParamDto,
    @Body() body: ChangeSubscriptionDto,
  ): Promise<SubscriptionResponse> {
    try {
      const changed = await this.subscriptions.changePlan({
        userId: principal.id,
        subscriptionId: params.id,
        planId: body.planId,
        ...(regionOf(request) === undefined ? {} : { region: regionOf(request) }),
      });
      return changed as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  @Delete('subscriptions/:id')
  @ApiOperation({
    summary: 'Cancel, with a reason.',
    description:
      '`PLAN-3`’s "cancellation reasons". Ends at the end of the period already paid for unless `immediate` is set.',
  })
  @ApiOkResponse({ type: SubscriptionResponse })
  @ApiBadRequestResponse({ description: 'Reason `other` needs a comment.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: SubscriptionIdParamDto,
    @Body() body: CancelSubscriptionDto,
  ): Promise<SubscriptionResponse> {
    // The cross-field rule — `other` needs a comment — lives in the contract,
    // so the web client and the API cannot disagree about it.
    const parsed = CancelSubscriptionInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That is not a cancellation this platform records.',
        fieldErrors: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    try {
      const cancelled = await this.subscriptions.cancel({
        userId: principal.id,
        subscriptionId: params.id,
        input: parsed.data,
      });
      return cancelled as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  @Post('subscriptions/:id/snooze')
  @ApiOperation({
    summary: 'Pause billing and keep the plan.',
    description:
      'Feature map §29’s "snooze keeps subscription". The entitlement survives — the status becomes `grace` — and the window is bounded by `billing.snooze_max_days`.',
  })
  @ApiOkResponse({ type: SubscriptionResponse })
  async snooze(
    @CurrentUser() principal: Principal,
    @Param() params: SubscriptionIdParamDto,
    @Body() body: SnoozeSubscriptionDto,
  ): Promise<SubscriptionResponse> {
    try {
      const snoozed = await this.subscriptions.snooze({
        userId: principal.id,
        subscriptionId: params.id,
        days: body.days,
      });
      return snoozed as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  @Post('subscriptions/:id/resume')
  @ApiOperation({ summary: 'End a snooze early.' })
  @ApiOkResponse({ type: SubscriptionResponse })
  async resume(
    @CurrentUser() principal: Principal,
    @Param() params: SubscriptionIdParamDto,
  ): Promise<SubscriptionResponse> {
    try {
      const resumed = await this.subscriptions.resume({
        userId: principal.id,
        subscriptionId: params.id,
      });
      return resumed as unknown as SubscriptionResponse;
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }
}

/** Each refusal reason maps to the status a client can act on. */
export function mapSubscriptionError(error: unknown): unknown {
  // TASK-092i · `subscribe` and `purchase` open with `BillingService`'s own
  // checks (`assertNotFrozen`, `assertConfigured`), whose refusal is a
  // `BillingRejectedError` — left unmapped it reached the client as a 500, so a
  // deployment without Stripe and a frozen account both read as a crash.
  if (error instanceof BillingRejectedError) return mapBillingError(error);
  if (!(error instanceof SubscriptionRejectedError)) return error;
  switch (error.reason) {
    case 'payments_frozen':
      return new ForbiddenException({ message: error.message, reason: 'payments_frozen' });
    case 'not_configured':
      return new ServiceUnavailableException(error.message);
    case 'not_found':
      return new NotFoundException(error.message);
    case 'already_subscribed':
    // TASK-092b · the plan is bought once (`POST /me/lifetime-purchases`); the
    // row does not renew; it is not a lifetime purchase, or already ended; the
    // self-service window has closed. Each is a state of the thing, not a bad request.
    case 'one_off_plan':
    case 'not_renewing':
    case 'not_refundable':
    case 'window_closed':
      return new ConflictException({
        message: error.message,
        reason: error.reason,
        ...(error.detail === null ? {} : { detail: error.detail }),
      });
    case 'managed_by_store':
      // P78: `store` names where the subscriber manages it (`storeManageUrl`).
      return new ConflictException({
        message: error.message,
        reason: error.reason,
        store: error.detail,
      });
    default:
      return new BadRequestException({
        message: error.message,
        reason: error.reason,
        ...(error.detail === null ? {} : { detail: error.detail }),
      });
  }
}
