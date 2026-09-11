/**
 * Stripe Connect Express onboarding (`PAY-1`; feature map §28's "Payout account
 * (Stripe Connect)").
 *
 * **Two controllers, because there are two owners and two authorisations.**
 *
 * - `/me/payouts/*` — an organizer's *personal* payout account. It belongs to
 *   the caller, so authentication is the whole of the check.
 * - `/businesses/:businessId/payouts/*` — a business's. Whether the caller may
 *   act for that business is `permission.billing.manage` **at that business's
 *   scope** — the role feature map §38 calls "Billing Only", which exists
 *   precisely so somebody can hold the payout details without being able to edit
 *   the listing.
 *
 * The scope has to be a **path parameter** rather than a body field:
 * `RolesGuard` reads it off `request.params`, and `admin-routes.e2e.test.ts`
 * asserts that every `scopeParam` names a parameter the path actually declares
 * — because one that does not would silently fall back to the platform-wide
 * question, which is safe but is not what was meant.
 *
 * **No `@Requires()` on either.** Receiving payouts is not a capability a plan
 * sells — it is the counterparty side of a transaction — so there is no feature
 * key to gate on, and inventing one would put "upgrade to get paid" in front of
 * a venue JEIGER owes money to.
 *
 * **503 until an administrator sets the country list.**
 * `billing.connect_countries` has no default, deliberately: which markets JEIGER
 * may open a payout account in is a licensing question. `ConnectService`
 * distinguishes "no list has been set" from "your country is not on it", because
 * those are very different things to be told.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { CurrencyCode, PayoutAccountOwner } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  ConnectOnboardingResponse,
  PayoutAccountResponse,
  StartConnectOnboardingDto,
} from '../dto/commerce.dto.js';
import { ConnectRejectedError, ConnectService } from './connect.service.js';

/*
 * The three route bodies both controllers share, as free functions rather than
 * a base class.
 *
 * What differs between the two controllers is the *decorators* — and decorators
 * are what the RBAC sweep reads, so they have to sit on the concrete methods.
 * What is identical is three short bodies, and a function taking the two
 * collaborators is a plainer way to share them than an abstract class whose
 * only purpose would be to hold a constructor Nest has to re-declare anyway.
 */

async function accountOf(
  connect: ConnectService,
  ownerType: PayoutAccountOwner,
  ownerId: string,
): Promise<PayoutAccountResponse | null> {
  const account = await connect.accountFor(ownerType, ownerId);
  return account as unknown as PayoutAccountResponse | null;
}

async function startOnboarding(
  connect: ConnectService,
  config: ConfigStore,
  ownerType: PayoutAccountOwner,
  ownerId: string,
  body: StartConnectOnboardingDto,
): Promise<ConnectOnboardingResponse> {
  const webBaseUrl = await config.get('notification.web_base_url');

  try {
    const result = await connect.onboard({
      ownerType,
      ownerId,
      country: body.country,
      ...(body.currency === undefined ? {} : { currency: body.currency as CurrencyCode }),
      // Stripe redirects the owner back to the dashboard, not to the API.
      refreshUrl: `${webBaseUrl}/dashboard/payouts?state=refresh`,
      returnUrl: `${webBaseUrl}/dashboard/payouts?state=done`,
    });
    return result as unknown as ConnectOnboardingResponse;
  } catch (error) {
    throw mapConnectError(error);
  }
}

async function refreshAccount(
  connect: ConnectService,
  ownerType: PayoutAccountOwner,
  ownerId: string,
): Promise<PayoutAccountResponse | null> {
  const existing = await connect.accountFor(ownerType, ownerId);
  if (existing === null) throw new NotFoundException('No payout account has been opened.');

  const refreshed = await connect.refresh(existing.stripeAccountId);
  return refreshed as unknown as PayoutAccountResponse | null;
}

/** An organizer's own payout account. */
@ApiTags('payouts')
@ApiBearerAuth()
@Controller({ path: 'me/payouts', version: '1' })
export class MePayoutsController {
  constructor(
    private readonly connect: ConnectService,
    private readonly config: ConfigStore,
  ) {}

  @Get('account')
  @ApiOperation({
    summary: 'The caller’s payout account, if one exists.',
    description:
      '`currentlyDue` is what Stripe is still waiting for, so a dashboard can say more than "restricted".',
  })
  @ApiOkResponse({ type: PayoutAccountResponse, description: 'Null when none has been opened.' })
  account(@CurrentUser() principal: Principal): Promise<PayoutAccountResponse | null> {
    return accountOf(this.connect, 'user', principal.id);
  }

  /**
   * Start (or resume) onboarding.
   *
   * Asking again when an account already exists returns a *new link* rather than
   * an error: Stripe's account links expire in hours, and an onboarding somebody
   * abandoned has to be resumable. A second *account* is refused by the partial
   * unique index.
   */
  @Post('onboarding')
  @ApiOperation({ summary: 'Open an Express payout account and get the onboarding link.' })
  @ApiCreatedResponse({ type: ConnectOnboardingResponse })
  @ApiConflictResponse({ description: 'This owner already has a live payout account.' })
  @ApiServiceUnavailableResponse({
    description:
      'No Stripe credentials, or no administrator has set `billing.connect_countries` — which has no default because it is a licensing determination.',
  })
  onboard(
    @CurrentUser() principal: Principal,
    @Body() body: StartConnectOnboardingDto,
  ): Promise<ConnectOnboardingResponse> {
    return startOnboarding(this.connect, this.config, 'user', principal.id, body);
  }

  @Post('account/refresh')
  @ApiOperation({
    summary: 'Re-read the payout account from Stripe.',
    description:
      'The "check again" button. `account.updated` normally keeps this in step on its own; this is for the case where a delivery was missed.',
  })
  @ApiOkResponse({ type: PayoutAccountResponse })
  refresh(@CurrentUser() principal: Principal): Promise<PayoutAccountResponse | null> {
    return refreshAccount(this.connect, 'user', principal.id);
  }
}

/** A business's payout account, gated by `permission.billing.manage` at its scope. */
@ApiTags('payouts')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/payouts', version: '1' })
export class BusinessPayoutsController {
  constructor(
    private readonly connect: ConnectService,
    private readonly config: ConfigStore,
  ) {}

  @Get('account')
  @RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The business’s payout account, if one exists.' })
  @ApiOkResponse({ type: PayoutAccountResponse, description: 'Null when none has been opened.' })
  account(@Param('businessId') businessId: string): Promise<PayoutAccountResponse | null> {
    return accountOf(this.connect, 'business', businessId);
  }

  @Post('onboarding')
  @RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Open an Express payout account for the business.' })
  @ApiCreatedResponse({ type: ConnectOnboardingResponse })
  @ApiServiceUnavailableResponse({
    description: 'No Stripe credentials, or no administrator has set `billing.connect_countries`.',
  })
  onboard(
    @Param('businessId') businessId: string,
    @Body() body: StartConnectOnboardingDto,
  ): Promise<ConnectOnboardingResponse> {
    return startOnboarding(this.connect, this.config, 'business', businessId, body);
  }

  @Post('account/refresh')
  @RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Re-read the business’s payout account from Stripe.' })
  @ApiOkResponse({ type: PayoutAccountResponse })
  refresh(@Param('businessId') businessId: string): Promise<PayoutAccountResponse | null> {
    return refreshAccount(this.connect, 'business', businessId);
  }
}

/** Each refusal maps to the status a dashboard can act on. */
export function mapConnectError(error: unknown): unknown {
  if (!(error instanceof ConnectRejectedError)) return error;
  switch (error.reason) {
    case 'not_configured':
    case 'countries_unset':
      return new ServiceUnavailableException({ message: error.message, reason: error.reason });
    case 'already_exists':
      return new ConflictException(error.message);
    case 'not_found':
      return new NotFoundException(error.message);
    default:
      return new BadRequestException({ message: error.message, reason: error.reason });
  }
}
