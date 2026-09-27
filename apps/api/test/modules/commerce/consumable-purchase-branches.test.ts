/**
 * `ConsumablePurchaseService` — the intent outcomes and the credit terms
 * `consumable-purchase.test.ts` does not reach (P68 · `PAY-2`).
 *
 * A synchronous success credits at once, 3-D Secure and a cancelled intent
 * move the row without crediting, and `fulfil` credits only from terms the
 * checkout wrote itself — a pack that never expires has an empty
 * `expiry_days` and credits a lot with no expiry; a row with unusable terms
 * credits nothing.
 */

import { describe, expect, it, vi } from 'vitest';
import type { ConsumableSku, Transaction } from '@jeiger/contracts';

import { ConsumablePurchaseService } from '../../../src/modules/commerce/wallet/consumable-purchase.service.js';
import { ALICE, FakeStripeGateway } from './support/commerce-fakes.js';

const NOW = new Date('2026-09-14T00:00:00.000Z');

const sku = {
  id: 'sku-1',
  code: 'note_3',
  kind: 'note',
  quantity: 3,
  expiryDays: null,
  boost: null,
  active: true,
  storeProducts: {},
  prices: [{ country: null, currency: 'GBP', amount: 299 }],
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
} as ConsumableSku;

function build(
  options: {
    transaction?: Partial<Transaction> | null;
    terms?: Record<string, string> | null;
  } = {},
) {
  const stripe = new FakeStripeGateway();
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    recordPriced: vi.fn(async (entry: Record<string, unknown>) => {
      recorded.push(entry);
      return { id: 'txn-1' };
    }),
    attachProviderRef: vi.fn(async () => null),
    advance: vi.fn(async () => null),
    findById: vi.fn(async () =>
      options.transaction === undefined
        ? ({ id: 'txn-1', type: 'consumable', status: 'succeeded', payerId: ALICE } as Transaction)
        : (options.transaction as Transaction | null),
    ),
  };
  const ledgerStore = {
    metadataOf: vi.fn(async () =>
      options.terms === undefined
        ? { sku_id: 'sku-1', kind: 'note', quantity: '3', expiry_days: '' }
        : options.terms,
    ),
  };
  const wallet = { creditPurchase: vi.fn(async () => true) };
  const service = new ConsumablePurchaseService(
    { activeByCode: async () => sku } as never,
    {
      assertNotFrozen: async () => undefined,
      assertConfigured: () => undefined,
      ensureCustomer: async () => 'cus_1',
      providerIdFor: async () => 'pm_saved',
    } as never,
    ledger as never,
    ledgerStore as never,
    wallet as never,
    stripe,
  );
  return { service, stripe, ledger, wallet, recorded };
}

describe('purchase: what the intent answered', () => {
  it('credits a synchronous success at once, and records a never-expiring pack with an empty expiry', async () => {
    const { service, stripe, ledger, wallet, recorded } = build();
    stripe.createPaymentIntent = async () => ({
      id: 'pi_1',
      status: 'succeeded',
      clientSecret: 's',
      amount: 299,
    });

    const result = await service.purchase({
      userId: ALICE,
      request: { sku: 'note_3', paymentMethodId: 'method-1' },
      idempotencyKey: 'consumable:k',
    });

    expect(result).toMatchObject({ status: 'succeeded', transactionId: 'txn-1' });
    expect(recorded[0]?.['metadata']).toMatchObject({ expiry_days: '' });
    expect(recorded[0]).not.toHaveProperty('region');
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'succeeded');
    expect(wallet.creditPurchase).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'note', quantity: 3, expiresAt: null, skuId: 'sku-1' }),
      expect.any(Date),
    );
  });

  it.each([
    ['requires_action', 'requires_action', 'requires_action'],
    ['canceled', 'cancelled', 'cancelled'],
  ])('moves an intent that is %s to %s without crediting', async (intentStatus, status, row) => {
    const { service, stripe, ledger, wallet } = build();
    stripe.createPaymentIntent = async () => ({
      id: 'pi_2',
      status: intentStatus,
      clientSecret: 's',
      amount: 299,
    });

    const result = await service.purchase({
      userId: ALICE,
      request: { sku: 'note_3', paymentMethodId: null },
      region: 'GB',
    });

    expect(result.status).toBe(status);
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', row);
    expect(wallet.creditPurchase).not.toHaveBeenCalled();
  });
});

describe('fulfil: the terms it credits from', () => {
  it('credits nothing for a row that is not a paid consumable', async () => {
    for (const transaction of [
      null,
      { id: 'txn-1', type: 'gift', status: 'succeeded', payerId: ALICE },
      { id: 'txn-1', type: 'consumable', status: 'pending', payerId: ALICE },
      { id: 'txn-1', type: 'consumable', status: 'succeeded', payerId: null },
    ]) {
      const { service, wallet } = build({
        transaction: transaction as Partial<Transaction> | null,
      });
      // oxlint-disable-next-line no-await-in-loop -- independent services
      expect(await service.fulfil('txn-1', NOW)).toBe(false);
      expect(wallet.creditPurchase).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['no terms at all', null],
    ['an unknown kind', { sku_id: 'sku-1', kind: 'coins', quantity: '3' }],
    ['a quantity that is not a positive integer', { sku_id: 'sku-1', kind: 'note', quantity: '0' }],
    ['no SKU id', { kind: 'note', quantity: '3' }],
  ])('credits nothing from %s', async (_label, terms) => {
    const { service, wallet } = build({ terms });

    expect(await service.fulfil('txn-1', NOW)).toBe(false);
    expect(wallet.creditPurchase).not.toHaveBeenCalled();
  });

  it('dates the lot from the expiry the pack was sold with', async () => {
    const { service, wallet } = build({
      terms: { sku_id: 'sku-1', kind: 'note', quantity: '3', expiry_days: '30' },
    });

    await service.fulfil('txn-1', NOW);

    expect(wallet.creditPurchase).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: new Date(NOW.getTime() + 30 * 86_400_000) }),
      NOW,
    );
  });

  it('reports a credit already made as false', async () => {
    const { service, wallet } = build();
    wallet.creditPurchase.mockResolvedValue(false);

    expect(await service.fulfil('txn-1', NOW)).toBe(false);
  });
});
