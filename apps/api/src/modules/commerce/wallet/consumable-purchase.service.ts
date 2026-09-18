/**
 * Buying a consumable pack with Stripe (P68 · `PAY-2`; feature map §28
 * "Consumables … Buy"; ADR-076 §5). App-store purchases are P78's; they end in
 * the same {@link ConsumablePurchaseService.fulfil}.
 *
 * The order is the subscription one (`SubscriptionService.subscribe`), each
 * step the cheapest thing that can still refuse:
 *
 * 1. a frozen account or an unconfigured deployment refuses first;
 * 2. the SKU must be on sale and **priced where the payer is** — the
 *    country's row, else the global row, else it is not sold here (404);
 * 3. the ledger row is recorded **`pending` before Stripe is asked** (the
 *    `LEDGER` rule: a charge that happened must never be missing from the
 *    ledger), its fee resolved through `FEE_ENGINE` on stream `consumables`
 *    and the terms that were sold — kind, quantity, expiry — in its metadata;
 * 4. the PaymentIntent, with the platform's `Idempotency-Key` passed through
 *    to Stripe, cited on the row;
 * 5. credits arrive **only when the money has**: `payment_intent.succeeded`
 *    advances the row and calls `fulfil`, which opens one purchase lot keyed
 *    by the transaction id, so a redelivered webhook credits once. An intent
 *    that succeeds synchronously (a saved card, no 3-D Secure) is fulfilled
 *    at once and the webhook then finds nothing to do.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ConsumableKindSchema,
  priceFor,
  type WalletPurchaseRequest,
  type WalletPurchaseResult,
} from '@jeiger/contracts';

import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LedgerStore } from '../ledger/ledger.store.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { ConsumableCatalogService, priced } from './consumable-catalog.service.js';
import { WalletService } from './wallet.service.js';

export class PurchaseRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_sold_here' | 'unknown_method',
    message: string,
  ) {
    super(message);
    this.name = 'PurchaseRejectedError';
  }
}

const DAY_MS = 86_400_000;

@Injectable()
export class ConsumablePurchaseService {
  private readonly logger = new Logger(ConsumablePurchaseService.name);

  constructor(
    private readonly catalog: ConsumableCatalogService,
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly ledgerStore: LedgerStore,
    private readonly wallet: WalletService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  async purchase(args: {
    readonly userId: string;
    readonly request: WalletPurchaseRequest;
    readonly region?: string | undefined;
    readonly idempotencyKey?: string | undefined;
  }): Promise<WalletPurchaseResult> {
    const { userId, request, region } = args;

    // 1.
    await this.billing.assertNotFrozen(userId);
    this.billing.assertConfigured();

    // 2.
    const sku = await this.catalog.activeByCode(request.sku);
    if (sku === null) throw new PurchaseRejectedError('not_found', 'That pack is not on sale.');
    const price = priceFor(sku.prices, region);
    if (price === null) {
      throw new PurchaseRejectedError('not_sold_here', 'That pack is not sold where you are.');
    }

    const customerId = await this.billing.ensureCustomer(userId, region);
    let paymentMethodId: string | undefined;
    if (request.paymentMethodId != null) {
      const provider = await this.billing.providerIdFor(userId, request.paymentMethodId);
      if (provider === null) {
        throw new PurchaseRejectedError('unknown_method', 'That payment method is not yours.');
      }
      paymentMethodId = provider;
    }

    // 3.
    const transaction = await this.ledger.recordPriced({
      type: 'consumable',
      payerId: userId,
      amount: price.amount,
      taxAmount: 0,
      currency: price.currency,
      stream: 'consumables',
      surface: 'checkout',
      ...(region === undefined ? {} : { region }),
      provider: 'stripe',
      status: 'pending',
      metadata: {
        sku_id: sku.id,
        sku: sku.code,
        kind: sku.kind,
        quantity: String(sku.quantity),
        expiry_days: sku.expiryDays === null ? '' : String(sku.expiryDays),
      },
    });

    // 4.
    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: price.amount,
        currency: price.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: args.idempotencyKey ?? `consumable:${transaction.id}`,
        metadata: {
          jeiger_user_id: userId,
          jeiger_transaction_id: transaction.id,
          jeiger_sku: sku.code,
        },
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    let status: WalletPurchaseResult['status'] = 'pending';
    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      await this.fulfil(transaction.id);
      status = 'succeeded';
    } else if (intent.status === 'requires_action') {
      await this.ledger.advance(transaction.id, 'requires_action');
      status = 'requires_action';
    } else if (intent.status === 'canceled') {
      await this.ledger.advance(transaction.id, 'cancelled');
      status = 'cancelled';
    }

    return {
      transactionId: transaction.id,
      status,
      clientSecret: intent.clientSecret,
      sku: priced(sku, price),
    };
  }

  /**
   * Credit a succeeded consumable purchase. Safe to call any number of times:
   * only a `succeeded` `consumable` row is credited, and only once
   * (`wallet_lots.transaction_id` is unique).
   */
  async fulfil(transactionId: string, now = new Date()): Promise<boolean> {
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null || transaction.type !== 'consumable') return false;
    if (transaction.status !== 'succeeded' || transaction.payerId === null) return false;

    const terms = await this.ledgerStore.metadataOf(transactionId);
    const kind = ConsumableKindSchema.safeParse(terms?.['kind']);
    const quantity = Number(terms?.['quantity']);
    const skuId = terms?.['sku_id'];
    if (!kind.success || !Number.isInteger(quantity) || quantity <= 0 || skuId === undefined) {
      this.logger.error(
        `consumable transaction ${transactionId} carries no usable terms; nothing credited`,
      );
      return false;
    }
    const expiryDays = Number(terms?.['expiry_days']);
    const expiresAt =
      Number.isInteger(expiryDays) && expiryDays > 0
        ? new Date(now.getTime() + expiryDays * DAY_MS)
        : null;

    const credited = await this.wallet.creditPurchase(
      {
        userId: transaction.payerId,
        kind: kind.data,
        quantity,
        expiresAt,
        transactionId,
        skuId,
      },
      now,
    );
    if (!credited)
      this.logger.debug(`consumable transaction ${transactionId} was already credited`);
    return credited;
  }
}
