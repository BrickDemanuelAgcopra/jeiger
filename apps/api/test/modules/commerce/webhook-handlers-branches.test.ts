/**
 * The Stripe webhook handlers' remaining branches (P26 invoices and
 * subscriptions, P76/P77/P86b/TASK-092b disputes, P40 Connect).
 *
 * Each handler reads the stored payload through `stripe-events` and hands the
 * decision to its owner, so these state the routing: an invoice for nobody is
 * dropped, the first invoice carries its checkout's surface and prompt, a
 * failed attempt is its own ledger row, a dispute is recorded even when it is
 * an orphan and a `closed` that beats its `created` still records the
 * chargeback, and a payout from no account is refused.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Transaction } from '@jeiger/contracts';

import { AccountWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/account.handler.js';
import { DisputeWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/dispute.handler.js';
import { InvoiceWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/invoice.handler.js';
import { SubscriptionWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/subscription.handler.js';
import { ALICE, PREMIUM_PLAN } from './support/commerce-fakes.js';

const event = (object: Record<string, unknown>, envelope: Record<string, unknown> = {}) => ({
  data: { object },
  ...envelope,
});

const subscriptionRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'row-1',
  userId: ALICE,
  planId: PREMIUM_PLAN,
  region: 'GB',
  graceEndsAt: null,
  cancelReason: null,
  cancelledAt: null,
  ...overrides,
});

/*
 * ---------------------------------------------------------------- invoices
 */

function invoices(
  options: {
    row?: Record<string, unknown> | null;
    stored?: { id: string; pdfObjectKey: string | null } | null;
    audience?: string | null;
    profile?: { country: string } | null;
    checkout?: { surface: string; prompt: { promptId: string; placement: string } | null } | null;
    withCheckouts?: boolean;
  } = {},
) {
  const upserts: Record<string, unknown>[] = [];
  const ledger = { recordPriced: vi.fn(async (_entry: unknown) => ({ id: 'txn' })) };
  const dunning = {
    onPaymentSucceeded: vi.fn(async () => undefined),
    onPaymentFailed: vi.fn(async () => undefined),
  };
  const queues = { add: vi.fn(async () => undefined) };
  const project = vi.fn(async () => undefined);
  const handler = new InvoiceWebhookHandler(
    {
      upsert: async (input: Record<string, unknown>) => {
        upserts.push(input);
      },
      findByStripeId: async () =>
        options.stored === undefined ? { id: 'inv-1', pdfObjectKey: null } : options.stored,
    } as never,
    {
      findByStripeId: async () => (options.row === undefined ? subscriptionRow() : options.row),
    } as never,
    { project } as never,
    dunning as never,
    ledger as never,
    queues as never,
    {
      audienceOf: async () => (options.audience === undefined ? 'consumer' : options.audience),
    } as never,
    {
      findProfile: async () => (options.profile === undefined ? null : options.profile),
    } as never,
    options.withCheckouts === false
      ? undefined
      : ({
          checkoutOf: async () => (options.checkout === undefined ? null : options.checkout),
        } as never),
  );
  return { handler, upserts, ledger, dunning, queues, project };
}

const invoice = (extra: Record<string, unknown> = {}) =>
  event({
    id: 'in_1',
    parent: { subscription_details: { subscription: 'sub_1' } },
    status: 'paid',
    amount_due: 1_000,
    amount_paid: 1_000,
    currency: 'gbp',
    payment_intent: 'pi_1',
    period_start: 1_800_000_000,
    period_end: 1_802_592_000,
    ...extra,
  });

describe('InvoiceWebhookHandler', () => {
  it('ignores an invoice with no id, and drops one for a subscription it does not hold', async () => {
    const none = invoices({ row: null });
    await none.handler.handle('invoice.paid', event({}));
    await none.handler.handle('invoice.paid', invoice());
    await none.handler.handle('invoice.paid', event({ id: 'in_2' }));
    expect(none.upserts).toHaveLength(0);
  });

  it('mirrors the invoice with defaults for what Stripe left out', async () => {
    const { handler, upserts, ledger } = invoices();

    await handler.handle('invoice.finalized', event({ id: 'in_9', subscription: 'sub_1' }));

    expect(upserts[0]).toEqual({
      userId: ALICE,
      stripeInvoiceId: 'in_9',
      number: null,
      status: 'draft',
      amountDue: 0,
      amountPaid: 0,
      taxAmount: 0,
      creditAmount: 0,
      currency: 'USD',
      periodStart: null,
      periodEnd: null,
    });
    expect(ledger.recordPriced).not.toHaveBeenCalled();
  });

  it('records a first invoice with its checkout’s surface and the prompt that sold it', async () => {
    const { handler, ledger, queues, dunning, project } = invoices({
      checkout: { surface: 'ad_prompt' as never, prompt: { promptId: 'p1', placement: 'feed' } },
    });

    await handler.handle(
      'invoice.payment_succeeded',
      invoice({ billing_reason: 'subscription_create' }),
    );

    expect(ledger.recordPriced).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1_000,
        currency: 'GBP',
        stream: 'subscription_consumer',
        region: 'GB',
        planId: PREMIUM_PLAN,
        surface: 'ad_prompt',
        metadata: { stripe_invoice_id: 'in_1', ad_prompt_id: 'p1', ad_placement: 'feed' },
        providerRef: 'pi_1',
        status: 'succeeded',
      }),
    );
    expect(dunning.onPaymentSucceeded).toHaveBeenCalledWith('row-1');
    expect(project).toHaveBeenCalledWith('row-1');
    expect(queues.add).toHaveBeenCalledWith(
      'invoice',
      expect.any(String),
      { invoiceId: 'inv-1' },
      { idempotencyKey: 'invoice-archive:inv-1' },
    );
  });

  it('keeps a first invoice with no recorded checkout at system, and a renewal too', async () => {
    const first = invoices({ checkout: null });
    await first.handler.handle('invoice.paid', invoice({ billing_reason: 'subscription_create' }));
    expect(first.ledger.recordPriced).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'system', metadata: { stripe_invoice_id: 'in_1' } }),
    );

    const unattributed = invoices({ withCheckouts: false });
    await unattributed.handler.handle(
      'invoice.paid',
      invoice({ billing_reason: 'subscription_create' }),
    );
    expect(unattributed.ledger.recordPriced).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'system' }),
    );
  });

  it('cites the invoice when there is no intent, falls back to the billing country, and skips a zero invoice', async () => {
    const fallback = invoices({
      row: subscriptionRow({ region: null }),
      profile: { country: 'FR' },
      audience: null,
    });
    await fallback.handler.handle('invoice.paid', invoice({ payment_intent: null }));
    expect(fallback.ledger.recordPriced).toHaveBeenCalledWith(
      expect.objectContaining({ providerRef: 'in_1', region: 'FR', stream: null }),
    );

    const noRegion = invoices({ row: subscriptionRow({ region: null }), profile: null });
    await noRegion.handler.handle('invoice.paid', invoice());
    expect(noRegion.ledger.recordPriced.mock.calls[0]?.[0]).not.toHaveProperty('region');

    const free = invoices();
    await free.handler.handle('invoice.paid', invoice({ amount_paid: 0 }));
    expect(free.ledger.recordPriced).not.toHaveBeenCalled();
    expect(free.dunning.onPaymentSucceeded).toHaveBeenCalled();
  });

  it('archives the PDF only once, and only for an invoice it has stored', async () => {
    const archived = invoices({ stored: { id: 'inv-1', pdfObjectKey: 'k' } });
    await archived.handler.handle('invoice.paid', invoice());
    expect(archived.queues.add).not.toHaveBeenCalled();

    const missing = invoices({ stored: null });
    await missing.handler.handle('invoice.paid', invoice());
    expect(missing.queues.add).not.toHaveBeenCalled();
  });

  it('records a failed attempt as its own row and starts dunning', async () => {
    const { handler, ledger, dunning } = invoices();

    await handler.handle('invoice.payment_failed', invoice({ amount_paid: 0 }));

    expect(ledger.recordPriced).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1_000,
        taxAmount: 0,
        status: 'failed',
        providerRef: 'pi_1',
      }),
    );
    expect(dunning.onPaymentFailed).toHaveBeenCalledWith({
      subscriptionId: 'row-1',
      invoiceId: 'in_1',
      amount: 1_000,
    });
  });

  it('records no failed row without an intent or an amount, and still dunns', async () => {
    const { handler, ledger, dunning } = invoices();

    await handler.handle('invoice.payment_failed', invoice({ payment_intent: null }));
    await handler.handle('invoice.payment_failed', invoice({ amount_due: null }));

    expect(ledger.recordPriced).not.toHaveBeenCalled();
    expect(dunning.onPaymentFailed).toHaveBeenLastCalledWith(
      expect.objectContaining({ amount: 0 }),
    );
  });
});

/*
 * ---------------------------------------------------------------- subscriptions
 */

function subscriptions(row: Record<string, unknown> | null, graceDays: number | null = 0) {
  const patches: Record<string, unknown>[] = [];
  const project = vi.fn(async () => undefined);
  const handler = new SubscriptionWebhookHandler(
    {
      findByStripeId: async () => row,
      patch: async (_id: string, patch: Record<string, unknown>) => {
        patches.push(patch);
      },
    } as never,
    { project } as never,
    { priceFor: async () => (graceDays === null ? null : { graceDays }) } as never,
  );
  return { handler, patches, project };
}

describe('SubscriptionWebhookHandler', () => {
  it('ignores a payload with no id and a subscription it does not hold', async () => {
    const { handler, patches } = subscriptions(null);
    await handler.handle('customer.subscription.updated', event({}));
    await handler.handle('customer.subscription.updated', event({ id: 'sub_1' }));
    expect(patches).toHaveLength(0);
  });

  it('ends a deleted subscription, keeping the cancellation date only with a reason', async () => {
    const plain = subscriptions(subscriptionRow());
    await plain.handler.handle('customer.subscription.deleted', event({ id: 'sub_1' }));
    expect(plain.patches[0]).toEqual({
      status: 'cancelled',
      cancelAtPeriodEnd: false,
      nextRetryAt: null,
      dunningAttempt: 0,
    });

    const at = new Date('2026-09-01T00:00:00.000Z');
    const reasoned = subscriptions(
      subscriptionRow({ cancelReason: 'too_expensive', cancelledAt: at }),
    );
    await reasoned.handler.handle('customer.subscription.deleted', event({ id: 'sub_1' }));
    expect(reasoned.patches[0]).toMatchObject({ cancelledAt: at });

    const undated = subscriptions(subscriptionRow({ cancelReason: 'other' }));
    await undated.handler.handle('customer.subscription.deleted', event({ id: 'sub_1' }));
    expect(undated.patches[0]?.['cancelledAt']).toBeInstanceOf(Date);
    expect(undated.project).toHaveBeenCalledWith('row-1');
  });

  it('opens a grace window on the first failed state when the plan has one', async () => {
    const { handler, patches } = subscriptions(subscriptionRow(), 7);

    await handler.handle(
      'customer.subscription.updated',
      event({ id: 'sub_1', status: 'past_due' }),
    );

    expect(patches[0]?.['graceEndsAt']).toBeInstanceOf(Date);
    expect(patches[0]?.['status']).toBe('grace');
  });

  it('opens none for a healthy status, a plan with no grace, or a plan it cannot price', async () => {
    for (const [status, days] of [
      ['active', 7],
      ['unpaid', 0],
      ['past_due', null],
    ] as const) {
      const { handler, patches } = subscriptions(subscriptionRow(), days);
      // oxlint-disable-next-line no-await-in-loop -- independent handlers
      await handler.handle('customer.subscription.updated', event({ id: 'sub_1', status }));
      expect(patches[0]?.['graceEndsAt']).toBeNull();
    }
  });

  it('keeps an open window and reads a missing status as incomplete', async () => {
    const window = new Date('2026-10-01T00:00:00.000Z');
    const { handler, patches } = subscriptions(subscriptionRow({ graceEndsAt: window }), 7);

    await handler.handle(
      'customer.subscription.updated',
      event({ id: 'sub_1', cancel_at_period_end: true, trial_end: 1_800_000_000 }),
    );

    expect(patches[0]).toMatchObject({
      graceEndsAt: window,
      cancelAtPeriodEnd: true,
      trialEndsAt: new Date(1_800_000_000_000),
    });
  });
});

/*
 * ---------------------------------------------------------------- disputes
 */

function disputes(charge: Partial<Transaction> | null, reversal: { id: string } | null = null) {
  const inserted: Record<string, unknown>[] = [];
  const builder = {
    insert: () => builder,
    into: () => builder,
    values: (values: Record<string, unknown>) => {
      inserted.push(values);
      return builder;
    },
    orUpdate: () => builder,
    execute: async () => undefined,
  };
  const ledger = {
    findByProviderRef: vi.fn(async (_provider: string, ref: string) =>
      ref === 'pi_1' ? charge : ref === 'dp_1' ? reversal : null,
    ),
    recordReversal: vi.fn(async () => ({ id: 'chargeback-new' })),
    closeDispute: vi.fn(async () => null),
  };
  const gifts = {
    disputeOpened: vi.fn(async () => undefined),
    disputeClosed: vi.fn(async () => undefined),
  };
  const settlements = {
    disputeOpened: vi.fn(async () => undefined),
    disputeClosed: vi.fn(async () => undefined),
  };
  const tickets = { announce: vi.fn(async () => undefined) };
  const lifetime = { reconcile: vi.fn(async () => undefined) };
  // TASK-338: a merchant voucher is held like a gift.
  const vouchers = {
    disputeOpened: vi.fn(async () => undefined),
    disputeClosed: vi.fn(async () => undefined),
  };
  const handler = new DisputeWebhookHandler(
    { createQueryBuilder: () => builder } as never,
    ledger as never,
    gifts as never,
    settlements as never,
    tickets as never,
    lifetime as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // TASK-340: no recoveries here.
    undefined,
    vouchers as never,
  );
  return { handler, inserted, ledger, gifts, settlements, tickets, lifetime, vouchers };
}

const dispute = (extra: Record<string, unknown> = {}) =>
  event({ id: 'dp_1', payment_intent: 'pi_1', amount: 400, currency: 'gbp', ...extra });

describe('DisputeWebhookHandler', () => {
  it('ignores a payload with no id, and records an orphan with its defaults', async () => {
    const { handler, inserted, ledger } = disputes(null);

    await handler.handle('charge.dispute.created', event({}));
    await handler.handle('charge.dispute.created', event({ id: 'dp_2' }));

    expect(inserted).toEqual([
      {
        transactionId: null,
        stripeDisputeId: 'dp_2',
        amount: '0',
        currency: 'USD',
        reason: 'unknown',
        status: 'needs_response',
        evidenceDueAt: null,
      },
    ]);
    expect(ledger.recordReversal).not.toHaveBeenCalled();
  });

  it('records the chargeback and holds a disputed settlement share', async () => {
    const { handler, inserted, ledger, settlements, gifts, tickets } = disputes({
      id: 'charge-1',
      type: 'settlement',
    });

    await handler.handle(
      'charge.dispute.created',
      dispute({ reason: 'fraudulent', evidence_details: { due_by: 1_800_000_000 } }),
    );

    expect(inserted[0]).toMatchObject({
      transactionId: 'charge-1',
      evidenceDueAt: new Date(1_800_000_000_000),
    });
    expect(ledger.recordReversal).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 400, metadata: { reason: 'fraudulent' } }),
    );
    expect(settlements.disputeOpened).toHaveBeenCalledWith('charge-1', 'dp_1');
    expect(gifts.disputeOpened).not.toHaveBeenCalled();
    expect(tickets.announce).toHaveBeenCalledWith(expect.anything(), 'disputed');
  });

  it('holds a disputed gift', async () => {
    const { handler, gifts } = disputes({ id: 'charge-1', type: 'gift' });
    await handler.handle('charge.dispute.created', dispute({ evidence_details: 'n/a' }));
    expect(gifts.disputeOpened).toHaveBeenCalledWith('charge-1', 'dp_1');
  });

  it('holds a disputed voucher, and tells it how the dispute ended', async () => {
    const opened = disputes({ id: 'charge-1', type: 'voucher' });
    await opened.handler.handle('charge.dispute.created', dispute());
    expect(opened.vouchers.disputeOpened).toHaveBeenCalledWith('charge-1', 'dp_1');
    expect(opened.gifts.disputeOpened).not.toHaveBeenCalled();

    const won = disputes({ id: 'charge-1', type: 'voucher' }, { id: 'reversal-1' });
    await won.handler.handle('charge.dispute.closed', dispute({ status: 'won' }));
    expect(won.vouchers.disputeClosed).toHaveBeenCalledWith('charge-1', true);

    const lost = disputes({ id: 'charge-1', type: 'voucher' }, { id: 'reversal-1' });
    await lost.handler.handle('charge.dispute.closed', dispute({ status: 'lost' }));
    expect(lost.vouchers.disputeClosed).toHaveBeenCalledWith('charge-1', false);
    expect(lost.gifts.disputeClosed).not.toHaveBeenCalled();

    // A charge that is not a voucher's never reaches it.
    const gift = disputes({ id: 'charge-1', type: 'gift' });
    await gift.handler.handle('charge.dispute.created', dispute());
    expect(gift.vouchers.disputeOpened).not.toHaveBeenCalled();
  });

  it('closes a won dispute on the existing reversal', async () => {
    const { handler, ledger, gifts, tickets, lifetime } = disputes(
      { id: 'charge-1', type: 'gift' },
      { id: 'reversal-1' },
    );

    await handler.handle('charge.dispute.closed', dispute({ status: 'warning_closed' }));

    expect(ledger.recordReversal).not.toHaveBeenCalled();
    expect(ledger.closeDispute).toHaveBeenCalledWith('reversal-1', true);
    expect(gifts.disputeClosed).toHaveBeenCalledWith('charge-1', true);
    expect(tickets.announce).toHaveBeenCalledWith(expect.anything(), 'succeeded');
    expect(lifetime.reconcile).toHaveBeenCalledWith('charge-1');
  });

  it('records the chargeback first when a lost dispute beats its created event', async () => {
    const { handler, ledger, settlements, tickets } = disputes({
      id: 'charge-1',
      type: 'settlement',
    });

    await handler.handle('charge.dispute.closed', dispute({ status: 'lost' }));

    expect(ledger.recordReversal).toHaveBeenCalled();
    expect(ledger.closeDispute).toHaveBeenCalledWith('chargeback-new', false);
    expect(settlements.disputeClosed).toHaveBeenCalledWith('charge-1', false);
    expect(tickets.announce).toHaveBeenCalledWith(expect.anything(), 'reversed');
  });

  it('does nothing more for an update that decides nothing', async () => {
    const { handler, ledger } = disputes({ id: 'charge-1', type: 'subscription' });

    await handler.handle('charge.dispute.updated', dispute({ status: 'under_review' }));
    await handler.handle('charge.dispute.updated', event({ id: 'dp_1', payment_intent: null }));

    expect(ledger.closeDispute).not.toHaveBeenCalled();
    expect(ledger.recordReversal).not.toHaveBeenCalled();
  });
});

/*
 * ---------------------------------------------------------------- Connect
 */

function accounts() {
  const connect = {
    applyAccountUpdate: vi.fn(async () => undefined),
    recordPayout: vi.fn(async () => undefined),
  };
  return { handler: new AccountWebhookHandler(connect as never), connect };
}

describe('AccountWebhookHandler', () => {
  it('ignores an account with no id, and reads an account with no currency', async () => {
    const { handler, connect } = accounts();

    await handler.handleAccountUpdated(event({}));
    await handler.handleAccountUpdated(event({ id: 'acct_1', charges_enabled: true }));

    expect(connect.applyAccountUpdate).toHaveBeenCalledTimes(1);
    expect(connect.applyAccountUpdate).toHaveBeenCalledWith({
      stripeAccountId: 'acct_1',
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: [],
      defaultCurrency: null,
    });
  });

  it('upper-cases a default currency', async () => {
    const { handler, connect } = accounts();
    await handler.handleAccountUpdated(event({ id: 'acct_1', default_currency: 'gbp' }));
    expect(connect.applyAccountUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ defaultCurrency: 'GBP' }),
    );
  });

  it('ignores a payout with no id or no connected account', async () => {
    const { handler, connect } = accounts();

    await handler.handlePayout('payout.paid', event({}));
    await handler.handlePayout('payout.paid', event({ id: 'po_1' }));

    expect(connect.recordPayout).not.toHaveBeenCalled();
  });

  it.each([
    ['paid', 'paid'],
    ['canceled', 'canceled'],
    ['something_new', 'pending'],
    [undefined, 'pending'],
  ])('records a payout whose status is %s as %s', async (status, expected) => {
    const { handler, connect } = accounts();

    await handler.handlePayout(
      'payout.updated',
      event({ id: 'po_1', status, amount: 900, currency: 'eur' }, { account: 'acct_1' }),
    );

    expect(connect.recordPayout).toHaveBeenCalledWith({
      stripeAccountId: 'acct_1',
      stripePayoutId: 'po_1',
      amount: 900,
      currency: 'EUR',
      status: expected,
      arrivalDate: null,
      failureCode: null,
    });
  });
});
