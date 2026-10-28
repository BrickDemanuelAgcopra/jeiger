/**
 * `/api/v1/me/wallet` — the consumables wallet (P68 · `PAY-2`; feature map
 * §28 "Consumables: SuperSwipes, Spotlights, Notes packs, credits,
 * wallet/ledger, expiry").
 *
 * - `GET /me/wallet` — balances, this period's allowances, the live lots in
 *   the order they will be spent, and the last ledger rows. Reading makes this
 *   period's weekly grant and settles expiry first, so the figures are the
 *   ones a spend would see (ADR-076 §3).
 * - `GET /me/wallet/skus` — the packs on sale, priced where the caller is.
 * - `POST /me/wallet/purchases` — buy one. `@RequiresIdempotencyKey()` and
 *   `@Requires('wallet.purchase')`, behind the `consumables` flag (TASK-210,
 *   PRD §12 q1337): until the legal pages describe paid credits, nobody can
 *   buy them, while balances, allowances and spending stay as they are. It
 *   was waived as `acquisition` until then. Spending is `modules/dating`'s,
 *   through `WALLET`.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Post,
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
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { mapBillingError } from '../billing/me-billing.controller.js';
import { idempotencyKeyOf, regionOf, type CommerceRequestContext } from '../commerce-context.js';
import { StripeCallError, StripeNotConfiguredError } from '../stripe/stripe.gateway.js';
import { ConsumableCatalogService } from './consumable-catalog.service.js';
import { ConsumablePurchaseService, PurchaseRejectedError } from './consumable-purchase.service.js';
import {
  PricedConsumableSkuListResponse,
  WalletPurchaseDto,
  WalletPurchaseResponse,
  WalletResponse,
} from './wallet.dto.js';
import { WalletService } from './wallet.service.js';

type WalletRequest = CommerceRequestContext & RequestWithPrincipal & EntitlementRequest;

@ApiTags('wallet')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/wallet', version: '1' })
export class MeWalletController {
  constructor(
    private readonly wallet: WalletService,
    private readonly catalog: ConsumableCatalogService,
    private readonly purchases: ConsumablePurchaseService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Your SuperSwipes, Spotlights and Notes (PAY-2).',
    description:
      'Per kind: what you can spend now, this week’s allowance from your plan, and the lots it comes ' +
      'from in the order they will be spent (soonest expiry first). This period’s grant is made and ' +
      'expired credits are removed before the figures are read.',
  })
  @ApiOkResponse({ type: WalletResponse })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: WalletRequest,
  ): Promise<WalletResponse> {
    return this.wallet.view(principal.id, buildEntitlementContext(request));
  }

  @Get('skus')
  @ApiOperation({
    summary: 'The packs on sale where you are, with their price.',
    description:
      'A pack with no price for your country and no global price is not listed — it is not sold here.',
  })
  @ApiOkResponse({ type: PricedConsumableSkuListResponse })
  async skus(@Req() request: WalletRequest): Promise<PricedConsumableSkuListResponse> {
    return { items: await this.catalog.pricedFor(regionOf(request)) };
  }

  @Post('purchases')
  @Requires('wallet.purchase')
  @RequiresIdempotencyKey()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Required. Replays return the recorded response; the key also reaches Stripe.',
  })
  @ApiOperation({
    summary: 'Buy a pack (PAY-2).',
    description:
      'Records the charge, then creates a Stripe PaymentIntent. With a saved method it is charged at ' +
      'once; without one the answer carries a client secret for Stripe Elements. Credits arrive when ' +
      'the payment succeeds — at once for a synchronous success, otherwise on Stripe’s webhook.',
  })
  @ApiCreatedResponse({ type: WalletPurchaseResponse })
  @ApiBadRequestResponse({ description: 'The card was declined (`reason: "card_declined"`).' })
  @ApiForbiddenResponse({
    description:
      'Buying packs is switched off (`flag`) or not granted, or payments are frozen on this account.',
  })
  @ApiNotFoundResponse({
    description:
      'No such pack on sale (`not_found`), not sold where you are (`not_sold_here`), or not your payment method (`unknown_method`).',
  })
  @ApiServiceUnavailableResponse({ description: 'This deployment cannot take payments yet.' })
  async purchase(
    @CurrentUser() principal: Principal,
    @Req() request: WalletRequest,
    @Body() body: WalletPurchaseDto,
  ): Promise<WalletPurchaseResponse> {
    try {
      return await this.purchases.purchase({
        userId: principal.id,
        request: { sku: body.sku, paymentMethodId: body.paymentMethodId ?? null },
        region: regionOf(request),
        idempotencyKey: idempotencyKeyOf(request, 'consumable'),
      });
    } catch (error) {
      throw mapPurchaseError(error);
    }
  }
}

/** Every refusal on the purchase path, as the status a client can act on. */
export function mapPurchaseError(error: unknown): unknown {
  if (error instanceof PurchaseRejectedError) {
    return new NotFoundException({ message: error.message, reason: error.reason });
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
