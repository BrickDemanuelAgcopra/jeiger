/**
 * `/businesses/:businessId/plan-subscriptions` — the add-ons one listing holds
 * (TASK-324 · `PLAN-4`, PRD §12 q867, q1513).
 *
 * An add-on is bought **for a listing**, several may be held at once, and each
 * is its own subscription. Every route asks `permission.billing.manage` at the
 * listing: the same permission that opens its payout account and pays for its
 * advertising. The member who buys is the one whose saved card is charged;
 * any member with the permission may cancel, so an add-on does not outlive the
 * person who bought it leaving the business.
 *
 * **No `@Requires()`**: this is how a listing acquires a right, and gating it
 * on a right would be circular. The scoped permission is the gate, which is
 * also what the route sweep counts.
 * Which plans may be bought here is the plan builder's `addons` list, read by
 * the service; this controller states no plan.
 *
 * Its own wire shapes (`ListingSubscription`), because `BillingSubscription`
 * is parsed strictly by the phone app already on devices.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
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
import {
  CancelSubscriptionInputSchema,
  type ListingPlans,
  type ListingSubscription,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import { CancelSubscriptionDto, ListingSubscribeDto } from '../dto/commerce.dto.js';
import { mapSubscriptionError } from './me-subscriptions.controller.js';
import { SubscriptionService } from './subscription.service.js';
import { toListingSubscription } from './subscription.store.js';

const BILLING = 'permission.billing.manage';

@ApiTags('subscriptions')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/plan-subscriptions', version: '1' })
export class BusinessPlanSubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionService) {}

  @Get()
  @RequiresPermission(BILLING, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'The add-ons this listing holds, and the plans that may be added to it.',
    description:
      'Prices are the plan catalogue’s (`GET /plans?audience=business`); this names the plans by id.',
  })
  @ApiOkResponse({ description: 'The add-on plan ids and every add-on that has not ended.' })
  list(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ListingPlans> {
    return this.subscriptions.listingPlans(businessId, principal.id);
  }

  @Post()
  @RequiresPermission(BILLING, { scopeParam: 'businessId' })
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Add a plan to this listing, charged to the caller’s saved card.',
    description:
      'Refused for a plan that no active plan names as an add-on, and for one the listing already holds.',
  })
  @ApiCreatedResponse({ description: 'The add-on as this listing now holds it.' })
  @ApiConflictResponse({ description: 'That add-on is already active on this listing.' })
  @ApiBadRequestResponse({
    description:
      'No payment method, a coupon that cannot be used, or a plan that cannot be added to a listing.',
  })
  async add(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: ListingSubscribeDto,
  ): Promise<ListingSubscription> {
    const region = regionOf(request);
    const key = idempotencyKeyOf(request, 'listing-subscribe');
    try {
      const created = await this.subscriptions.subscribe({
        userId: principal.id,
        businessId,
        input: {
          planId: body.planId,
          ...(body.paymentMethodId == null ? {} : { paymentMethodId: body.paymentMethodId }),
          ...(body.couponCode == null ? {} : { couponCode: body.couponCode }),
          surface: 'checkout',
        },
        ...(region === undefined ? {} : { region }),
        ...(key === undefined ? {} : { idempotencyKey: key }),
      });
      const row = await this.subscriptions.listingRow(businessId, created.id);
      if (row === null) throw new BadRequestException('The add-on could not be read back.');
      return toListingSubscription(row, principal.id);
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  @Delete(':subscriptionId')
  @RequiresPermission(BILLING, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Cancel one add-on, with a reason. The listing’s others are untouched.',
    description:
      'Ends at the end of the period already paid for unless `immediate` is set. Any member who may manage the listing’s billing may cancel it, not only the one whose card pays.',
  })
  @ApiOkResponse({ description: 'The add-on, cancelled or set to end with its paid period.' })
  @ApiBadRequestResponse({ description: 'Reason `other` needs a comment.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('subscriptionId', ParseUUIDPipe) subscriptionId: string,
    @Body() body: CancelSubscriptionDto,
  ): Promise<ListingSubscription> {
    const parsed = CancelSubscriptionInputSchema.safeParse(asSubmitted(body));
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
      return await this.subscriptions.cancelForListing({
        businessId,
        subscriptionId,
        callerId: principal.id,
        input: parsed.data,
      });
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }
}
