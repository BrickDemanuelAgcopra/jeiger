/**
 * How commerce charges a person for something **JEIGER itself sells a business**
 * — advertising (P79, `AD_BILLING`) and the public API (P91b, `API_BILLING`) —
 * lifted out of `AdBillingService` when the second seller arrived, so the two
 * cannot drift on the rules that matter (ADR-087 §4, ADR-119 §3):
 *
 * - every attempt is a `transactions` row recorded `pending` **before** Stripe
 *   (the `LEDGER` rule), and a new attempt is a new row and a new intent (P77);
 * - `fee_amount` is the whole amount: there is no payee, so all of it is the
 *   platform's take — unless the seller names a payee and the fee it resolved,
 *   which is how P103a's membership dues (`DUES_BILLING`) reuse these rules for
 *   money that is an organizer's;
 * - an **off-session** charge never throws for a decline — a decline is an
 *   outcome (`failed`), which is what moves the seller's account to past due;
 *   anything off-session that needs the person (3-D Secure) is cancelled and
 *   reported `authentication_required`, because nobody is there to answer it;
 * - an **on-session** checkout answers the client secret, and refuses
 *   (`PlatformChargeRejectedError`) rather than recording a row it cannot charge.
 *
 * The intent carries `jeiger_transaction_id` (so a webhook that beats the
 * `provider_ref` write can claim the row) and the seller's own reference under
 * the metadata key the seller's announcer reads back.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CurrencyCode, FeeStream, Transaction, TransactionType } from '@jeiger/contracts';

import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import {
  STRIPE_GATEWAY,
  StripeCallError,
  type StripeGatewayPort,
} from '../stripe/stripe.gateway.js';

/** What a platform sale is recorded as, and where its reference travels. */
export interface PlatformChargeKind {
  readonly type: TransactionType;
  readonly stream: FeeStream;
  /** The ledger-metadata key the reference is stored under (`ad_reference`). */
  readonly ledgerReferenceKey: string;
  /** The intent-metadata key the reference travels under (`jeiger_ad_reference`). */
  readonly intentReferenceKey: string;
  /** For the log line: "ad invoice", "API invoice". */
  readonly label: string;
}

export interface PlatformChargeRequest {
  readonly payerUserId: string;
  /** The business the sale is to, when there is one. */
  readonly businessId: string | null;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly region: string | null;
  readonly reference: string;
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
  /**
   * P103a. Who the money is for, when it is not the platform's own sale, and
   * the share of `amount` that is JEIGER's fee. Omitted, the sale is the
   * platform's: no payee and `feeAmount = amount`.
   */
  readonly payee?:
    | {
        readonly userId: string | null;
        readonly feeAmount: number;
        readonly feeScheduleId: string | null;
      }
    | undefined;
  /** The ledger surface of an on-session charge; `dashboard` when omitted. */
  readonly surface?: 'dashboard' | 'checkout' | undefined;
  /**
   * TASK-330 · `chargeSaved` only: the payer's own saved method to charge (its
   * JEIGER id), instead of their default. For a charge whose terms were shown
   * beside one card.
   */
  readonly savedMethodId?: string | undefined;
}

export interface PlatformChargeOutcome {
  readonly status: 'succeeded' | 'pending' | 'failed' | 'no_method';
  readonly transactionId: string | null;
  readonly code?: string | undefined;
}

export interface PlatformCheckoutRequest extends Omit<PlatformChargeRequest, 'idempotencyKey'> {
  readonly paymentMethodId?: string | undefined;
  /**
   * P103a. Confirm on the payer's **default** saved card rather than a named
   * one — a member renewing by hand has one card on file and no picker.
   * Refused `no_method` when there is none.
   */
  readonly useDefaultMethod?: boolean | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface PlatformCheckoutResult {
  readonly transactionId: string;
  readonly status: 'pending' | 'requires_action' | 'succeeded' | 'cancelled';
  readonly clientSecret: string | null;
}

export class PlatformChargeRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method' | 'no_method',
    message: string,
  ) {
    super(message);
    this.name = 'PlatformChargeRejectedError';
  }
}

@Injectable()
export class PlatformChargeService {
  private readonly logger = new Logger(PlatformChargeService.name);

  constructor(
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  async hasSavedMethod(userId: string): Promise<boolean> {
    return (await this.billing.defaultMethodProviderId(userId)) !== null;
  }

  /** Off-session, on the payer's default saved card. Never throws for a decline. */
  async chargeSaved(
    kind: PlatformChargeKind,
    request: PlatformChargeRequest,
  ): Promise<PlatformChargeOutcome> {
    if (!this.stripe.isConfigured())
      return { status: 'failed', transactionId: null, code: 'not_configured' };
    try {
      await this.billing.assertNotFrozen(request.payerUserId);
    } catch {
      return { status: 'failed', transactionId: null, code: 'payments_frozen' };
    }
    // TASK-330 · a seller that agreed its terms against one card charges that
    // card and no other: a card since removed is "no method", never the default.
    const method =
      request.savedMethodId === undefined
        ? await this.billing.defaultMethodProviderId(request.payerUserId)
        : await this.billing.providerIdFor(request.payerUserId, request.savedMethodId);
    if (method === null) return { status: 'no_method', transactionId: null };

    let transaction: Transaction;
    let customerId: string;
    try {
      customerId = await this.billing.ensureCustomer(
        request.payerUserId,
        request.region ?? undefined,
      );
      transaction = await this.record(kind, request, 'system', 'off_session');
    } catch (error) {
      this.logger.error(
        `${kind.label} ${request.reference}: could not record the attempt: ${messageOf(error)}`,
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
        metadata: this.intentMetadata(kind, request, transaction.id),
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
          `${kind.label} ${request.reference}: the provider did not answer: ${messageOf(error)}`,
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

  /** On-session: answers the client secret. @throws PlatformChargeRejectedError */
  async checkout(
    kind: PlatformChargeKind,
    request: PlatformCheckoutRequest,
  ): Promise<PlatformCheckoutResult> {
    if (!this.stripe.isConfigured()) {
      throw new PlatformChargeRejectedError(
        'not_configured',
        'This deployment cannot take payments yet.',
      );
    }
    try {
      await this.billing.assertNotFrozen(request.payerUserId);
    } catch {
      throw new PlatformChargeRejectedError(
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
        throw new PlatformChargeRejectedError(
          'unknown_method',
          'That payment method is not yours.',
        );
      }
      paymentMethodId = provider;
    } else if (request.useDefaultMethod === true) {
      const provider = await this.billing.defaultMethodProviderId(request.payerUserId);
      if (provider === null) {
        throw new PlatformChargeRejectedError('no_method', 'There is no saved card to charge.');
      }
      paymentMethodId = provider;
    }

    const transaction = await this.record(
      kind,
      request,
      request.surface ?? 'dashboard',
      'on_session',
    );
    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: request.amount,
        currency: request.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: request.idempotencyKey ?? `${kind.type}:${transaction.id}`,
        metadata: this.intentMetadata(kind, request, transaction.id),
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    let status: PlatformCheckoutResult['status'] = 'pending';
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

  /* ---------------------------------------------------------------- private */

  private record(
    kind: PlatformChargeKind,
    request: PlatformChargeRequest | PlatformCheckoutRequest,
    surface: 'system' | 'dashboard' | 'checkout',
    confirm: 'off_session' | 'on_session',
  ): Promise<Transaction> {
    const payee = request.payee;
    return this.ledger.record({
      type: kind.type,
      payerId: request.payerUserId,
      ...(payee?.userId == null ? {} : { payeeId: payee.userId }),
      amount: request.amount,
      // All of it is JEIGER's when there is no payee (header); a seller with a
      // payee names the fee it resolved.
      feeAmount: payee === undefined ? request.amount : payee.feeAmount,
      ...(payee?.feeScheduleId == null ? {} : { feeScheduleId: payee.feeScheduleId }),
      taxAmount: 0,
      currency: request.currency,
      stream: kind.stream,
      surface,
      ...(request.region === null ? {} : { region: request.region }),
      provider: 'stripe',
      status: 'pending',
      metadata: {
        ...request.metadata,
        [kind.ledgerReferenceKey]: request.reference,
        ...(request.businessId === null ? {} : { business_id: request.businessId }),
        confirm,
      },
    });
  }

  private intentMetadata(
    kind: PlatformChargeKind,
    request: PlatformChargeRequest | PlatformCheckoutRequest,
    transactionId: string,
  ): Record<string, string> {
    return {
      jeiger_user_id: request.payerUserId,
      jeiger_transaction_id: transactionId,
      // Omitted rather than empty when there is no business: Stripe metadata is
      // read by people, and a blank id reads as a bug rather than as "none".
      ...(request.businessId === null ? {} : { jeiger_business_id: request.businessId }),
      [kind.intentReferenceKey]: request.reference,
    };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
