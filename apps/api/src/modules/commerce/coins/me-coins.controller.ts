/**
 * `/api/v1/me/coins` — buying RPS coins with money (P102b · `RPS-8`, `PAY-2`;
 * feature map §13 "coin wallet"; ADR-147). The balance and its history are
 * `modules/game`'s (`GET /me/virtual-goods`, `GET /me/coins/ledger`).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /me/coins/packs` | `@Requires('rps.cosmetics')` — off, the economy does not exist for you |
 * | `GET /me/coins/store-packs` | the same — the phone's list; the purchase is `POST /me/store/purchases` |
 * | `POST /me/coins/purchases` | the same, `Idempotency-Key`, and the age gate before the card |
 *
 * There is no self-service refund of coins (checklist B5, PRD §12 q1020): a
 * refund is the finance console's or the store's, and either takes back what
 * the money bought.
 */

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { mapBillingError } from '../billing/me-billing.controller.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import { StripeCallError, StripeNotConfiguredError } from '../stripe/stripe.gateway.js';
import { CoinPackCatalogService } from './coin-pack-catalog.service.js';
import { CoinPurchaseRejectedError, CoinPurchaseService } from './coin-purchase.service.js';
import { StoreQueryDto } from '../store/store.dto.js';
import {
  CoinPurchaseDto,
  CoinPurchaseResponse,
  CoinStorePackListResponse,
  PricedCoinPackListResponse,
} from './coins.dto.js';

@ApiTags('wallet')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/coins', version: '1' })
export class MeCoinsController {
  constructor(
    private readonly catalog: CoinPackCatalogService,
    private readonly purchases: CoinPurchaseService,
  ) {}

  @Get('packs')
  @Requires('rps.cosmetics')
  @ApiOperation({
    summary: 'The coin packs on sale where you are, with their price (RPS-8).',
    description:
      'Coins buy cosmetics only: they have no cash value, cannot be cashed out and cannot be sent to ' +
      'anybody. A pack with no price for your country and no global price is not listed.',
  })
  @ApiOkResponse({ type: PricedCoinPackListResponse })
  async packs(@Req() request: CommerceRequestContext): Promise<PricedCoinPackListResponse> {
    return { items: await this.catalog.pricedFor(regionOf(request)) };
  }

  @Get('store-packs')
  @Requires('rps.cosmetics')
  @ApiOperation({
    summary: 'The coin packs the phone may buy at its store (RPS-8, PAY-1).',
    description:
      'No prices: the phone shows the store’s own localised price. The purchase goes through ' +
      '`POST /me/store/purchases`, which credits the coins once the store says it is paid.',
  })
  @ApiOkResponse({ type: CoinStorePackListResponse })
  async storePacks(@Query() query: StoreQueryDto): Promise<CoinStorePackListResponse> {
    return { store: query.store, items: await this.catalog.storePacks(query.store) };
  }

  @Post('purchases')
  @Requires('rps.cosmetics')
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Buy a coin pack (RPS-8, PAY-2).',
    description:
      'Adults only (the age gate is asked before the card). Records the charge, then creates a Stripe ' +
      'PaymentIntent; the coins arrive when the payment succeeds — at once for a synchronous success, ' +
      'otherwise on Stripe’s webhook.',
  })
  @ApiCreatedResponse({ type: CoinPurchaseResponse })
  @ApiBadRequestResponse({ description: 'The card was declined (`reason: "card_declined"`).' })
  @ApiForbiddenResponse({
    description:
      'Payments are frozen on this account, or the age gate refused (`age`, `age_unknown`).',
  })
  @ApiNotFoundResponse({
    description:
      'No such pack on sale (`not_found`), not sold where you are (`not_sold_here`), or not your payment method (`unknown_method`).',
  })
  @ApiServiceUnavailableResponse({ description: 'This deployment cannot take payments yet.' })
  async purchase(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: CoinPurchaseDto,
  ): Promise<CoinPurchaseResponse> {
    try {
      return await this.purchases.purchase({
        userId: principal.id,
        request: { pack: body.pack, paymentMethodId: body.paymentMethodId ?? null },
        region: regionOf(request),
        idempotencyKey: idempotencyKeyOf(request, 'coins'),
      });
    } catch (error) {
      throw mapCoinPurchaseError(error);
    }
  }
}

/** Every refusal on the coin purchase path, as the status a client can act on. */
export function mapCoinPurchaseError(error: unknown): unknown {
  if (error instanceof CoinPurchaseRejectedError) {
    const body = { message: error.message, reason: error.reason };
    return error.reason === 'age' || error.reason === 'age_unknown'
      ? new ForbiddenException(body)
      : new NotFoundException(body);
  }
  if (error instanceof StripeNotConfiguredError) {
    return new ServiceUnavailableException('This deployment cannot take payments yet.');
  }
  if (error instanceof StripeCallError) {
    if (error.kind === 'card_declined') {
      return new BadRequestException({
        message: error.message,
        reason: 'card_declined',
        ...(error.declineCode === null ? {} : { declineCode: error.declineCode }),
      });
    }
    return new ServiceUnavailableException('The payment provider could not be reached.');
  }
  return mapBillingError(error);
}
