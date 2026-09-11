/**
 * `/api/v1/me/billing` — the subscriber's payment methods and billing profile
 * (`PAY-1`; feature map §28 row 1).
 *
 * **No `@Requires()` on any route here**, and the argument is the one
 * `blocks.controller.ts` and `reports.controller.ts` both make: a feature key is
 * what a *plan* sells, and being able to save a card is the precondition for
 * buying a plan rather than something a plan grants. Gating it would make
 * "upgrade to add a payment method" — a loop with no entrance. The controls
 * that do apply are the `payments_frozen` restriction (`TS-2`, checked by
 * `BillingService` and failing closed) and `JwtAuthGuard`.
 *
 * **`POST /setup-intent` is the only route that returns a Stripe value**, and
 * the value is a client secret scoped to one SetupIntent. That is what lets
 * Stripe Elements exchange the card with Stripe directly, which is how "no card
 * data touches JEIGER" is true of the architecture and not only of the policy.
 *
 * **`POST /payment-methods/sync` exists because Elements confirms out of
 * band.** The client tells JEIGER "I have finished"; JEIGER re-reads the
 * account's methods *from Stripe* rather than believing a body that describes a
 * card. It is idempotent, so a client that calls it twice, or that races the
 * provider's own notification, produces one row per card either way.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { regionOf, type CommerceRequestContext } from '../commerce-context.js';
import {
  BillingProfileResponse,
  PaymentMethodListResponse,
  SetupIntentResponse,
  UpdateBillingProfileDto,
} from '../dto/commerce.dto.js';
import { BillingRejectedError, BillingService } from './billing.service.js';

@ApiTags('billing')
@ApiBearerAuth()
@Controller({ path: 'me/billing', version: '1' })
export class MeBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @ApiOperation({
    summary: 'The caller’s billing profile.',
    description: 'Created on first sight, with the country and currency the request resolves to.',
  })
  @ApiOkResponse({ type: BillingProfileResponse })
  async profile(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
  ): Promise<BillingProfileResponse> {
    const profile = await this.billing.profileFor(principal.id, regionOf(request));
    return profile as unknown as BillingProfileResponse;
  }

  @Put()
  @ApiOperation({
    summary: 'Set the billing country, currency or tax registration number.',
    description:
      'The country is the payer’s, not the request’s: a subscriber who travels must not silently start being billed in another currency.',
  })
  @ApiOkResponse({ type: BillingProfileResponse })
  async updateProfile(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
    @Body() body: UpdateBillingProfileDto,
  ): Promise<BillingProfileResponse> {
    await this.billing.profileFor(principal.id, regionOf(request));
    await this.billing.updateProfile(principal.id, body);
    const profile = await this.billing.profileFor(principal.id);
    return profile as unknown as BillingProfileResponse;
  }

  @Post('setup-intent')
  @ApiOperation({
    summary: 'A Stripe Elements client secret for saving a card.',
    description:
      'The only Stripe value this API hands out. Scoped to one SetupIntent; the card is exchanged with Stripe directly and never transits JEIGER.',
  })
  @ApiOkResponse({ type: SetupIntentResponse })
  @ApiForbiddenResponse({ description: 'Payments on this account are frozen (`TS-2`).' })
  @ApiServiceUnavailableResponse({ description: 'This deployment has no Stripe credentials.' })
  async setupIntent(
    @CurrentUser() principal: Principal,
    @Req() request: CommerceRequestContext,
  ): Promise<SetupIntentResponse> {
    try {
      return await this.billing.createSetupIntent(principal.id, regionOf(request));
    } catch (error) {
      throw mapBillingError(error);
    }
  }

  @Get('payment-methods')
  @ApiOperation({ summary: 'The caller’s saved payment methods.' })
  @ApiOkResponse({ type: PaymentMethodListResponse })
  async list(@CurrentUser() principal: Principal): Promise<PaymentMethodListResponse> {
    const items = await this.billing.listMethods(principal.id);
    return { items: items as unknown as PaymentMethodListResponse['items'] };
  }

  @Post('payment-methods/sync')
  @ApiOperation({
    summary: 'Re-read the saved methods from Stripe.',
    description:
      'Called after Elements confirms a SetupIntent. Idempotent, and it reads the card’s details from Stripe rather than from the request — a client could otherwise describe a card it does not own.',
  })
  @ApiOkResponse({ type: PaymentMethodListResponse })
  async sync(@CurrentUser() principal: Principal): Promise<PaymentMethodListResponse> {
    try {
      const items = await this.billing.sync(principal.id);
      return { items: items as unknown as PaymentMethodListResponse['items'] };
    } catch (error) {
      throw mapBillingError(error);
    }
  }

  @Put('payment-methods/:id/default')
  @ApiOperation({ summary: 'Make one saved method the default for renewals.' })
  @ApiNoContentResponse()
  async setDefault(
    @CurrentUser() principal: Principal,
    @Param('id') id: string,
  ): Promise<void> {
    try {
      await this.billing.setDefaultMethod(principal.id, id);
    } catch (error) {
      throw mapBillingError(error);
    }
  }

  @Delete('payment-methods/:id')
  @ApiOperation({
    summary: 'Forget a saved method.',
    description:
      'Allowed even when it is the default: the consequence is a renewal that fails and enters recovery, which the product already handles. Refusing would make “remove my card” conditional on cancelling first.',
  })
  @ApiNoContentResponse()
  async remove(@CurrentUser() principal: Principal, @Param('id') id: string): Promise<void> {
    try {
      await this.billing.removeMethod(principal.id, id);
    } catch (error) {
      throw mapBillingError(error);
    }
  }
}

/** `BillingRejectedError` maps onto four different statuses; nothing else is this layer's. */
export function mapBillingError(error: unknown): unknown {
  if (!(error instanceof BillingRejectedError)) return error;
  switch (error.reason) {
    case 'payments_frozen':
      return new ForbiddenException({ message: error.message, reason: 'payments_frozen' });
    case 'not_configured':
      return new ServiceUnavailableException(error.message);
    case 'unknown_method':
      return new NotFoundException(error.message);
    default:
      return new BadRequestException(error.message);
  }
}
