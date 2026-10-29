/**
 * `/me/store/*` — the phone's side of App Store and Google Play billing (P78 ·
 * `PAY-1` mobile; ADR-086).
 *
 * - `GET products?store=` — which store products JEIGER sells and what each is.
 * - `GET account-token` — the UUID the phone hands the store with a purchase.
 * - `POST purchases` — one purchase the store just handed the phone.
 * - `POST restore` — everything the store says the device owns.
 *
 * **No `@Requires()`**, waived `acquisition` like `/me/subscriptions` and
 * `/me/wallet/purchases`: buying a plan or a pack is how an account acquires a
 * capability, so gating it on the capability would refuse every first
 * purchase. And by the time either post arrives the store has taken the money;
 * the route records what was bought. **`@RequiresIdempotencyKey()`** on both
 * posts, the CLAUDE.md rule for a payment endpoint — the effect is idempotent
 * on the store's ids anyway, and the key makes a retried response identical.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { StorePurchaseRequestSchema, StoreRestoreRequestSchema } from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { regionOf, type CommerceRequestContext } from '../commerce-context.js';
import { StoreBillingService, StoreRejectedError } from './store-billing.service.js';
import {
  StoreAccountTokenResponse,
  StoreCatalogResponse,
  StorePurchaseDto,
  StorePurchaseResponse,
  StoreQueryDto,
  StoreRestoreDto,
  StoreRestoreResponse,
} from './store.dto.js';

@ApiTags('store-billing')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Authentication is required.' })
@Controller({ path: 'me/store', version: '1' })
export class MeStoreController {
  constructor(private readonly store: StoreBillingService) {}

  @Get('products')
  @ApiOperation({
    summary: 'The plans and packs sold at one store, by product id (PAY-1 mobile).',
    description:
      'No prices: the phone shows the store’s own localised price, which is what App Store and Play rules require.',
  })
  @ApiOkResponse({ type: StoreCatalogResponse })
  @ApiServiceUnavailableResponse({ description: 'That store is not available on this deployment.' })
  async products(@Query() query: StoreQueryDto): Promise<StoreCatalogResponse> {
    try {
      return await this.store.catalogue(query.store);
    } catch (error) {
      throw mapStoreError(error);
    }
  }

  @Get('account-token')
  @ApiOperation({
    summary: 'The UUID to hand the store with every purchase.',
    description:
      'StoreKit’s appAccountToken, Play’s obfuscatedAccountId. The store signs it back into the purchase, which is how a receipt is bound to this account.',
  })
  @ApiOkResponse({ type: StoreAccountTokenResponse })
  async accountToken(@CurrentUser() principal: Principal): Promise<StoreAccountTokenResponse> {
    return { appAccountToken: await this.store.accountToken(principal.id) };
  }

  @Post('purchases')
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Record a purchase the store just made (PAY-1 mobile).',
    description:
      'Apple: the signed transaction, verified against Apple’s roots. Google: the product id and purchase token, read back from the Play Developer API. A subscription is projected onto the entitlement; a pack is credited to the wallet. Idempotent on the store’s ids.',
  })
  @ApiCreatedResponse({ type: StorePurchaseResponse })
  @ApiBadRequestResponse({
    description:
      '`invalid_signature`, `wrong_app`, `unknown_product` or `sandbox_refused` (`reason`).',
  })
  @ApiNotFoundResponse({ description: 'The store does not know that purchase.' })
  @ApiConflictResponse({ description: 'The purchase belongs to another account.' })
  @ApiServiceUnavailableResponse({ description: 'That store is not available on this deployment.' })
  async purchase(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: StorePurchaseDto,
  ): Promise<StorePurchaseResponse> {
    // `asSubmitted`, not `body`: the DTO declares both stores' fields, so each
    // request carried the other store's as own `undefined` keys, which the
    // `.strict()` branch refused — every call a 400 until TASK-196.
    const parsed = StorePurchaseRequestSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new BadRequestException('That is not a purchase from this store.');
    try {
      return await this.store.purchase(principal.id, parsed.data, regionOf(request));
    } catch (error) {
      throw mapStoreError(error);
    }
  }

  @Post('restore')
  @RequiresIdempotencyKey()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Restore purchases (PAY-1 mobile).',
    description:
      'Applies every purchase the store reports for this device. One that cannot be applied is listed in `refused` with its index; the others are still applied.',
  })
  @ApiCreatedResponse({ type: StoreRestoreResponse })
  @ApiServiceUnavailableResponse({ description: 'That store is not available on this deployment.' })
  async restore(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: StoreRestoreDto,
  ): Promise<StoreRestoreResponse> {
    // `asSubmitted`, not `body`: the DTO declares both stores' fields, so each
    // request carried the other store's as own `undefined` keys, which the
    // `.strict()` branch refused — every call a 400 until TASK-196.
    const parsed = StoreRestoreRequestSchema.safeParse(asSubmitted(body));
    if (!parsed.success) throw new BadRequestException('That is not a restore for this store.');
    try {
      return await this.store.restore(principal.id, parsed.data, regionOf(request));
    } catch (error) {
      throw mapStoreError(error);
    }
  }
}

/** Each refusal to the status a phone can act on. */
export function mapStoreError(error: unknown): unknown {
  if (!(error instanceof StoreRejectedError)) return error;
  switch (error.code) {
    case 'store_unavailable':
      return new ServiceUnavailableException({ message: error.message, reason: error.code });
    case 'not_found':
      return new NotFoundException({ message: error.message, reason: error.code });
    case 'owned_elsewhere':
      return new ConflictException({ message: error.message, reason: error.code });
    default:
      return new BadRequestException({ message: error.message, reason: error.code });
  }
}
