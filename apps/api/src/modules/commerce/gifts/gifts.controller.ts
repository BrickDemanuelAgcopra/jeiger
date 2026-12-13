/**
 * The gift routes (P76 · `HOME-5`, `COL-2`, `PAY-3`; ADR-084).
 *
 * | Route | Gate | Why |
 * |---|---|---|
 * | `GET /gifts/quote` | authenticated | a read; the sheet's "see fee" |
 * | `GET /gifts/payable-businesses` | authenticated | TASK-193 (q1302): whether a shop can be paid for a gift, before one is tried; `null` while `gift_payable_shops` is off |
 * | `POST /gifts` | `@Requires('gift.send')` + `Idempotency-Key` | the capability: `gift_this` flag → geo → mode → plan → role → quota |
 * | `GET /me/gifts/sent`, `/received`, `/received/:id` | authenticated | your own gifts |
 * | `POST /me/gifts/:id/code` | none — **self-service** | the recipient's own gift; a plan that could withhold it would be selling the thing somebody else paid for |
 * | `POST /me/gifts/:id/cancel` | none — **self-service** | the sender's own refund under `gift.refund_rules`; turning `gift_this` off must not trap money |
 * | `GET /businesses/:id/gifts`, `POST …/redeem` | `permission.gift.redeem` at that business | the counter |
 * | `/admin/gifts…` | `@AdminOnly()` + finance / refund permissions | Money ▸ Gifts |
 *
 * The two `/me/gifts` writes carry no `@Requires()` on purpose — both are
 * waived `self-service` in `test/requires-sweep.e2e.test.ts`.
 *
 * `POST …/redeem` carries `InvitationThrottle()`: a redeem code is a bearer
 * credential, and that bucket is the one sized for token guessing.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiGoneResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { GiftCreateRequestSchema } from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BillingRejectedError } from '../billing/billing.service.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import { StripeCallError, StripeNotConfiguredError } from '../stripe/stripe.gateway.js';
import { mapPurchaseError } from '../wallet/me-wallet.controller.js';
import { AiThrottle } from '../../../security/throttle-buckets.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { GiftCheckoutService } from './gift-checkout.service.js';
import { GiftPayabilityService } from './gift-payability.service.js';
import { GiftSuggestionsService } from './gift-suggestions.service.js';
import {
  AdminGiftListQueryDto,
  AdminGiftListResponse,
  AdminGiftResponse,
  BusinessGiftListResponse,
  BusinessGiftResponse,
  GiftCodeRevealResponse,
  GiftCreateDto,
  GiftListQueryDto,
  GiftPurchaseResponse,
  GiftPayableBusinessesResponse,
  GiftPayableQueryDto,
  GiftQuoteQueryDto,
  GiftQuoteResponse,
  GiftRedeemDto,
  GiftSuggestionsQueryDto,
  GiftSuggestionsResponse,
  ReceivedGiftListResponse,
  ReceivedGiftResponse,
  SentGiftListResponse,
} from './gift.dto.js';
import { GiftRejectedError, GiftService } from './gift.service.js';
import { GiftViewsService, toAdminGift } from './gift-views.service.js';

type GiftRequest = CommerceRequestContext & RequestWithPrincipal;

/** Every gift refusal as the status a client can act on, with its `reason`. */
export function mapGiftError(error: unknown): unknown {
  if (!(error instanceof GiftRejectedError)) return mapPurchaseError(error);
  const body = { message: error.message, reason: error.reason };
  switch (error.reason) {
    case 'not_found':
    case 'recipient_not_found':
    case 'unknown_method':
      return new NotFoundException(body);
    case 'self_gift':
      return new BadRequestException(body);
    case 'cancel_not_allowed':
      return new ForbiddenException(body);
    case 'expired':
      return new GoneException(body);
    case 'limit_reached':
      return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
    case 'variant_required':
    case 'variant_unavailable':
      return new UnprocessableEntityException(body);
    default:
      return new ConflictException(body);
  }
}

/**
 * Whether sending a gift failed because this deployment cannot take payments
 * (TASK-146, PRD §12 q1238): no Stripe key, one not shaped like a key, one
 * Stripe refuses (`StripeNotConfiguredError`), or Stripe unreachable or
 * throttling us. Each is raised before anything is charged — the first Stripe
 * call is the customer lookup, ahead of any gift or ledger row — or, at the
 * payment intent, leaves the rows `failed`, never paid.
 */
export function paymentsUnavailable(error: unknown): boolean {
  if (error instanceof StripeNotConfiguredError) return true;
  if (error instanceof BillingRejectedError) return error.reason === 'not_configured';
  return (
    error instanceof StripeCallError && (error.kind === 'provider' || error.kind === 'rate_limited')
  );
}

/**
 * `POST /gifts`' refusals: {@link mapGiftError}, except that a deployment that
 * cannot take payments answers one typed 503, `payments_unavailable`, the code
 * dues, tickets and giving already use — never a 500 (TASK-146).
 */
export function mapGiftSendError(error: unknown): unknown {
  if (paymentsUnavailable(error)) {
    return new ServiceUnavailableException({
      message: 'Gifting isn’t available yet. Nothing was charged.',
      reason: 'payments_unavailable',
    });
  }
  return mapGiftError(error);
}

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapGiftError(error);
  }
}

@ApiTags('gifts')
@ApiBearerAuth()
@Controller({ path: 'gifts', version: '1' })
export class GiftsController {
  constructor(
    private readonly checkout: GiftCheckoutService,
    private readonly suggestions: GiftSuggestionsService,
    private readonly payability: GiftPayabilityService,
  ) {}

  /**
   * Feature map §33's AI gift suggestions.
   *
   * Declared **before** anything parameterised on this controller, the P54
   * rule. `@Requires('gift.send')` because §29 sells "gifts" and nothing
   * narrower: you may only be suggested a gift you could send, and inventing a
   * key the matrix does not sell would refuse every account at `can()`'s
   * `plan` step (q543). It is a boolean, so nothing is consumed and every
   * refusal is an ordinary `available: false`.
   */
  @Get('suggestions')
  @AiThrottle()
  @Requires('gift.send')
  @ApiOperation({
    summary: 'What to give somebody (AI-1, HOME-5).',
    description:
      'Grounded only in what is publicly readable about the recipient — their shareable ' +
      'Wishlists and their public interests — and drawn only from products the platform ' +
      'already offers. Behind the `ai_gift_suggestions` flag, which ships off.',
  })
  @ApiOkResponse({ type: GiftSuggestionsResponse })
  async suggest(
    @CurrentUser() principal: Principal,
    @Req() request: GiftRequest,
    @Query() query: GiftSuggestionsQueryDto,
  ): Promise<GiftSuggestionsResponse> {
    return this.suggestions.suggest({
      principal,
      recipientUserId: query.recipientUserId,
      region: regionOf(request) ?? null,
    });
  }

  @Get('quote')
  @ApiOperation({
    summary: 'What gifting a product costs where you are (HOME-5).',
    description:
      'The price, the gift fee from `fee_schedule` (stream `gift_fee`, resolved for your region) and the total the card is charged.',
  })
  @ApiOkResponse({ type: GiftQuoteResponse })
  @ApiNotFoundResponse({ description: 'No such live product.' })
  @ApiConflictResponse({ description: '`not_priced`, `out_of_stock` or `fee_currency_mismatch`.' })
  @ApiUnprocessableEntityResponse({
    description: 'TASK-294: `variant_required` or `variant_unavailable`.',
  })
  async quote(
    @Query() query: GiftQuoteQueryDto,
    @Req() request: GiftRequest,
  ): Promise<GiftQuoteResponse> {
    return answer(() =>
      this.checkout.quote(query.productId, regionOf(request), query.variantId ?? null),
    );
  }

  /**
   * TASK-193 (PRD §12 q1302, q1304): the product page's and the phone's
   * question, "can this shop be paid for a gift?", before Gift this is drawn.
   * A read, so no `@Requires()`: refusing it would hide the answer, not the
   * capability, and `POST /gifts` still refuses an unpayable shop with 409.
   */
  @Get('payable-businesses')
  @ApiOperation({
    summary: 'Which of these businesses can be paid for a gift (HOME-5, q1302).',
    description:
      '`payableBusinessIds` is `null` while `gift_payable_shops` is off: unknown, so draw Gift ' +
      'this as before. A list that leaves a business out means its Gift this is drawn disabled.',
  })
  @ApiOkResponse({ type: GiftPayableBusinessesResponse })
  async payableBusinesses(
    @Query() query: GiftPayableQueryDto,
    @Req() request: GiftRequest,
  ): Promise<GiftPayableBusinessesResponse> {
    return {
      payableBusinessIds: await this.payability.payableBusinesses(
        query.businessId,
        buildFlagContext(request),
      ),
    };
  }

  @Post()
  @Requires('gift.send')
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Send a product as a gift (HOME-5, COL-2).',
    description:
      'To an account, an email address, a phone number, or the owner of a shared Wishlist. Records the charge (price + gift fee), then creates a Stripe PaymentIntent; the recipient is sent a redeem code when the payment succeeds.',
  })
  @ApiCreatedResponse({ type: GiftPurchaseResponse })
  @ApiNotFoundResponse({ description: 'No such product, recipient or wishlist item.' })
  @ApiConflictResponse({
    description: '`not_priced`, `out_of_stock`, `business_not_payable` or `fee_currency_mismatch`.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'TASK-294: `variant_required` (the product is sold in variants) or `variant_unavailable`.',
  })
  @ApiServiceUnavailableResponse({
    description:
      '`payments_unavailable`: this deployment cannot take payments; nothing was charged.',
  })
  async send(
    @CurrentUser() principal: Principal,
    @Req() request: GiftRequest,
    @Body() body: GiftCreateDto,
  ): Promise<GiftPurchaseResponse> {
    // `asSubmitted`, at both levels, not `body`: the pipe's GiftCreateDto and its
    // GiftRecipientDto carry every declared optional field as an own `undefined`
    // key, and each recipient branch is `.strict()`, so every send was a 400 until
    // TASK-196. See `as-submitted.ts`.
    const parsed = GiftCreateRequestSchema.safeParse({
      ...asSubmitted(body),
      recipient: asSubmitted(body.recipient),
    });
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'The recipient does not match its kind.',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    try {
      return await this.checkout.purchase({
        principal,
        request: parsed.data,
        region: regionOf(request),
        idempotencyKey: idempotencyKeyOf(request, 'gift'),
      });
    } catch (error) {
      throw mapGiftSendError(error);
    }
  }
}

@ApiTags('gifts')
@ApiBearerAuth()
@Controller({ path: 'me/gifts', version: '1' })
export class MeGiftsController {
  constructor(
    private readonly gifts: GiftService,
    private readonly views: GiftViewsService,
  ) {}

  @Get('sent')
  @ApiOperation({ summary: 'Gifts you sent, newest first.' })
  @ApiOkResponse({ type: SentGiftListResponse })
  async sent(@CurrentUser() principal: Principal): Promise<SentGiftListResponse> {
    return { items: await this.views.sent(principal.id) };
  }

  @Get('received')
  @ApiOperation({ summary: 'Gifts sent to you. Never carries a code.' })
  @ApiOkResponse({ type: ReceivedGiftListResponse })
  async received(@CurrentUser() principal: Principal): Promise<ReceivedGiftListResponse> {
    return { items: await this.views.received(principal.id) };
  }

  @Get('received/:giftId')
  @ApiOperation({ summary: 'One gift sent to you.' })
  @ApiOkResponse({ type: ReceivedGiftResponse })
  @ApiNotFoundResponse({ description: 'Not a gift sent to you.' })
  async receivedOne(
    @CurrentUser() principal: Principal,
    @Param('giftId', ParseUUIDPipe) giftId: string,
  ): Promise<ReceivedGiftResponse> {
    const gift = await this.views.receivedOne(giftId, principal.id);
    if (gift === null)
      throw new NotFoundException({ message: 'No such gift.', reason: 'not_found' });
    return gift;
  }

  @Post(':giftId/code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Show your redeem code (a fresh one).',
    description:
      'Issues a new code and returns it once. The previous code — the one in your email or text — stops working.',
  })
  @ApiOkResponse({ type: GiftCodeRevealResponse })
  @ApiNotFoundResponse({ description: 'Not a gift sent to you.' })
  @ApiConflictResponse({ description: '`already_redeemed`, `on_hold` or `not_redeemable`.' })
  @ApiGoneResponse({ description: 'The gift has expired.' })
  async code(
    @CurrentUser() principal: Principal,
    @Param('giftId', ParseUUIDPipe) giftId: string,
  ): Promise<GiftCodeRevealResponse> {
    return answer(async () => {
      const revealed = await this.gifts.revealCode(giftId, principal.id);
      return { giftId, code: revealed.code, expiresAt: revealed.expiresAt.toISOString() };
    });
  }

  @Post(':giftId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a gift you sent that has not been redeemed, for a refund.',
    description: 'Under `gift.refund_rules`: the price, and the gift fee where the rules say so.',
  })
  @ApiOkResponse({ description: 'The gift, now refunded.' })
  @ApiNotFoundResponse({ description: 'Not a gift you sent.' })
  @ApiConflictResponse({ description: '`not_cancellable` — redeemed, expired or already closed.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('giftId', ParseUUIDPipe) giftId: string,
  ): Promise<{ readonly id: string; readonly status: string }> {
    return answer(async () => {
      const gift = await this.gifts.cancelBySender(giftId, principal.id);
      return { id: gift.id, status: gift.status };
    });
  }
}

@ApiTags('business-gifts')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/gifts', version: '1' })
export class BusinessGiftsController {
  constructor(
    private readonly gifts: GiftService,
    private readonly views: GiftViewsService,
  ) {}

  @Get()
  @RequiresPermission('permission.gift.redeem', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Gifts bought for this business’s products (HOME-5, HOME-6).' })
  @ApiOkResponse({ type: BusinessGiftListResponse })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: GiftListQueryDto,
  ): Promise<BusinessGiftListResponse> {
    return this.views.forBusiness({
      businessId,
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Post('redeem')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.gift.redeem', { scopeParam: 'businessId' })
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Redeem a gift’s code at the counter (HOME-5 "business fulfils/redeems").',
    description:
      'Marks the gift redeemed and pays this business through Stripe Connect: the price less the commission.',
  })
  @ApiOkResponse({ type: BusinessGiftResponse })
  @ApiNotFoundResponse({ description: 'No gift for this business has that code.' })
  @ApiConflictResponse({ description: '`already_redeemed`, `on_hold` or `not_redeemable`.' })
  @ApiGoneResponse({ description: 'The gift has expired.' })
  async redeem(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: GiftRedeemDto,
  ): Promise<BusinessGiftResponse> {
    // TASK-294: the business reads which combination to hand over ("Navy / M").
    return answer(async () =>
      this.views.businessView(
        await this.gifts.redeem({ businessId, code: body.code, actorId: principal.id }),
      ),
    );
  }
}

@ApiTags('admin-gifts')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/gifts', version: '1' })
export class AdminGiftsController {
  constructor(
    private readonly gifts: GiftService,
    private readonly views: GiftViewsService,
  ) {}

  @Get()
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({ summary: 'Money ▸ Gifts: every gift, with GMV and breakage per currency.' })
  @ApiOkResponse({ type: AdminGiftListResponse })
  async list(@Query() query: AdminGiftListQueryDto): Promise<AdminGiftListResponse> {
    return this.views.forAdmin({
      businessId: query.businessId,
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  @Post(':giftId/refund')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({
    summary: 'Refund a gift in full, or retry a refund that did not go through.',
    description: 'Audited as a transaction refund. A redeemed gift cannot be refunded here.',
  })
  @ApiOkResponse({ type: AdminGiftResponse })
  @ApiConflictResponse({ description: '`not_refundable`.' })
  async refund(
    @CurrentUser() principal: Principal,
    @Param('giftId', ParseUUIDPipe) giftId: string,
  ): Promise<AdminGiftResponse> {
    return answer(async () => toAdminGift(await this.gifts.refundByAdmin(giftId, principal.id)));
  }

  @Post(':giftId/payout')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({ summary: 'Retry the payout of a redeemed gift whose transfer failed.' })
  @ApiOkResponse({ type: AdminGiftResponse })
  @ApiConflictResponse({ description: 'The gift has no payout to retry.' })
  async payout(
    @CurrentUser() principal: Principal,
    @Param('giftId', ParseUUIDPipe) giftId: string,
  ): Promise<AdminGiftResponse> {
    return answer(async () => toAdminGift(await this.gifts.retryPayout(giftId, principal.id)));
  }
}
