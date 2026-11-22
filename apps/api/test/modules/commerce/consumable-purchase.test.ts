/**
 * Buying a pack (P68 · `PAY-2`; ADR-076 §5) — the order of the purchase and
 * the one rule that matters most: **credits arrive when the money has**, once.
 *
 * The ledger and the wallet are recorders here; `wallet.service.test.ts` and
 * the integration suite cover what they do with what they are given.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { ConsumableSku, Transaction, TransactionStatus } from '@jeiger/contracts';

import { StripeCallError } from '../../../src/modules/commerce/stripe/stripe.gateway.js';
import {
  ConsumablePurchaseService,
  PurchaseRejectedError,
} from '../../../src/modules/commerce/wallet/consumable-purchase.service.js';
import { mapPurchaseError } from '../../../src/modules/commerce/wallet/me-wallet.controller.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { ALICE, FakeStripeGateway } from './support/commerce-fakes.js';

const SKU: ConsumableSku = {
  id: '5a5a5a5a-6868-4868-8868-686868686868',
  code: 'superswipe-5',
  kind: 'superswipe',
  quantity: 5,
  expiryDays: 30,
  boost: null,
  active: true,
  storeProducts: {},
  prices: [
    { country: null, currency: 'USD', amount: 499 },
    { country: 'GB', currency: 'GBP', amount: 399 },
  ],
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
};
const NOW = new Date('2026-09-18T12:00:00.000Z');

class FakeLedger {
  readonly rows = new Map<string, Transaction & { metadata: Record<string, string> }>();
  private sequence = 0;

  async recordPriced(entry: {
    amount: number;
    currency: string;
    status: TransactionStatus;
    payerId?: string | null;
    region?: string | null;
    metadata?: Record<string, string>;
  }): Promise<Transaction> {
    this.sequence += 1;
    const id = `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
    const row = {
      id,
      type: 'consumable' as const,
      payerId: entry.payerId ?? null,
      payeeId: null,
      eventId: null,
      giftId: null,
      amount: entry.amount,
      feeAmount: 0,
      taxAmount: 0,
      refundedAmount: 0,
      currency: entry.currency,
      stream: 'consumables' as const,
      surface: 'checkout' as const,
      region: entry.region ?? null,
      planId: null,
      provider: 'stripe' as const,
      providerRef: null,
      status: entry.status,
      parentTransactionId: null,
      feeScheduleId: null,
      partnerId: null,
      brandId: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      metadata: { ...entry.metadata },
    };
    this.rows.set(id, row);
    return row;
  }

  async advance(id: string, to: TransactionStatus): Promise<Transaction | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    const next = { ...row, status: to };
    this.rows.set(id, next);
    return next;
  }

  async attachProviderRef(id: string, ref: string): Promise<Transaction | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    const next = { ...row, providerRef: ref };
    this.rows.set(id, next);
    return next;
  }

  async findById(id: string): Promise<Transaction | null> {
    return this.rows.get(id) ?? null;
  }

  async findByProviderRef(_provider: string, ref: string): Promise<Transaction | null> {
    return [...this.rows.values()].find((row) => row.providerRef === ref) ?? null;
  }

  async metadataOf(id: string): Promise<Record<string, string> | null> {
    return this.rows.get(id)?.metadata ?? null;
  }
}

class FakeWallet {
  readonly credits: { transactionId: string; quantity: number; expiresAt: Date | null }[] = [];

  async creditPurchase(credit: {
    transactionId: string;
    quantity: number;
    expiresAt: Date | null;
  }): Promise<boolean> {
    if (this.credits.some((entry) => entry.transactionId === credit.transactionId)) return false;
    this.credits.push(credit);
    return true;
  }
}

let ledger: FakeLedger;
let wallet: FakeWallet;
let stripe: FakeStripeGateway;
let skus: ConsumableSku[];
let service: ConsumablePurchaseService;
let handler: PaymentIntentWebhookHandler;

beforeEach(() => {
  ledger = new FakeLedger();
  wallet = new FakeWallet();
  stripe = new FakeStripeGateway();
  skus = [SKU];
  const catalog = {
    activeByCode: async (code: string) =>
      skus.find((sku) => sku.code === code && sku.active) ?? null,
  };
  const billing = {
    assertNotFrozen: async () => undefined,
    assertConfigured: () => undefined,
    ensureCustomer: async () => 'cus_1',
    providerIdFor: async (_user: string, id: string) =>
      id === '11111111-6868-4868-8868-686868686868' ? 'pm_saved' : null,
  };
  service = new ConsumablePurchaseService(
    catalog as never,
    billing as never,
    ledger as never,
    ledger as never,
    wallet as never,
    stripe,
  );
  handler = new PaymentIntentWebhookHandler(
    ledger as never,
    service,
    {} as never,
    {} as never,
    { announce: async () => undefined } as never,
    // P86b: the ticket announcer, never reached by a consumable row.
    { announce: async () => undefined } as never,
    // P91b: the API invoice announcer — it ignores every row that is not an API invoice.
    { announce: async () => undefined } as never,
    // TASK-092b: the lifetime fulfiller; it ignores every row that is not a lifetime sale.
    { fulfil: async () => null, isLifetimeSale: async () => false } as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
});

describe('the purchase', () => {
  it('records the charge pending before Stripe, cites the intent, and credits nothing yet', async () => {
    const result = await service.purchase({
      userId: ALICE,
      request: { sku: 'superswipe-5' },
      region: 'GB',
      idempotencyKey: 'consumable:abc',
    });
    const row = ledger.rows.get(result.transactionId);
    expect(row).toMatchObject({
      status: 'pending',
      amount: 399,
      currency: 'GBP',
      providerRef: expect.stringMatching(/^pi_/u) as unknown,
    });
    expect(row?.metadata).toMatchObject({ kind: 'superswipe', quantity: '5', expiry_days: '30' });
    expect(result).toMatchObject({ status: 'pending', sku: { amount: 399, currency: 'GBP' } });
    expect(result.clientSecret).toMatch(/_secret_test$/u);
    expect(wallet.credits).toEqual([]);
    expect(stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args).toMatchObject({
      idempotencyKey: 'consumable:abc',
      metadata: { jeiger_transaction_id: result.transactionId },
    });
  });

  it('quotes the global price where no country row applies, and refuses where none does', async () => {
    const elsewhere = await service.purchase({
      userId: ALICE,
      request: { sku: 'superswipe-5' },
      region: 'FR',
    });
    expect(elsewhere.sku).toMatchObject({ amount: 499, currency: 'USD' });

    skus = [{ ...SKU, prices: [{ country: 'GB', currency: 'GBP', amount: 399 }] }];
    const refused = await service
      .purchase({ userId: ALICE, request: { sku: 'superswipe-5' }, region: 'FR' })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PurchaseRejectedError);
    expect((refused as PurchaseRejectedError).reason).toBe('not_sold_here');
  });

  it('refuses a pack that is off sale, and a payment method that is not the payer’s', async () => {
    skus = [{ ...SKU, active: false }];
    await expect(
      service.purchase({ userId: ALICE, request: { sku: 'superswipe-5' } }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    skus = [SKU];
    await expect(
      service.purchase({
        userId: ALICE,
        request: { sku: 'superswipe-5', paymentMethodId: '22222222-6868-4868-8868-686868686868' },
      }),
    ).rejects.toMatchObject({ reason: 'unknown_method' });
  });

  it('marks the row failed when Stripe refuses, and maps a decline to 400 with its code', async () => {
    stripe.declineNext();
    const error = await service
      .purchase({ userId: ALICE, request: { sku: 'superswipe-5' } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StripeCallError);
    expect([...ledger.rows.values()][0]?.status).toBe('failed');
    const mapped = mapPurchaseError(error) as {
      getStatus: () => number;
      getResponse: () => unknown;
    };
    expect(mapped.getStatus()).toBe(400);
    expect(mapped.getResponse()).toMatchObject({
      reason: 'card_declined',
      declineCode: 'generic_decline',
    });
  });
});

describe('credits arrive when the money has, once', () => {
  it('credits on payment_intent.succeeded, and a redelivery credits nothing more', async () => {
    const result = await service.purchase({ userId: ALICE, request: { sku: 'superswipe-5' } });
    const intentId = ledger.rows.get(result.transactionId)?.providerRef ?? '';

    const event = {
      data: { object: { id: intentId, metadata: { jeiger_transaction_id: result.transactionId } } },
    };
    await handler.handle('payment_intent.succeeded', event);
    await handler.handle('payment_intent.succeeded', event);

    expect(ledger.rows.get(result.transactionId)?.status).toBe('succeeded');
    expect(wallet.credits).toHaveLength(1);
    expect(wallet.credits[0]).toMatchObject({ quantity: 5 });
    // Thirty days from when the money arrived, as the SKU said at checkout.
    expect(wallet.credits[0]?.expiresAt).not.toBeNull();
  });

  it('claims the row by metadata when the webhook beats the checkout to citing the intent', async () => {
    const pending = await ledger.recordPriced({
      amount: 399,
      currency: 'GBP',
      status: 'pending',
      payerId: ALICE,
      metadata: { kind: 'note', quantity: '3', sku_id: SKU.id, expiry_days: '' },
    });
    await handler.handle('payment_intent.succeeded', {
      data: { object: { id: 'pi_race', metadata: { jeiger_transaction_id: pending.id } } },
    });
    expect(ledger.rows.get(pending.id)).toMatchObject({
      providerRef: 'pi_race',
      status: 'succeeded',
    });
    expect(wallet.credits).toEqual([
      {
        transactionId: pending.id,
        quantity: 3,
        expiresAt: null,
        kind: 'note',
        skuId: SKU.id,
        userId: ALICE,
      },
    ]);
  });

  it('credits nothing for a failed or foreign intent', async () => {
    const result = await service.purchase({ userId: ALICE, request: { sku: 'superswipe-5' } });
    const intentId = ledger.rows.get(result.transactionId)?.providerRef ?? '';
    await handler.handle('payment_intent.payment_failed', { data: { object: { id: intentId } } });
    await handler.handle('payment_intent.succeeded', { data: { object: { id: 'pi_nobody' } } });
    expect(wallet.credits).toEqual([]);
    expect(await service.fulfil(result.transactionId)).toBe(false);
  });
});
