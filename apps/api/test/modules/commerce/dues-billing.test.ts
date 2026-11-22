/**
 * P103a · `DUES_BILLING` — how `modules/rsvp` collects membership dues through
 * commerce, and how commerce tells it a payment settled (ADR-150 §3).
 */

import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { DuesBillingRejectedError } from '../../../src/modules/commerce/dues/dues-billing.port.js';
import {
  DUES_CHARGE_INTENT_KEY,
  DuesBillingService,
} from '../../../src/modules/commerce/dues/dues-billing.service.js';
import { DuesPaymentAnnouncer } from '../../../src/modules/commerce/dues/dues-payment.announcer.js';
import { RefundRejectedError } from '../../../src/modules/commerce/refunds/refund.service.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FakeStripeGateway } from './support/commerce-fakes.js';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '22222222-0000-4000-8000-000000000001',
    type: 'dues',
    status: 'pending',
    providerRef: 'pi_1',
    ...overrides,
  } as Transaction;
}

const REQUEST = {
  payerUserId: 'member',
  payeeUserId: 'organizer',
  amount: 1_040,
  feeAmount: 40,
  feeScheduleId: 'fee-row',
  currency: 'CAD' as const,
  region: 'CA',
  reference: 'charge-1',
  idempotencyKey: 'dues-charge:charge-1:1',
  metadata: { group_id: 'group-1', dues_id: 'dues-1' },
};

function duesService(
  stripe: FakeStripeGateway,
  options: { defaultMethod?: string | null; refund?: (input: unknown) => Promise<unknown> } = {},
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
    assertNotFrozen: async () => undefined,
    ensureCustomer: async () => 'cus_1',
    defaultMethodProviderId: async () =>
      options.defaultMethod === undefined ? 'pm_saved' : options.defaultMethod,
    providerIdFor: async () => null,
  };
  const refunds: unknown[] = [];
  const service = new DuesBillingService(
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

describe('DuesBillingService', () => {
  it('records a dues row on dues_fee with the organizer as payee and only the fee as JEIGER’s', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = duesService(stripe);
    const outcome = await service.chargeSaved(REQUEST);
    expect(outcome).toEqual({ status: 'succeeded', transactionId: 'tx-1' });
    expect(recorded[0]).toMatchObject({
      type: 'dues',
      stream: 'dues_fee',
      payerId: 'member',
      payeeId: 'organizer',
      amount: 1_040,
      feeAmount: 40,
      feeScheduleId: 'fee-row',
      surface: 'system',
      region: 'CA',
      status: 'pending',
      metadata: { dues_charge_id: 'charge-1', confirm: 'off_session', group_id: 'group-1' },
    });
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({
      offSession: true,
      paymentMethodId: 'pm_saved',
      idempotencyKey: 'dues-charge:charge-1:1',
      metadata: { [DUES_CHARGE_INTENT_KEY]: 'charge-1', jeiger_transaction_id: 'tx-1' },
    });
  });

  it('answers a decline as an outcome, and no card as no_method, never an exception', async () => {
    const declined = await duesService(
      new FakeStripeGateway().declineNextWith('card_declined'),
    ).service.chargeSaved(REQUEST);
    expect(declined).toMatchObject({ status: 'failed', code: 'card_declined' });
    const noCard = await duesService(new FakeStripeGateway(), {
      defaultMethod: null,
    }).service.chargeSaved(REQUEST);
    expect(noCard).toEqual({ status: 'no_method', transactionId: null });
  });

  it('confirms an on-session payment on the default card, on the checkout surface', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = duesService(stripe);
    const result = await service.checkout(REQUEST);
    expect(result.transactionId).toBe('tx-1');
    expect(recorded[0]).toMatchObject({ surface: 'checkout', payeeId: 'organizer', feeAmount: 40 });
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({ paymentMethodId: 'pm_saved' });
    expect(intent?.args).not.toHaveProperty('offSession');
  });

  it('refuses an on-session payment with no saved card before recording anything', async () => {
    const { service, recorded } = duesService(new FakeStripeGateway(), { defaultMethod: null });
    await expect(service.checkout(REQUEST)).rejects.toMatchObject({
      name: 'DuesBillingRejectedError',
      reason: 'no_method',
    });
    expect(recorded).toEqual([]);
  });

  it('refunds Stripe-first through RefundService, outside the self-service window, once per amount', async () => {
    const { service, refunds } = duesService(new FakeStripeGateway());
    const outcome = await service.refund('tx-9', 1_040, 'organizer');
    expect(outcome).toEqual({ refundTransactionId: 'refund-tx', amount: 1_040 });
    expect(refunds[0]).toMatchObject({
      transactionId: 'tx-9',
      actorId: 'organizer',
      amount: 1_040,
      enforceWindow: false,
      surface: 'dashboard',
      idempotencyKey: 'dues-refund:tx-9:1040',
    });
  });

  it('answers a refusal from RefundService as not_refundable', async () => {
    const { service } = duesService(new FakeStripeGateway(), {
      refund: async () => {
        throw new RefundRejectedError('too_large', 'Only 0 is refundable.');
      },
    });
    await expect(service.refund('tx-9', 1, null)).rejects.toBeInstanceOf(DuesBillingRejectedError);
    await expect(service.refund('tx-9', 1, null)).rejects.toMatchObject({
      reason: 'not_refundable',
    });
  });
});

function announcer() {
  const published: DomainEventEnvelope[] = [];
  const bus = {
    publish: async (event: DomainEventEnvelope) => {
      published.push(event);
    },
  };
  return { announcer: new DuesPaymentAnnouncer(bus as never), published };
}

describe('dues.payment.updated', () => {
  it('speaks for dues rows only, with the transaction id and the status', async () => {
    const { announcer: dues, published } = announcer();
    await dues.announce(transaction({ type: 'ticket' }), 'succeeded');
    expect(published).toEqual([]);
    await dues.announce(transaction(), 'succeeded');
    expect(published).toEqual([
      expect.objectContaining({
        name: 'dues.payment.updated',
        subject: { type: 'transaction', id: transaction().id },
        payload: { transactionId: transaction().id, status: 'succeeded' },
      }),
    ]);
  });

  it('is announced by the payment_intent handler on success and on failure', async () => {
    const { announcer: dues, published } = announcer();
    const quiet = { announce: async () => undefined };
    const handler = new PaymentIntentWebhookHandler(
      { findByProviderRef: async () => transaction(), advance: async () => null } as never,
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
      dues,
      // P103b: the donation announcer, which ignores every row that is not a donation.
      { announce: async () => undefined } as never,
      // P106b: the partner statement announcer, which ignores every row that is not a statement.
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
    );
    const intent = { id: 'pi_1', metadata: {} };
    await handler.handle('payment_intent.succeeded', { data: { object: intent } });
    await handler.handle('payment_intent.payment_failed', { data: { object: intent } });
    expect(published.map((event) => (event.payload as { status: string }).status)).toEqual([
      'succeeded',
      'failed',
    ]);
  });
});
