/**
 * P91b · `API_BILLING` — how the public API is charged through commerce, and
 * how commerce tells it a payment settled (ADR-119 §3).
 */

import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { ApiBillingRejectedError } from '../../../src/modules/commerce/api-billing/api-billing.port.js';
import {
  API_INVOICE_INTENT_KEY,
  ApiBillingService,
} from '../../../src/modules/commerce/api-billing/api-billing.service.js';
import { ApiPaymentAnnouncer } from '../../../src/modules/commerce/api-billing/api-payment.announcer.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FakeStripeGateway } from './support/commerce-fakes.js';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '11111111-0000-4000-8000-000000000001',
    type: 'api_overage',
    status: 'pending',
    providerRef: 'pi_1',
    ...overrides,
  } as Transaction;
}

function billingService(stripe: FakeStripeGateway, rows: Transaction[] = []) {
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    record: async (entry: Record<string, unknown>) => {
      recorded.push(entry);
      return transaction({ id: `tx-${String(recorded.length)}` });
    },
    attachProviderRef: async () => null,
    advance: async () => null,
    findById: async (id: string) => rows.find((row) => row.id === id) ?? null,
  };
  const billing = {
    assertNotFrozen: async () => undefined,
    ensureCustomer: async () => 'cus_1',
    defaultMethodProviderId: async () => 'pm_saved',
    providerIdFor: async () => null,
    profileFor: async (userId: string) => ({ country: userId === 'payer' ? 'GB' : null }),
  };
  const refunds: unknown[] = [];
  const service = new ApiBillingService(
    billing as never,
    ledger as never,
    { refund: async (input: unknown) => refunds.push(input) } as never,
    stripe,
  );
  return { service, recorded, refunds };
}

describe('ApiBillingService', () => {
  it('records one api_overage row on stream api_overage, all of it the platform’s, and names the invoice on the intent', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = billingService(stripe);
    const outcome = await service.chargeSaved({
      payerUserId: 'payer',
      businessId: 'business',
      amount: 2_504,
      currency: 'USD',
      region: 'US',
      reference: 'invoice-1',
      idempotencyKey: 'api-invoice:invoice-1:1',
      metadata: { month: '2026-08' },
    });
    expect(outcome.status).toBe('succeeded');
    expect(recorded[0]).toMatchObject({
      type: 'api_overage',
      stream: 'api_overage',
      amount: 2_504,
      feeAmount: 2_504,
      surface: 'system',
      status: 'pending',
      metadata: {
        api_invoice: 'invoice-1',
        business_id: 'business',
        confirm: 'off_session',
        month: '2026-08',
      },
    });
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({
      offSession: true,
      idempotencyKey: 'api-invoice:invoice-1:1',
      metadata: { [API_INVOICE_INTENT_KEY]: 'invoice-1', jeiger_transaction_id: 'tx-1' },
    });
  });

  it('attributes a charge with no region to the payer’s billing country — a network’s (P100h)', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = billingService(stripe);
    const charge = {
      businessId: null,
      amount: 1_002,
      currency: 'USD' as const,
      region: null,
      reference: 'invoice-n',
      idempotencyKey: 'api-invoice:invoice-n:1',
      metadata: { network_id: 'network' },
    };
    await service.chargeSaved({ ...charge, payerUserId: 'payer' });
    expect(recorded[0]).toMatchObject({ region: 'GB', metadata: { network_id: 'network' } });
    expect(recorded[0]?.['metadata']).not.toHaveProperty('business_id');
    // A payer with no country leaves the gap the ledger counts, never an invented region.
    await service.chargeSaved({ ...charge, payerUserId: 'nowhere' });
    expect(recorded[1]).not.toHaveProperty('region');
    // A business's region is its own and is never replaced.
    await service.chargeSaved({ ...charge, payerUserId: 'payer', region: 'US' });
    expect(recorded[2]).toMatchObject({ region: 'US' });
  });

  it('answers a decline as an outcome, never an exception', async () => {
    const stripe = new FakeStripeGateway().declineNextWith('card_declined');
    const { service } = billingService(stripe);
    const outcome = await service.chargeSaved({
      payerUserId: 'payer',
      businessId: 'business',
      amount: 10,
      currency: 'USD',
      region: null,
      reference: 'invoice-1',
      idempotencyKey: 'k',
    });
    expect(outcome).toMatchObject({ status: 'failed', code: 'card_declined' });
  });

  it('refuses an on-session payment where this deployment cannot take one', async () => {
    const stripe = new FakeStripeGateway();
    stripe.configured = false;
    const { service } = billingService(stripe);
    await expect(
      service.checkout({
        payerUserId: 'payer',
        businessId: 'business',
        amount: 10,
        currency: 'USD',
        region: null,
        reference: 'invoice-1',
      }),
    ).rejects.toBeInstanceOf(ApiBillingRejectedError);
  });

  it('reads only its own rows’ status', async () => {
    const rows = [
      transaction({ id: 'api', status: 'succeeded' }),
      transaction({ id: 'ads', type: 'ad_spend', status: 'succeeded' }),
    ];
    const { service } = billingService(new FakeStripeGateway(), rows);
    expect(await service.statusOf('api')).toBe('succeeded');
    expect(await service.statusOf('ads')).toBeNull();
    expect(await service.statusOf('none')).toBeNull();
  });

  it('refunds a duplicate payment in full, keyed on the transaction', async () => {
    const { service, refunds } = billingService(new FakeStripeGateway());
    await service.refund('tx-dup');
    expect(refunds).toEqual([
      expect.objectContaining({
        transactionId: 'tx-dup',
        reason: 'duplicate',
        idempotencyKey: 'api-invoice-refund:tx-dup',
      }),
    ]);
  });
});

function announcer() {
  const published: Partial<DomainEventEnvelope>[] = [];
  return {
    published,
    announcer: new ApiPaymentAnnouncer({
      publish: async (event: Partial<DomainEventEnvelope>) => {
        published.push(event);
      },
    } as never),
  };
}

describe('api.payment.updated', () => {
  it('is announced for an API invoice payment with the invoice id, and for nothing else', async () => {
    const { announcer: api, published } = announcer();
    await api.announce(transaction(), 'succeeded', 'invoice-1');
    await api.announce(transaction({ type: 'ad_spend' }), 'succeeded', 'invoice-1');
    await api.announce(transaction(), 'succeeded', null);
    expect(published).toEqual([
      expect.objectContaining({
        name: 'api.payment.updated',
        payload: { transactionId: transaction().id, status: 'succeeded', reference: 'invoice-1' },
      }),
    ]);
  });

  it('keeps an on-session API payment open through a declined card, as the ads rows are', async () => {
    const advances: unknown[] = [];
    const { announcer: api, published } = announcer();
    const handler = new PaymentIntentWebhookHandler(
      {
        findByProviderRef: async () => transaction(),
        advance: async (...args: unknown[]) => {
          advances.push(args);
        },
      } as never,
      { fulfil: async () => false } as never,
      {} as never,
      {} as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      api,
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
    const intent = { id: 'pi_1', metadata: { [API_INVOICE_INTENT_KEY]: 'invoice-1' } };
    await handler.handle('payment_intent.payment_failed', { data: { object: intent } });
    expect(advances).toEqual([]);
    expect(published).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ status: 'failed' }) }),
    ]);

    await handler.handle('payment_intent.succeeded', { data: { object: intent } });
    expect(advances).toEqual([[transaction().id, 'succeeded']]);
    expect(published.at(-1)).toMatchObject({
      payload: { status: 'succeeded', reference: 'invoice-1' },
    });
  });
});
