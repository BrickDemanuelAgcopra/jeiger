/**
 * `AD_BILLING`'s implementation (P79 · `ADS-1`, `ADS-2`; ADR-087 §4). See the
 * port for the contract; this file is the settlement (`attemptSavedCard`) and
 * consumable-pack (`ConsumablePurchaseService.purchase`) shapes, applied to
 * advertising.
 *
 * Two ledger choices worth stating:
 *
 * - **`fee_amount` is the whole amount.** Advertising is JEIGER's own revenue
 *   with no payee, so all of it is the platform's take — the finance console's
 *   net-revenue column must say so rather than show a zero "fee" on money
 *   JEIGER kept.
 * - **An invoice is one row on stream `ad_cpc`** — `MON-2`'s "ad auction/CPC"
 *   stream — even when some of its spend was CPM, with the split in the
 *   metadata. One PaymentIntent is one row; splitting it would be two rows
 *   citing one charge (PRD §12 q512).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Transaction } from '@jeiger/contracts';

import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundService } from '../refunds/refund.service.js';
import {
  STRIPE_GATEWAY,
  StripeCallError,
  type StripeGatewayPort,
} from '../stripe/stripe.gateway.js';
import {
  AdBillingRejectedError,
  type AdBillingPort,
  type AdChargeOutcome,
  type AdChargeRequest,
  type AdCheckoutRequest,
  type AdCheckoutResult,
  type AdPaymentType,
} from './ad-billing.port.js';

/** The ledger stream each advertising payment is recorded on. */
export const AD_PAYMENT_STREAMS: Readonly<Record<AdPaymentType, 'ad_cpc' | 'boost'>> = {
  ad_spend: 'ad_cpc',
  boost: 'boost',
};

@Injectable()
export class AdBillingService implements AdBillingPort {
  private readonly logger = new Logger(AdBillingService.name);

  constructor(
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  async hasSavedMethod(userId: string): Promise<boolean> {
    return (await this.billing.defaultMethodProviderId(userId)) !== null;
  }

  async chargeSaved(request: AdChargeRequest): Promise<AdChargeOutcome> {
    if (!this.stripe.isConfigured())
      return { status: 'failed', transactionId: null, code: 'not_configured' };
    try {
      await this.billing.assertNotFrozen(request.payerUserId);
    } catch {
      return { status: 'failed', transactionId: null, code: 'payments_frozen' };
    }
    const method = await this.billing.defaultMethodProviderId(request.payerUserId);
    if (method === null) return { status: 'no_method', transactionId: null };

    let transaction: Transaction;
    let customerId: string;
    try {
      customerId = await this.billing.ensureCustomer(
        request.payerUserId,
        request.region ?? undefined,
      );
      transaction = await this.record('ad_spend', request, 'system', 'off_session');
    } catch (error) {
      this.logger.error(
        `ad invoice ${request.reference}: could not record the attempt: ${messageOf(error)}`,
      );
      return { status: 'failed', transactionId: null, code: 'not_recorded' };
    }

    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: request.amount,
        currency: request.currency,
        paymentMethodId: method,
        offSession: true,
        idempotencyKey: request.idempotencyKey,
        metadata: this.intentMetadata(request, transaction.id),
      });
    } catch (error) {
      if (error instanceof StripeCallError && error.details.paymentIntentId !== undefined) {
        await this.ledger
          .attachProviderRef(transaction.id, error.details.paymentIntentId)
          .catch(() => null);
      }
      await this.ledger.advance(transaction.id, 'failed');
      const code =
        error instanceof StripeCallError
          ? (error.details.code ?? error.declineCode ?? error.kind)
          : 'provider_error';
      if (!(error instanceof StripeCallError && error.kind === 'card_declined')) {
        this.logger.error(
          `ad invoice ${request.reference}: the provider did not answer: ${messageOf(error)}`,
        );
      }
      return { status: 'failed', transactionId: transaction.id, code };
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      return { status: 'succeeded', transactionId: transaction.id };
    }
    if (intent.status === 'processing') {
      // A bank debit settles later; `payment_intent.succeeded` finishes it.
      return { status: 'pending', transactionId: transaction.id };
    }
    // Anything else off-session is an attempt a person must finish themselves.
    await this.stripe.cancelPaymentIntent(intent.id).catch(() => null);
    await this.ledger.advance(transaction.id, 'cancelled');
    return { status: 'failed', transactionId: transaction.id, code: 'authentication_required' };
  }

  async checkout(request: AdCheckoutRequest): Promise<AdCheckoutResult> {
    if (!this.stripe.isConfigured()) {
      throw new AdBillingRejectedError(
        'not_configured',
        'This deployment cannot take payments yet.',
      );
    }
    try {
      await this.billing.assertNotFrozen(request.payerUserId);
    } catch {
      throw new AdBillingRejectedError(
        'payments_frozen',
        'Payments on this account are frozen. Contact support.',
      );
    }

    const customerId = await this.billing.ensureCustomer(
      request.payerUserId,
      request.region ?? undefined,
    );
    let paymentMethodId: string | undefined;
    if (request.paymentMethodId !== undefined) {
      const provider = await this.billing.providerIdFor(
        request.payerUserId,
        request.paymentMethodId,
      );
      if (provider === null) {
        throw new AdBillingRejectedError('unknown_method', 'That payment method is not yours.');
      }
      paymentMethodId = provider;
    }

    const transaction = await this.record(request.type, request, 'dashboard', 'on_session');
    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: request.amount,
        currency: request.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: request.idempotencyKey ?? `${request.type}:${transaction.id}`,
        metadata: this.intentMetadata(request, transaction.id),
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    let status: AdCheckoutResult['status'] = 'pending';
    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      status = 'succeeded';
    } else if (intent.status === 'requires_action') {
      await this.ledger.advance(transaction.id, 'requires_action');
      status = 'requires_action';
    } else if (intent.status === 'canceled') {
      await this.ledger.advance(transaction.id, 'cancelled');
      status = 'cancelled';
    }
    return { transactionId: transaction.id, status, clientSecret: intent.clientSecret };
  }

  async refund(transactionId: string, actorId: string | null): Promise<void> {
    await this.refunds.refund({
      transactionId,
      actorId,
      reason: 'requested_by_customer',
      surface: actorId === null ? 'system' : 'admin',
      enforceWindow: false,
      idempotencyKey: `ad-refund:${transactionId}`,
    });
  }

  /* ---------------------------------------------------------------- private */

  private record(
    type: AdPaymentType,
    request: AdChargeRequest | AdCheckoutRequest,
    surface: 'system' | 'dashboard',
    confirm: 'off_session' | 'on_session',
  ): Promise<Transaction> {
    return this.ledger.record({
      type,
      payerId: request.payerUserId,
      amount: request.amount,
      // All of it is JEIGER's: advertising has no payee (header).
      feeAmount: request.amount,
      taxAmount: 0,
      currency: request.currency,
      stream: AD_PAYMENT_STREAMS[type],
      surface,
      ...(request.region === null ? {} : { region: request.region }),
      provider: 'stripe',
      status: 'pending',
      metadata: {
        ...request.metadata,
        ad_reference: request.reference,
        ...(request.businessId === null ? {} : { business_id: request.businessId }),
        confirm,
      },
    });
  }

  private intentMetadata(
    request: AdChargeRequest | AdCheckoutRequest,
    transactionId: string,
  ): Record<string, string> {
    return {
      jeiger_user_id: request.payerUserId,
      jeiger_transaction_id: transactionId,
      // Omitted rather than empty for an organizer's boost: Stripe metadata is
      // read by people, and a blank id reads as a bug rather than as "none".
      ...(request.businessId === null ? {} : { jeiger_business_id: request.businessId }),
      jeiger_ad_reference: request.reference,
    };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
