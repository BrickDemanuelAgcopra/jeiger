/**
 * P106b · `PARTNER_BILLING` — how a Certified Partner Program statement is
 * charged through commerce, and how commerce tells the partners module a
 * payment settled (ADR-163 §3).
 */

import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { PartnerBillingRejectedError } from '../../../src/modules/commerce/partner-billing/partner-billing.port.js';
import {
  PARTNER_STATEMENT_INTENT_KEY,
  PartnerBillingService,
} from '../../../src/modules/commerce/partner-billing/partner-billing.service.js';
import { PartnerPaymentAnnouncer } from '../../../src/modules/commerce/partner-billing/partner-payment.announcer.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { FakeStripeGateway } from './support/commerce-fakes.js';

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: '11111111-0000-4000-8000-000000000006',
    type: 'partner_statement',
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
  const refunds: unknown[] = [];
  const service = new PartnerBillingService(
    billing as never,
    ledger as never,
    { refund: async (input: unknown) => refunds.push(input) } as never,
    stripe,
  );
  return { service, recorded, refunds };
}

const STATEMENT = {
  payerUserId: 'payer',
  businessId: 'business',
  amount: 7_400,
  currency: 'CAD' as const,
  region: 'CA',
  reference: 'statement-1',
  feeScheduleId: 'membership-row',
  idempotencyKey: 'partner-statement:statement-1:1',
  metadata: { month: '2026-10', commission_minor: '2500' },
};

describe('PartnerBillingService', () => {
  it('records one partner_statement row on certified_membership, all of it the platform’s, citing the membership row', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = billingService(stripe);
    const outcome = await service.chargeSaved(STATEMENT);
    expect(outcome.status).toBe('succeeded');
    expect(recorded[0]).toMatchObject({
      type: 'partner_statement',
      stream: 'certified_membership',
      amount: 7_400,
      feeAmount: 7_400,
      // The cited row is how the ledger learns the program as the partner (P92a).
      feeScheduleId: 'membership-row',
      region: 'CA',
      surface: 'system',
      status: 'pending',
      metadata: {
        partner_statement: 'statement-1',
        business_id: 'business',
        confirm: 'off_session',
        month: '2026-10',
        commission_minor: '2500',
      },
    });
    // No payee: the platform's own sale.
    expect(recorded[0]).not.toHaveProperty('payeeId');
    const intent = stripe.calls.find((call) => call.method === 'createPaymentIntent');
    expect(intent?.args).toMatchObject({
      offSession: true,
      idempotencyKey: 'partner-statement:statement-1:1',
      metadata: { [PARTNER_STATEMENT_INTENT_KEY]: 'statement-1', jeiger_transaction_id: 'tx-1' },
    });
  });

  it('cites no fee row for a statement with no membership', async () => {
    const { service, recorded } = billingService(new FakeStripeGateway());
    await service.chargeSaved({ ...STATEMENT, feeScheduleId: null });
    expect(recorded[0]).not.toHaveProperty('feeScheduleId');
    expect(recorded[0]).toMatchObject({ feeAmount: 7_400 });
  });

  it('answers a decline as an outcome, never an exception', async () => {
    const stripe = new FakeStripeGateway().declineNextWith('card_declined');
    const { service } = billingService(stripe);
    expect(await service.chargeSaved(STATEMENT)).toMatchObject({
      status: 'failed',
      code: 'card_declined',
    });
  });

  it('answers the client secret on-session, keyed by the caller', async () => {
    const stripe = new FakeStripeGateway();
    const { service, recorded } = billingService(stripe);
    const { idempotencyKey: _unused, ...request } = STATEMENT;
    const result = await service.checkout({ ...request, idempotencyKey: 'partner-statement:s:2' });
    expect(result.clientSecret).toMatch(/_secret_test$/u);
    expect(recorded[0]).toMatchObject({
      surface: 'dashboard',
      metadata: { confirm: 'on_session' },
    });
    expect(stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args).toMatchObject({
      idempotencyKey: 'partner-statement:s:2',
    });
  });

  it('refuses an on-session payment where this deployment cannot take one, or with a card not the payer’s', async () => {
    const stripe = new FakeStripeGateway();
    stripe.configured = false;
    const { service } = billingService(stripe);
    const { idempotencyKey: _unused, ...request } = STATEMENT;
    await expect(service.checkout(request)).rejects.toMatchObject({ reason: 'not_configured' });

    const { service: configured } = billingService(new FakeStripeGateway());
    const refused = await configured
      .checkout({ ...request, paymentMethodId: 'someone-else' })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PartnerBillingRejectedError);
    expect(refused).toMatchObject({ reason: 'unknown_method' });
  });

  it('reads only its own rows’ status', async () => {
    const rows = [
      transaction({ id: 'partner', status: 'succeeded' }),
      transaction({ id: 'api', type: 'api_overage', status: 'succeeded' }),
    ];
    const { service } = billingService(new FakeStripeGateway(), rows);
    expect(await service.statusOf('partner')).toBe('succeeded');
    expect(await service.statusOf('api')).toBeNull();
    expect(await service.statusOf('none')).toBeNull();
  });

  it('refunds a duplicate payment in full, keyed on the transaction', async () => {
    const { service, refunds } = billingService(new FakeStripeGateway());
    await service.refund('tx-dup');
    expect(refunds).toEqual([
      expect.objectContaining({
        transactionId: 'tx-dup',
        reason: 'duplicate',
        enforceWindow: false,
        idempotencyKey: 'partner-statement-refund:tx-dup',
      }),
    ]);
  });
});

function announcer(failing = false) {
  const published: Partial<DomainEventEnvelope>[] = [];
  return {
    published,
    announcer: new PartnerPaymentAnnouncer({
      publish: async (event: Partial<DomainEventEnvelope>) => {
        if (failing) throw new Error('streams down');
        published.push(event);
      },
    } as never),
  };
}

describe('partner.payment.updated', () => {
  it('is announced for a statement payment with the statement id, and for nothing else', async () => {
    const { announcer: partner, published } = announcer();
    await partner.announce(transaction(), 'succeeded', 'statement-1');
    await partner.announce(transaction({ type: 'api_overage' }), 'succeeded', 'statement-1');
    await partner.announce(transaction(), 'succeeded', null);
    expect(published).toEqual([
      expect.objectContaining({
        name: 'partner.payment.updated',
        subject: { type: 'transaction', id: transaction().id },
        payload: {
          transactionId: transaction().id,
          status: 'succeeded',
          reference: 'statement-1',
        },
      }),
    ]);
  });

  it('never throws when the bus cannot take it — the billing run reconciles', async () => {
    const { announcer: partner } = announcer(true);
    await expect(partner.announce(transaction(), 'failed', 'statement-1')).resolves.toBeUndefined();
  });

  it('keeps an on-session statement payment open through a declined card, and announces each outcome', async () => {
    const advances: unknown[] = [];
    const { announcer: partner, published } = announcer();
    const quiet = { announce: async () => undefined };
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
      quiet as never,
      partner,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
    );
    const intent = { id: 'pi_1', metadata: { [PARTNER_STATEMENT_INTENT_KEY]: 'statement-1' } };
    await handler.handle('payment_intent.payment_failed', { data: { object: intent } });
    expect(advances).toEqual([]);
    expect(published.at(-1)).toMatchObject({
      payload: { status: 'failed', reference: 'statement-1' },
    });

    await handler.handle('payment_intent.succeeded', { data: { object: intent } });
    expect(advances).toEqual([[transaction().id, 'succeeded']]);
    expect(published.at(-1)).toMatchObject({
      payload: { status: 'succeeded', reference: 'statement-1' },
    });

    await handler.handle('payment_intent.canceled', { data: { object: intent } });
    expect(published.at(-1)).toMatchObject({
      payload: { status: 'cancelled', reference: 'statement-1' },
    });
  });

  it('claims an uncited statement row by the id the intent carries', async () => {
    const attached: unknown[] = [];
    const row = transaction({ providerRef: null });
    const handler = new PaymentIntentWebhookHandler(
      {
        findByProviderRef: async () => null,
        findById: async () => row,
        attachProviderRef: async (...args: unknown[]) => {
          attached.push(args);
          return row;
        },
        advance: async () => null,
      } as never,
      { fulfil: async () => false } as never,
      {} as never,
      {} as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { fulfil: async () => null, isLifetimeSale: async () => false } as never,
      { fulfil: async () => false } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
      { announce: async () => undefined } as never,
    );
    await handler.handle('payment_intent.succeeded', {
      data: { object: { id: 'pi_9', metadata: { jeiger_transaction_id: row.id } } },
    });
    expect(attached).toEqual([[row.id, 'pi_9']]);
  });
});
