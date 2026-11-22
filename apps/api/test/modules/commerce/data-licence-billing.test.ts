/**
 * TASK-106j · `DATA_LICENCE_BILLING` — how a data licence invoice is charged
 * through commerce, and how commerce tells data licensing a payment settled
 * (ADR-168 §3).
 */

import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { DataLicenceBillingRejectedError } from '../../../src/modules/commerce/data-licence-billing/data-licence-billing.port.js';
import {
  DATA_LICENCE_INVOICE_INTENT_KEY,
  DataLicenceBillingService,
} from '../../../src/modules/commerce/data-licence-billing/data-licence-billing.service.js';
import { DataLicencePaymentAnnouncer } from '../../../src/modules/commerce/data-licence-billing/data-licence-payment.announcer.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FakeStripeGateway } from './support/commerce-fakes.js';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '11111111-0000-4000-8000-000000000106',
    type: 'data_licence',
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
  };
  const refunds: Record<string, unknown>[] = [];
  const service = new DataLicenceBillingService(
    billing as never,
    ledger as never,
    { refund: async (input: Record<string, unknown>) => refunds.push(input) } as never,
    stripe,
  );
  return { service, recorded, refunds };
}

const INVOICE = {
  payerUserId: 'payer',
  businessId: 'business',
  amount: 40_000,
  currency: 'CAD' as const,
  region: 'CA',
  reference: 'invoice-1',
  idempotencyKey: 'data-licence-invoice:invoice-1:1',
  metadata: { licence_id: 'licence-1', period: '2026-10' },
};

describe('DataLicenceBillingService', () => {
  it('records one data_licence row on the data_licence stream, all of it the platform’s', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = billingService(stripe);
    expect((await service.chargeSaved(INVOICE)).status).toBe('succeeded');
    expect(recorded[0]).toMatchObject({
      type: 'data_licence',
      stream: 'data_licence',
      amount: 40_000,
      feeAmount: 40_000,
      region: 'CA',
      status: 'pending',
      metadata: { data_licence_invoice: 'invoice-1', licence_id: 'licence-1', period: '2026-10' },
    });
    // The negotiated price cites no fee row and pays nobody else.
    expect(recorded[0]).not.toHaveProperty('feeScheduleId');
    expect(recorded[0]).not.toHaveProperty('payeeId');
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({
      offSession: true,
      idempotencyKey: 'data-licence-invoice:invoice-1:1',
      metadata: { [DATA_LICENCE_INVOICE_INTENT_KEY]: 'invoice-1' },
    });
  });

  it('answers a decline as an outcome, never an exception', async () => {
    const { service } = billingService(new FakeStripeGateway().declineNextWith('card_declined'));
    expect(await service.chargeSaved(INVOICE)).toMatchObject({
      status: 'failed',
      code: 'card_declined',
    });
  });

  it('refuses a checkout it cannot charge in its own words', async () => {
    const stripe = new FakeStripeGateway();
    stripe.configured = false;
    const { service } = billingService(stripe);
    await expect(service.checkout(INVOICE)).rejects.toBeInstanceOf(DataLicenceBillingRejectedError);
  });

  it('refunds keyed by the transaction, and reads only its own rows’ status', async () => {
    const rows = [
      transaction({ id: 'mine', status: 'succeeded' }),
      transaction({ id: 'theirs', type: 'partner_statement', status: 'succeeded' }),
    ];
    const { service, refunds } = billingService(new FakeStripeGateway(), rows);
    await service.refund('mine');
    expect(refunds[0]).toMatchObject({
      transactionId: 'mine',
      enforceWindow: false,
      idempotencyKey: 'data-licence-refund:mine',
    });
    expect(await service.statusOf('mine')).toBe('succeeded');
    expect(await service.statusOf('theirs')).toBeNull();
    expect(await service.statusOf('nothing')).toBeNull();
  });
});

function handlerWith(row: Transaction, published: DomainEventEnvelope[], advances: unknown[][]) {
  const events = {
    publish: async (event: DomainEventEnvelope) => {
      published.push(event);
      return { envelope: event, streamId: '1-0' };
    },
  };
  const quiet = { announce: async () => undefined };
  return new PaymentIntentWebhookHandler(
    {
      findByProviderRef: async () => row,
      advance: async (...args: unknown[]) => {
        advances.push(args);
      },
    } as never,
    { fulfil: async () => false } as never,
    {} as never,
    {} as never,
    quiet as never,
    quiet as never,
    quiet as never,
    { fulfil: async () => null, isLifetimeSale: async () => false } as never,
    { fulfil: async () => false, reconcile: async () => 0 } as never,
    quiet as never,
    quiet as never,
    quiet as never,
    new DataLicencePaymentAnnouncer(events as never),
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
}

describe('data_licence.payment.updated', () => {
  const intent = { id: 'pi_1', metadata: { [DATA_LICENCE_INVOICE_INTENT_KEY]: 'invoice-1' } };

  it('announces a success with the invoice it was for', async () => {
    const published: DomainEventEnvelope[] = [];
    const advances: unknown[][] = [];
    await handlerWith(transaction(), published, advances).handle('payment_intent.succeeded', {
      data: { object: intent },
    });
    expect(advances).toEqual([['11111111-0000-4000-8000-000000000106', 'succeeded']]);
    expect(published).toEqual([
      expect.objectContaining({
        name: 'data_licence.payment.updated',
        payload: {
          transactionId: '11111111-0000-4000-8000-000000000106',
          status: 'succeeded',
          reference: 'invoice-1',
        },
      }),
    ]);
  });

  it('keeps a by-hand attempt open through a declined card, and says so', async () => {
    const published: DomainEventEnvelope[] = [];
    const advances: unknown[][] = [];
    await handlerWith(transaction(), published, advances).handle('payment_intent.payment_failed', {
      data: { object: intent },
    });
    expect(advances).toEqual([]);
    expect(published.map((event) => (event.payload as { status: string }).status)).toEqual([
      'failed',
    ]);
  });

  it('announces nothing for another seller’s row', async () => {
    const published: DomainEventEnvelope[] = [];
    await handlerWith(transaction({ type: 'ad_spend' }), published, []).handle(
      'payment_intent.succeeded',
      { data: { object: intent } },
    );
    expect(published).toEqual([]);
  });
});
