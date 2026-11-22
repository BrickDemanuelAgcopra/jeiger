/**
 * P103b · `DONATION_BILLING` — how `modules/rsvp` takes a gift through
 * commerce, and how commerce tells it a payment settled, failed or was disputed
 * (ADR-151 §3).
 */

import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { DonationBillingRejectedError } from '../../../src/modules/commerce/donations/donation-billing.port.js';
import {
  DONATION_INTENT_KEY,
  DonationBillingService,
} from '../../../src/modules/commerce/donations/donation-billing.service.js';
import { DonationPaymentAnnouncer } from '../../../src/modules/commerce/donations/donation-payment.announcer.js';
import { RefundRejectedError } from '../../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FakeStripeGateway } from './support/commerce-fakes.js';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '33333333-0000-4000-8000-000000000001',
    type: 'donation',
    status: 'pending',
    providerRef: 'pi_1',
    ...overrides,
  } as Transaction;
}

const REQUEST = {
  payerUserId: 'donor',
  payeeUserId: 'organizer',
  amount: 2_100,
  feeAmount: 100,
  feeScheduleId: 'fee-row',
  currency: 'CAD' as const,
  region: 'CA',
  reference: 'donation-1',
  idempotencyKey: 'donation:donation-1',
  metadata: { event_id: 'event-1', campaign_id: 'campaign-1' },
};

function donationService(
  stripe: FakeStripeGateway,
  options: { frozen?: boolean; refund?: (input: unknown) => Promise<unknown> } = {},
) {
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    record: async (entry: Record<string, unknown>) => {
      recorded.push(entry);
      return transaction({ id: `tx-${String(recorded.length)}` });
    },
    attachProviderRef: async () => null,
    advance: async () => null,
  };
  const billing = {
    assertNotFrozen: async () => {
      if (options.frozen === true) throw new Error('frozen');
    },
    ensureCustomer: async () => 'cus_1',
    defaultMethodProviderId: async () => 'pm_saved',
    providerIdFor: async () => null,
  };
  const refunds: unknown[] = [];
  const service = new DonationBillingService(
    billing as never,
    ledger as never,
    {
      refund:
        options.refund ??
        (async (input: unknown) => {
          refunds.push(input);
          return { id: 'refund-tx', amount: (input as { amount: number }).amount };
        }),
    } as never,
    stripe,
  );
  return { service, recorded, refunds };
}

describe('DonationBillingService', () => {
  it('records a donation on donation_fee with the organizer as payee, before Stripe', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = donationService(stripe);
    const result = await service.checkout(REQUEST);
    expect(result.transactionId).toBe('tx-1');
    expect(recorded[0]).toMatchObject({
      type: 'donation',
      stream: 'donation_fee',
      payerId: 'donor',
      payeeId: 'organizer',
      amount: 2_100,
      feeAmount: 100,
      feeScheduleId: 'fee-row',
      surface: 'checkout',
      status: 'pending',
      metadata: { donation_id: 'donation-1', confirm: 'on_session', campaign_id: 'campaign-1' },
    });
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({
      idempotencyKey: 'donation:donation-1',
      metadata: { [DONATION_INTENT_KEY]: 'donation-1', jeiger_transaction_id: 'tx-1' },
    });
  });

  it('never confirms on a saved card: the donor enters one on the page', async () => {
    const stripe = new FakeStripeGateway();
    await donationService(stripe).service.checkout(REQUEST);
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).not.toHaveProperty('paymentMethodId');
    expect(intent?.args).not.toHaveProperty('offSession');
  });

  it('refuses a frozen account before recording anything', async () => {
    const { service, recorded } = donationService(new FakeStripeGateway(), { frozen: true });
    await expect(service.checkout(REQUEST)).rejects.toMatchObject({
      name: 'DonationBillingRejectedError',
      reason: 'payments_frozen',
    });
    expect(recorded).toEqual([]);
  });

  it('refunds Stripe-first through RefundService, outside the self-service window, once per amount', async () => {
    const { service, refunds } = donationService(new FakeStripeGateway());
    const outcome = await service.refund('tx-9', 2_100, null);
    expect(outcome).toEqual({ refundTransactionId: 'refund-tx', amount: 2_100 });
    expect(refunds[0]).toMatchObject({
      transactionId: 'tx-9',
      actorId: null,
      amount: 2_100,
      enforceWindow: false,
      surface: 'system',
      idempotencyKey: 'donation-refund:tx-9:2100',
    });
  });

  it('answers a refusal from RefundService as not_refundable', async () => {
    const { service } = donationService(new FakeStripeGateway(), {
      refund: async () => {
        throw new RefundRejectedError('too_large', 'Only 0 is refundable.');
      },
    });
    await expect(service.refund('tx-9', 1, 'organizer')).rejects.toBeInstanceOf(
      DonationBillingRejectedError,
    );
  });
});

function announcer() {
  const published: DomainEventEnvelope[] = [];
  const bus = {
    publish: async (event: DomainEventEnvelope) => {
      published.push(event);
    },
  };
  return { announcer: new DonationPaymentAnnouncer(bus as never), published };
}

function handlerWith(
  donations: DonationPaymentAnnouncer,
  ledger: Record<string, unknown>,
): PaymentIntentWebhookHandler {
  const quiet = { announce: async () => undefined };
  return new PaymentIntentWebhookHandler(
    ledger as never,
    { fulfil: async () => false } as never,
    {} as never,
    {} as never,
    quiet as never,
    quiet as never,
    quiet as never,
    { fulfil: async () => null, isLifetimeSale: async () => false } as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    quiet as never,
    donations,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
}

describe('donation.payment.updated', () => {
  it('speaks for donation rows only, with the transaction id and the status', async () => {
    const { announcer: donations, published } = announcer();
    await donations.announce(transaction({ type: 'dues' }), 'succeeded');
    expect(published).toEqual([]);
    await donations.announce(transaction(), 'succeeded');
    expect(published).toEqual([
      expect.objectContaining({
        name: 'donation.payment.updated',
        subject: { type: 'transaction', id: transaction().id },
        payload: { transactionId: transaction().id, status: 'succeeded' },
      }),
    ]);
  });

  it('is announced by the payment_intent handler on success, failure and cancellation', async () => {
    const { announcer: donations, published } = announcer();
    const handler = handlerWith(donations, {
      findByProviderRef: async () => transaction(),
      advance: async () => null,
    });
    const intent = { id: 'pi_1', metadata: {} };
    await handler.handle('payment_intent.succeeded', { data: { object: intent } });
    await handler.handle('payment_intent.payment_failed', { data: { object: intent } });
    await handler.handle('payment_intent.canceled', { data: { object: intent } });
    expect(published.map((event) => (event.payload as { status: string }).status)).toEqual([
      'succeeded',
      'failed',
      'cancelled',
    ]);
  });

  it('claims a donation row a fast webhook reached before the intent was cited', async () => {
    const { announcer: donations, published } = announcer();
    const attached: string[] = [];
    const handler = handlerWith(donations, {
      findByProviderRef: async () => null,
      findById: async () => transaction({ providerRef: null }),
      attachProviderRef: async (id: string, ref: string) => {
        attached.push(`${id}:${ref}`);
        return transaction({ providerRef: ref });
      },
      advance: async () => null,
    });
    const intent = { id: 'pi_9', metadata: { jeiger_transaction_id: transaction().id } };
    await handler.handle('payment_intent.succeeded', { data: { object: intent } });
    expect(attached).toEqual([`${transaction().id}:pi_9`]);
    expect(published).toHaveLength(1);
  });
});
