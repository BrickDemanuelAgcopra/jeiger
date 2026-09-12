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
 * **`GET /me/billing/invoices` is `PLAN-3`'s "purchase history"** and is the one
 * route here that is not about a card. It sits under billing rather than under
 * `/me/subscriptions` because feature map §29's lifecycle row puts purchase
 * history with the money and not with the plan: an invoice outlives the
 * subscription that raised it, and a cancelled subscriber still needs the
 * receipts. Each row carries a **short-lived signed URL** for the archived PDF
 * — Stripe's own document, fetched into the private bucket by a worker, because
 * a second document for one transaction is a record that can disagree with the
 * first.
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

import { StorageService } from '../../../infra/storage/storage.service.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { regionOf, type CommerceRequestContext } from '../commerce-context.js';
import {
  BillingProfileResponse,
  InvoiceListResponse,
  PaymentMethodListResponse,
  SetupIntentResponse,
  UpdateBillingProfileDto,
} from '../dto/commerce.dto.js';
import { InvoiceStore, toInvoice } from '../invoices/invoice.store.js';
import { BillingRejectedError, BillingService } from './billing.service.js';

/**
 * How long a link to an archived invoice PDF lives.
 *
 * The same five minutes `/admin/finance/invoices` uses, and for the same
 * reason: long enough to click, short enough that a URL copied out of a browser
 * history is already dead. A bound on one signed URL rather than a product
 * rule, so a constant and not a `config` row.
 */
const INVOICE_URL_TTL_SECONDS = 300;

@ApiTags('billing')
@ApiBearerAuth()
@Controller({ path: 'me/billing', version: '1' })
export class MeBillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly invoices: InvoiceStore,
    private readonly storage: StorageService,
  ) {}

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
  async setDefault(@CurrentUser() principal: Principal, @Param('id') id: string): Promise<void> {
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

  /**
   * `PLAN-3` — "purchase history".
   *
   * The caller's own invoices and only those: `InvoiceStore.listFor` filters on
   * `user_id`, and there is no id parameter to point somewhere else. An
   * erasure nulls `user_id` rather than deleting the row (the document is a tax
   * record), so an erased account's invoices correctly stop being reachable
   * from here while surviving for the audit `/admin/finance/invoices` serves.
   *
   * `pdfUrl` is null until the archiver has fetched the document, which is a
   * fact worth showing rather than papering over: a freshly paid invoice has no
   * PDF for a moment, and a screen that rendered a dead link would look broken
   * in exactly that moment.
   */
  @Get('invoices')
  @ApiOperation({ summary: 'Every invoice raised against this account, newest first (PLAN-3).' })
  @ApiOkResponse({ type: InvoiceListResponse })
  async invoiceHistory(@CurrentUser() principal: Principal): Promise<InvoiceListResponse> {
    const rows = await this.invoices.listFor(principal.id);
    const items = await Promise.all(
      rows.map(async (row) => {
        const invoice = toInvoice(row);
        const pdfUrl =
          row.pdfObjectKey === null
            ? null
            : await this.storage.signedGetUrl('private', row.pdfObjectKey, INVOICE_URL_TTL_SECONDS);
        return Object.assign(invoice, { pdfUrl });
      }),
    );
    return { items: items as unknown as InvoiceListResponse['items'] };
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
