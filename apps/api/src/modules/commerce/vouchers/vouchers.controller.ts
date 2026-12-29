/**
 * Buying, holding, redeeming and refunding a merchant voucher (TASK-338 ·
 * `PAY-4`, PRD §12 q1517).
 *
 * | Route | Gate |
 * | --- | --- |
 * | `GET /businesses/:id/vouchers-on-sale` | `@Public()` |
 * | `POST /voucher-offers/:offerId/purchase` | signed in + `Idempotency-Key` |
 * | `GET /me/vouchers`, `POST /me/vouchers/:id/confirm`, `…/code` | the buyer |
 * | `GET /me/vouchers/standing`, `POST /me/vouchers/:id/refund-request` | the buyer |
 * | `POST /businesses/:id/vouchers/check`, `…/redeem` | `permission.gift.redeem` at the listing, token-guessing throttle |
 * | `POST /admin/vouchers/:id/refund` | `@AdminOnly()` + `permission.refund.issue` |
 * | `POST /admin/vouchers/:id/payouts` | `@AdminOnly()` + `permission.finance.manage` |
 * | `GET /admin/vouchers` | `@AdminOnly()` + `permission.finance.manage` |
 * | `POST /admin/vouchers/refund-requests/:requestId/decision` | `@AdminOnly()` + `permission.refund.issue` |
 *
 * **No `@Requires()`**: feature map §29 sells no tier of buying a voucher. The
 * switch is `voucher.rules` plus a `voucher_fee` fee row, asked in the service
 * at the act that begins a sale. A voucher already bought is never refused its
 * code, its redemption or its refund because the switch was turned off.
 * Asking for a refund is the buyer acting on a voucher already theirs; whether
 * it may be asked is `voucher.rules.refundRequestDays`, judged in the service.
 *
 * A voucher's hold (a disputed charge) and its refund ask are answered by
 * `GET /me/vouchers/standing`, never by a field of `Voucher`: the phone app
 * already installed reads that shape and its status list as they are.
 *
 * A code travels in a request **body**, never in an address.
 */

import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  VoucherRefundDecisionSchema,
  type AdminVoucher,
  type Voucher,
  type VoucherAtCounter,
  type VoucherOnSale,
  type VoucherPurchase,
  type VoucherRedemption,
  type VoucherStanding,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { InvitationThrottle } from '../../../security/throttle-buckets.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import {
  AdminVoucherOfferParamDto,
  AdminVoucherQueryDto,
  VoucherBusinessParamDto,
  VoucherCheckDto,
  VoucherIdParamDto,
  VoucherRedeemDto,
  VoucherRefundDecisionDto,
  VoucherRefundRequestParamDto,
} from './voucher.dto.js';
import { VoucherRefusedError, VoucherService } from './voucher.service.js';

async function answer<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof VoucherRefusedError)) throw error;
    const body = { message: error.message, reason: error.reason };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(body);
      case 'payments_unavailable':
      case 'refund_failed':
        throw new ServiceUnavailableException(body);
      default:
        throw new ConflictException(body);
    }
  }
}

@ApiTags('vouchers')
@Controller({ version: '1' })
export class VouchersController {
  constructor(private readonly vouchers: VoucherService) {}

  @Public()
  @Get('businesses/:businessId/vouchers-on-sale')
  @ApiOperation({
    summary: 'The deals and gift certificates this business has on sale.',
    description: 'Empty while vouchers are closed.',
  })
  @ApiOkResponse({ description: '`{ items: VoucherOnSale[] }`.' })
  async onSale(@Param() params: VoucherBusinessParamDto): Promise<{ items: VoucherOnSale[] }> {
    return { items: await this.vouchers.onSale(params.businessId) };
  }

  @Post('voucher-offers/:offerId/purchase')
  @ApiBearerAuth()
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Buy a voucher. The answer carries what the browser confirms the payment with.',
    description:
      'The price, the worth and the fine print are copied onto the voucher now. It becomes active once the payment is read as succeeded (`POST /me/vouchers/:id/confirm`).',
  })
  @ApiCreatedResponse({ description: '`VoucherPurchase`.' })
  @ApiNotFoundResponse({ description: 'No such offer.' })
  @ApiConflictResponse({
    description:
      '`not_open`, `not_on_sale`, `sold_out`, `not_payable`, `not_priced` or `payment_failed`.',
  })
  @ApiServiceUnavailableResponse({ description: '`payments_unavailable`: nothing was charged.' })
  purchase(
    @Param() params: AdminVoucherOfferParamDto,
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
  ): Promise<VoucherPurchase> {
    return answer(() =>
      this.vouchers.buy(params.offerId, principal.id, {
        region: regionOf(request) ?? null,
        idempotencyKey: idempotencyKeyOf(request, 'voucher'),
      }),
    );
  }

  @Get('me/vouchers')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The vouchers you bought, with what each still has on it.' })
  @ApiOkResponse({ description: '`{ items: Voucher[] }`.' })
  async mine(@CurrentUser() principal: Principal): Promise<{ items: Voucher[] }> {
    return answer(async () => ({ items: await this.vouchers.mine(principal.id) }));
  }

  @Post('me/vouchers/:voucherId/confirm')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'After paying: read the payment and make the voucher active if it succeeded.',
  })
  @ApiOkResponse({ description: '`Voucher`, whatever its status now is.' })
  @ApiNotFoundResponse({ description: 'Not a voucher of yours.' })
  confirm(
    @Param() params: VoucherIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<Voucher> {
    return answer(() => this.vouchers.confirm(params.voucherId, principal.id));
  }

  @Post('me/vouchers/:voucherId/code')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Show a code for the counter. Each call makes a new one; the one before stops working.',
  })
  @ApiOkResponse({ description: '`{ code }`.' })
  @ApiNotFoundResponse({ description: 'Not a voucher of yours.' })
  @ApiConflictResponse({ description: '`not_active` or `nothing_left`.' })
  async code(
    @Param() params: VoucherIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<{ code: string }> {
    return answer(async () => ({
      code: await this.vouchers.revealCode(params.voucherId, principal.id),
    }));
  }

  @Get('me/vouchers/standing')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'For each voucher you bought: whether it is on hold, and its refund request.',
    description:
      'A voucher is on hold while its payment is disputed with the card issuer, and stays so if the dispute is lost. `mayAskRefund` says whether a refund may be asked for now.',
  })
  @ApiOkResponse({ description: '`{ items: VoucherStanding[] }`.' })
  async standing(@CurrentUser() principal: Principal): Promise<{ items: VoucherStanding[] }> {
    return answer(async () => ({ items: await this.vouchers.standing(principal.id) }));
  }

  @Post('me/vouchers/:voucherId/refund-request')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Ask for a refund of the paid value you have not spent.',
    description:
      'Nothing is refunded by asking: an administrator answers. Asking again while a request waits answers that request.',
  })
  @ApiCreatedResponse({ description: '`VoucherStanding`, with the request.' })
  @ApiNotFoundResponse({ description: 'Not a voucher of yours.' })
  @ApiConflictResponse({ description: '`refund_not_open` or `nothing_to_refund`.' })
  requestRefund(
    @Param() params: VoucherIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<VoucherStanding> {
    return answer(() => this.vouchers.requestRefund(params.voucherId, principal.id));
  }
}

@ApiTags('vouchers')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/vouchers', version: '1' })
export class BusinessVouchersController {
  constructor(private readonly vouchers: VoucherService) {}

  @Post('check')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.gift.redeem', { scopeParam: 'businessId' })
  @InvitationThrottle()
  @ApiOperation({ summary: 'What a customer’s code is worth here, before anything is redeemed.' })
  @ApiOkResponse({ description: '`VoucherAtCounter`.' })
  @ApiNotFoundResponse({ description: 'No voucher of this business has that code.' })
  @ApiConflictResponse({ description: '`not_active`: the voucher is on hold.' })
  check(
    @Param() params: VoucherBusinessParamDto,
    @Body() body: VoucherCheckDto,
  ): Promise<VoucherAtCounter> {
    return answer(() => this.vouchers.check(params.businessId, body.code));
  }

  @Post('redeem')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.gift.redeem', { scopeParam: 'businessId' })
  @InvitationThrottle()
  @ApiOperation({
    summary: 'Redeem part or all of a voucher.',
    description:
      'Paid value is spent first. The business is paid the paid part less the platform’s fee; promotional value is the business’s own discount.',
  })
  @ApiOkResponse({ description: '`VoucherRedemption`.' })
  @ApiNotFoundResponse({ description: 'No voucher of this business has that code.' })
  @ApiConflictResponse({ description: '`not_active`, `nothing_left` or `over_balance`.' })
  redeem(
    @Param() params: VoucherBusinessParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: VoucherRedeemDto,
  ): Promise<VoucherRedemption> {
    return answer(() =>
      this.vouchers.redeem(params.businessId, body.code, body.amountMinor, principal.id),
    );
  }
}

@ApiTags('admin-vouchers')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/vouchers', version: '1' })
export class AdminVouchersController {
  constructor(private readonly vouchers: VoucherService) {}

  @Get()
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Sold vouchers: refund requests waiting, money owed, held, or the newest.',
    description:
      '`view` is `refund_requests` (the default), `money_owed`, `held` or `recent`. The newest 100; no buyer is named.',
  })
  @ApiOkResponse({ description: '`{ items: AdminVoucher[] }`.' })
  async list(@Query() query: AdminVoucherQueryDto): Promise<{ items: AdminVoucher[] }> {
    return answer(async () => ({
      items: await this.vouchers.adminList(query.view ?? 'refund_requests'),
    }));
  }

  @Post('refund-requests/:requestId/decision')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({
    summary: 'Answer a buyer’s refund request: approve it, or decline it with the reason.',
    description:
      'Approving is the refund of `POST /admin/vouchers/:id/refund`: the unredeemed paid value goes back and the voucher is closed. Declining moves no money.',
  })
  @ApiOkResponse({ description: '`AdminVoucher`.' })
  @ApiNotFoundResponse({ description: 'No such request.' })
  @ApiConflictResponse({ description: '`refund_request_decided` or `nothing_to_refund`.' })
  @ApiServiceUnavailableResponse({
    description: '`refund_failed`: approved, and the refund can be tried again.',
  })
  decideRefundRequest(
    @Param() params: VoucherRefundRequestParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: VoucherRefundDecisionDto,
  ): Promise<AdminVoucher> {
    const parsed = VoucherRefundDecisionSchema.safeParse({
      approve: body.approve,
      ...(body.note === undefined ? {} : { note: body.note }),
    });
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'The decision is not valid.',
      );
    }
    return answer(() =>
      this.vouchers.decideRefundRequest(params.requestId, parsed.data, principal.id),
    );
  }

  @Post(':voucherId/refund')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.refund.issue')
  @ApiOperation({
    summary: 'Refund what is unredeemed of a voucher’s paid value, and close it.',
    description:
      'Promotional value is never refunded. Called again on a voucher whose refund did not go through, it retries that refund.',
  })
  @ApiOkResponse({ description: '`Voucher`.' })
  @ApiNotFoundResponse({ description: 'No such voucher.' })
  @ApiConflictResponse({ description: '`nothing_to_refund`.' })
  @ApiServiceUnavailableResponse({ description: '`refund_failed`: it can be tried again.' })
  refund(
    @Param() params: VoucherIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<Voucher> {
    return answer(() => this.vouchers.refund(params.voucherId, principal.id));
  }

  @Post(':voucherId/payouts')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Send the transfers of this voucher’s redemptions that did not go out.',
  })
  @ApiOkResponse({ description: '`{ paid }`: how many went out now.' })
  @ApiNotFoundResponse({ description: 'No such voucher.' })
  async retryPayouts(@Param() params: VoucherIdParamDto): Promise<{ paid: number }> {
    return answer(async () => ({ paid: await this.vouchers.retryPayouts(params.voucherId) }));
  }
}
