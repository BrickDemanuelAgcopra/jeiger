/**
 * The Stripe webhook pipeline — `PAY-1`, PDD §14 (P26 · TASK-026).
 *
 * TASK-026's fourth acceptance criterion, **"a replayed webhook is a no-op"**,
 * and the four handlers around it.
 *
 * The *claim* — `INSERT … ON CONFLICT DO NOTHING` on `(provider, event_id)` —
 * is what makes the replay a no-op, and it is asserted against a real
 * PostgreSQL unique index in the integration suite. What this file asserts is
 * the behaviour the dispatcher builds on top of it: a losing claim dispatches
 * nothing, an unhandled type is recorded as `ignored` rather than failing, and a
 * handler that throws produces a `failed` row rather than a rethrow — because a
 * non-2xx tells Stripe to retry for three days, and an event this code cannot
 * handle will not become handleable by arriving a thousand more times.
 */

/* oxlint-disable no-await-in-loop -- the routing test dispatches five events in
   order against one in-memory log; running them concurrently would race the
   claim set the fake keeps and make the assertion nondeterministic. */
import { describe, expect, it, vi } from 'vitest';

import { WebhookDispatcherService } from '../../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { SubscriptionWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/subscription.handler.js';
import { InvoiceWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/invoice.handler.js';
import { AccountWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/account.handler.js';
import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import {
  ALICE,
  FakePlanPricing,
  FakeQueue,
  PREMIUM_PLAN,
  stripeEvent,
} from './support/commerce-fakes.js';

/* --------------------------------------------------------------- dispatcher */

class FakeWebhookLog {
  readonly claimed: string[] = [];
  readonly settled: { id: string; status: string; error: string | null }[] = [];
  private readonly seen = new Set<string>();

  async claim(input: { eventId: string }) {
    if (this.seen.has(input.eventId)) return { won: false, id: `row-${input.eventId}` };
    this.seen.add(input.eventId);
    this.claimed.push(input.eventId);
    return { won: true, id: `row-${input.eventId}` };
  }

  async settle(id: string, status: string, error: string | null = null) {
    this.settled.push({ id, status, error });
  }
}

function dispatcher(overrides: Partial<Record<string, { handle: unknown }>> = {}) {
  const log = new FakeWebhookLog();
  const handlers = {
    invoices: { handle: vi.fn(async () => undefined) },
    subscriptions: { handle: vi.fn(async () => undefined) },
    paymentIntents: { handle: vi.fn(async () => undefined) },
    disputes: { handle: vi.fn(async () => undefined) },
    accounts: {
      handleAccountUpdated: vi.fn(async () => undefined),
      handlePayout: vi.fn(async () => undefined),
    },
    ...overrides,
  };

  const service = new WebhookDispatcherService(
    log as never,
    handlers.invoices as never,
    handlers.subscriptions as never,
    handlers.paymentIntents as never,
    handlers.disputes as never,
    handlers.accounts as never,
  );

  return { service, log, handlers };
}

describe('WebhookDispatcherService', () => {
  it('dispatches a handled event once and records it processed', async () => {
    const { service, log, handlers } = dispatcher();

    const outcome = await service.dispatch({
      id: 'evt_1',
      type: 'invoice.paid',
      payload: { data: { object: {} } },
    });

    expect(outcome.status).toBe('processed');
    expect(handlers.invoices.handle).toHaveBeenCalledOnce();
    expect(log.settled).toEqual([{ id: 'row-evt_1', status: 'processed', error: null }]);
  });

  it('is a no-op on a replay — the acceptance criterion', async () => {
    const { service, log, handlers } = dispatcher();
    const event = { id: 'evt_replay', type: 'invoice.paid', payload: { data: { object: {} } } };

    await service.dispatch(event);
    const second = await service.dispatch(event);

    expect(second.status).toBe('duplicate');
    // Dispatched once, not twice: `invoice.paid` twice is a subscription
    // extended twice.
    expect(handlers.invoices.handle).toHaveBeenCalledOnce();
    expect(log.claimed).toEqual(['evt_replay']);
  });

  it('records an unhandled type as ignored rather than failing on it', async () => {
    // Stripe sends what the endpoint is subscribed to; an unexpected type is a
    // dashboard misconfiguration, not a bug.
    const { service, log } = dispatcher();

    const outcome = await service.dispatch({
      id: 'evt_x',
      type: 'customer.created',
      payload: { data: { object: {} } },
    });

    expect(outcome.status).toBe('ignored');
    expect(log.settled[0]?.status).toBe('ignored');
  });

  it('records a handler failure rather than rethrowing it', async () => {
    // A non-2xx tells Stripe to retry for three days. What a broken handler
    // needs is an operator, and a `failed` row is how they find it.
    const { service, log } = dispatcher({
      invoices: {
        handle: vi.fn(async () => {
          throw new Error('plan lookup exploded');
        }),
      },
    });

    const outcome = await service.dispatch({
      id: 'evt_bad',
      type: 'invoice.paid',
      payload: { data: { object: {} } },
    });

    expect(outcome.status).toBe('failed');
    expect(log.settled[0]?.error).toContain('plan lookup exploded');
  });

  it('routes each family to its handler', async () => {
    const { service, handlers } = dispatcher();

    for (const [index, type] of [
      'customer.subscription.updated',
      'payment_intent.succeeded',
      'charge.dispute.created',
      'account.updated',
      'payout.paid',
    ].entries()) {
      await service.dispatch({ id: `evt_${index}`, type, payload: { data: { object: {} } } });
    }

    expect(handlers.subscriptions.handle).toHaveBeenCalledOnce();
    expect(handlers.paymentIntents.handle).toHaveBeenCalledOnce();
    expect(handlers.disputes.handle).toHaveBeenCalledOnce();
    expect(handlers.accounts.handleAccountUpdated).toHaveBeenCalledOnce();
    expect(handlers.accounts.handlePayout).toHaveBeenCalledOnce();
  });

  it('needs no handler for a Radar alert — the stored payload is the read model', async () => {
    const { service, log } = dispatcher();

    const outcome = await service.dispatch({
      id: 'evt_radar',
      type: 'radar.early_fraud_warning.created',
      payload: { data: { object: {} } },
    });

    expect(outcome.status).toBe('processed');
    expect(log.settled[0]?.status).toBe('processed');
  });
});

/* ------------------------------------------------- customer.subscription.* */

class FakeSubscriptionStore {
  readonly rows = new Map<string, BillingSubscriptionRow>();

  seed(overrides: Partial<BillingSubscriptionRow> = {}): BillingSubscriptionRow {
    const row = {
      id: 'row-1',
      userId: ALICE,
      planId: PREMIUM_PLAN,
      status: 'active',
      stripeSubscriptionId: 'sub_1',
      graceEndsAt: null,
      cancelReason: null,
      cancelledAt: null,
      currency: 'USD',
      region: 'GB',
    } as unknown as BillingSubscriptionRow;
    const merged = { ...row, ...overrides };
    this.rows.set(merged.id, merged);
    return merged;
  }

  async findByStripeId(id: string) {
    return [...this.rows.values()].find((row) => row.stripeSubscriptionId === id) ?? null;
  }

  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }

  async patch(id: string, patch: Partial<BillingSubscriptionRow>) {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, ...patch });
  }
}

/** A subscription payload with the period where API 2026-08-26 puts it. */
function subscriptionObject(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1_000);
  return {
    id: 'sub_1',
    status: 'active',
    cancel_at_period_end: false,
    trial_end: null,
    items: {
      data: [{ current_period_start: now, current_period_end: now + 30 * 86_400 }],
    },
    ...overrides,
  };
}

describe('customer.subscription.*', () => {
  function build() {
    const store = new FakeSubscriptionStore();
    const lifecycle = { project: vi.fn(async () => undefined) };
    const pricing = new FakePlanPricing().set({ planId: PREMIUM_PLAN, graceDays: 7 });
    const handler = new SubscriptionWebhookHandler(store as never, lifecycle as never, pricing);
    return { handler, store, lifecycle };
  }

  it('writes Stripe’s period onto the row and re-projects', async () => {
    // Nothing in JEIGER decides that a period rolled over; a scheduler that
    // tried would drift from the thing actually billing.
    const { handler, store, lifecycle } = build();
    store.seed();

    await handler.handle(
      'customer.subscription.updated',
      stripeEvent('customer.subscription.updated', subscriptionObject()),
    );

    const row = await store.findById('row-1');
    expect(row?.currentPeriodEnd).not.toBeNull();
    expect(lifecycle.project).toHaveBeenCalledWith('row-1');
  });

  it('puts a past-due subscription in grace while the plan’s window is open', async () => {
    // Feature map §29's "grace period", which is why the handler reads
    // `PLAN_PRICING` rather than mapping the status alone.
    const { handler, store } = build();
    store.seed();

    await handler.handle(
      'customer.subscription.updated',
      stripeEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' })),
    );

    const row = await store.findById('row-1');
    expect(row?.status).toBe('grace');
    expect(row?.graceEndsAt).not.toBeNull();
  });

  it('lapses to past_due for a plan with no grace days', async () => {
    const { store } = build();
    store.seed();
    const pricing = new FakePlanPricing().set({ planId: PREMIUM_PLAN, graceDays: 0 });
    const lifecycle = { project: vi.fn(async () => undefined) };
    const handlerNoGrace = new SubscriptionWebhookHandler(
      store as never,
      lifecycle as never,
      pricing,
    );

    await handlerNoGrace.handle(
      'customer.subscription.updated',
      stripeEvent('customer.subscription.updated', subscriptionObject({ status: 'past_due' })),
    );

    expect((await store.findById('row-1'))?.status).toBe('past_due');
  });

  it('cancels on deletion without inventing a reason', async () => {
    // The CHECK pairs `cancelled_at` with `cancel_reason`; a provider-side
    // deletion has neither, and must not violate it.
    const { handler, store } = build();
    store.seed();

    await handler.handle(
      'customer.subscription.deleted',
      stripeEvent('customer.subscription.deleted', subscriptionObject({ status: 'canceled' })),
    );

    const row = await store.findById('row-1');
    expect(row?.status).toBe('cancelled');
    expect(row?.cancelReason).toBeNull();
    expect(row?.cancelledAt).toBeNull();
  });

  it('drops an event for a subscription this platform has no row for', async () => {
    // Creating one would mean inventing a `plan_id` from a Stripe price, and a
    // wrong guess grants somebody the wrong capabilities.
    const { handler, lifecycle } = build();

    await handler.handle(
      'customer.subscription.updated',
      stripeEvent('customer.subscription.updated', subscriptionObject({ id: 'sub_unknown' })),
    );

    expect(lifecycle.project).not.toHaveBeenCalled();
  });
});

/* ---------------------------------------------------------------- invoice.* */

/** An invoice payload with the subscription where API 2026-08-26 puts it. */
function invoiceObject(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'in_1',
    number: 'JEIGER-0001',
    status: 'paid',
    amount_due: 1_000,
    amount_paid: 1_000,
    currency: 'usd',
    payment_intent: 'pi_1',
    total_taxes: [{ amount: 80 }],
    starting_balance: -500,
    ending_balance: 0,
    parent: { subscription_details: { subscription: 'sub_1' } },
    ...overrides,
  };
}

describe('invoice.*', () => {
  function build(checkouts?: unknown) {
    const subscriptions = new FakeSubscriptionStore();
    const invoices = {
      // Typed parameters, so `mock.calls[0][0]` is the recorded argument rather
      // than an element of an empty tuple.
      upsert: vi.fn(async (_input: Record<string, unknown>) => undefined),
      findByStripeId: vi.fn(async () => ({ id: 'inv-row-1', pdfObjectKey: null })),
    };
    const lifecycle = { project: vi.fn(async () => undefined) };
    const dunning = {
      onPaymentSucceeded: vi.fn(async () => undefined),
      onPaymentFailed: vi.fn(async () => undefined),
    };
    const ledger = {
      recordPriced: vi.fn(async (_entry: Record<string, unknown>) => ({ id: 'txn-1' })),
    };
    const queues = new FakeQueue();
    // P92a · whose plan it is, whatever its status; unknown plans answer null.
    const plans = {
      planInForce: vi.fn(async () => null),
      audienceOf: vi.fn(async (planId: string) => (planId === PREMIUM_PLAN ? 'consumer' : null)),
    };
    const billing = { findProfile: vi.fn(async () => ({ country: 'FR' })) };

    const handler = new InvoiceWebhookHandler(
      invoices as never,
      subscriptions as never,
      lifecycle as never,
      dunning as never,
      ledger as never,
      queues as never,
      plans as never,
      billing as never,
      checkouts as never,
    );

    return { handler, subscriptions, invoices, lifecycle, dunning, ledger, queues, billing };
  }

  describe('the checkout a first charge came from (TASK-092g)', () => {
    const prompt = {
      promptId: 'P'.repeat(22),
      placement: 'home_masonry',
      servedAt: new Date('2026-09-26T10:00:00Z'),
    };

    it('puts the checkout’s surface and the "remove ads" prompt on the first charge', async () => {
      const checkouts = {
        checkoutOf: vi.fn(async () => ({ surface: 'dating', prompt })),
      };
      const { handler, subscriptions, ledger } = build(checkouts);
      subscriptions.seed();

      await handler.handle(
        'invoice.paid',
        stripeEvent('invoice.paid', invoiceObject({ billing_reason: 'subscription_create' })),
      );

      const entry = ledger.recordPriced.mock.calls[0]?.[0];
      expect(checkouts.checkoutOf).toHaveBeenCalledWith('row-1');
      expect(entry?.['surface']).toBe('dating');
      expect(entry?.['metadata']).toEqual({
        stripe_invoice_id: 'in_1',
        ad_prompt_id: 'P'.repeat(22),
        ad_placement: 'home_masonry',
      });
    });

    it('leaves a renewal `system`, unprompted, without asking', async () => {
      const checkouts = { checkoutOf: vi.fn(async () => ({ surface: 'dating', prompt })) };
      const { handler, subscriptions, ledger } = build(checkouts);
      subscriptions.seed();

      await handler.handle(
        'invoice.paid',
        stripeEvent('invoice.paid', invoiceObject({ billing_reason: 'subscription_cycle' })),
      );

      const entry = ledger.recordPriced.mock.calls[0]?.[0];
      expect(checkouts.checkoutOf).not.toHaveBeenCalled();
      expect(entry?.['surface']).toBe('system');
      expect(entry?.['metadata']).toEqual({ stripe_invoice_id: 'in_1' });
    });

    it('a first charge with nothing recorded is `system`, as every charge was before', async () => {
      const { handler, subscriptions, ledger } = build({ checkoutOf: async () => null });
      subscriptions.seed();
      await handler.handle(
        'invoice.paid',
        stripeEvent('invoice.paid', invoiceObject({ billing_reason: 'subscription_create' })),
      );
      expect(ledger.recordPriced.mock.calls[0]?.[0]?.['surface']).toBe('system');
    });
  });

  it('records the money, closes recovery, re-projects and enqueues the PDF archive', async () => {
    const { handler, subscriptions, ledger, dunning, lifecycle, queues } = build();
    subscriptions.seed();

    await handler.handle('invoice.paid', stripeEvent('invoice.paid', invoiceObject()));

    const entry = ledger.recordPriced.mock.calls[0]?.[0];
    expect(entry?.['amount']).toBe(1_000);
    expect(entry?.['stream']).toBe('subscription_consumer');
    // P92a · attributed where it was sold, to the plan it charged for.
    expect(entry?.['region']).toBe('GB');
    expect(entry?.['planId']).toBe(PREMIUM_PLAN);
    expect(entry?.['providerRef']).toBe('pi_1');
    // Feature map §28's "taxes": `total_taxes[]`, summed.
    expect(entry?.['taxAmount']).toBe(80);

    expect(dunning.onPaymentSucceeded).toHaveBeenCalledWith('row-1');
    expect(lifecycle.project).toHaveBeenCalledWith('row-1');
    expect(queues.jobs[0]?.queue).toBe('invoice');
  });

  it('records the customer credit Stripe applied', async () => {
    // `starting_balance - ending_balance`, floored at zero — a *negative*
    // difference means the invoice added to the balance rather than drawing on
    // it, which is not a credit applied.
    const { handler, subscriptions, invoices } = build();
    subscriptions.seed();

    await handler.handle('invoice.paid', stripeEvent('invoice.paid', invoiceObject()));

    const upserted = invoices.upsert.mock.calls[0]?.[0];
    expect(upserted?.['creditAmount']).toBe(0);

    await handler.handle(
      'invoice.paid',
      stripeEvent('invoice.paid', invoiceObject({ starting_balance: 500, ending_balance: 0 })),
    );
    const second = invoices.upsert.mock.calls[1]?.[0];
    expect(second?.['creditAmount']).toBe(500);
  });

  it('records a failed attempt as its own terminal ledger row and opens recovery', async () => {
    // One row per attempt, which is why `failed` is terminal in the state
    // machine: three attempts leave three rows rather than one overwritten one.
    const { handler, subscriptions, ledger, dunning } = build();
    subscriptions.seed();

    await handler.handle(
      'invoice.payment_failed',
      stripeEvent('invoice.payment_failed', invoiceObject({ status: 'open', amount_paid: 0 })),
    );

    const entry = ledger.recordPriced.mock.calls[0]?.[0];
    expect(entry?.['status']).toBe('failed');
    // P92a · a failed attempt is attributed like the charge it tried to be —
    // before, it had no payer and no stream.
    expect(entry?.['payerId']).toBe(ALICE);
    expect(entry?.['stream']).toBe('subscription_consumer');
    expect(entry?.['region']).toBe('GB');
    expect(entry?.['planId']).toBe(PREMIUM_PLAN);
    expect(dunning.onPaymentFailed).toHaveBeenCalledOnce();
  });

  it('attributes a renewal of a row older than its region to the billing country', async () => {
    const { handler, subscriptions, ledger, billing } = build();
    subscriptions.seed({ region: null });

    await handler.handle('invoice.paid', stripeEvent('invoice.paid', invoiceObject()));

    expect(billing.findProfile).toHaveBeenCalledWith(ALICE);
    expect(ledger.recordPriced.mock.calls[0]?.[0]?.['region']).toBe('FR');
  });

  it('records no stream for a plan whose audience it cannot resolve', async () => {
    // Unattributed revenue is shown as unattributed rather than silently filed
    // under the consumer rate.
    const { handler, subscriptions, ledger } = build();
    subscriptions.seed({ planId: '00000000-2626-4626-8626-777777777777' } as never);

    await handler.handle('invoice.paid', stripeEvent('invoice.paid', invoiceObject()));

    const entry = ledger.recordPriced.mock.calls[0]?.[0];
    expect(entry?.['stream']).toBeNull();
  });

  it('drops an invoice naming a subscription this platform has no row for', async () => {
    const { handler, ledger } = build();
    await handler.handle('invoice.paid', stripeEvent('invoice.paid', invoiceObject()));
    expect(ledger.recordPriced).not.toHaveBeenCalled();
  });
});

/* --------------------------------------------------- account.* and payout.* */

/** The account handler and the Connect service it drives. */
function buildAccountHandler() {
  const connect = {
    applyAccountUpdate: vi.fn(async () => undefined),
    recordPayout: vi.fn(async () => undefined),
  };
  return { handler: new AccountWebhookHandler(connect as never), connect };
}

describe('account.updated and payout.*', () => {
  it('applies the payload rather than re-fetching it', async () => {
    // A batch of a hundred accounts updated at once would otherwise be a
    // hundred API calls for data Stripe just sent.
    const { handler, connect } = buildAccountHandler();

    await handler.handleAccountUpdated(
      stripeEvent('account.updated', {
        id: 'acct_1',
        charges_enabled: true,
        payouts_enabled: false,
        details_submitted: true,
        default_currency: 'usd',
        requirements: { currently_due: ['external_account'] },
      }),
    );

    expect(connect.applyAccountUpdate).toHaveBeenCalledWith({
      stripeAccountId: 'acct_1',
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: true,
      currentlyDue: ['external_account'],
      defaultCurrency: 'USD',
    });
  });

  it('reads the connected account from the envelope, not the payout object', async () => {
    // A Connect event carries the account in the envelope's `account` field;
    // the payout object is the connected account's own view and has no
    // reference back to it.
    const { handler, connect } = buildAccountHandler();

    await handler.handlePayout(
      'payout.paid',
      stripeEvent(
        'payout.paid',
        { id: 'po_1', amount: 5_000, currency: 'usd', status: 'paid', arrival_date: 1_800_000_000 },
        { account: 'acct_1' },
      ),
    );

    expect(connect.recordPayout).toHaveBeenCalledWith(
      expect.objectContaining({ stripeAccountId: 'acct_1', stripePayoutId: 'po_1', amount: 5_000 }),
    );
  });

  it('drops a payout event with no connected account rather than guessing', async () => {
    const { handler, connect } = buildAccountHandler();
    await handler.handlePayout('payout.paid', stripeEvent('payout.paid', { id: 'po_1' }));
    expect(connect.recordPayout).not.toHaveBeenCalled();
  });

  it('maps an unknown payout status to pending rather than failing the insert', async () => {
    // The column is CHECK-constrained; an unmapped status from a future API
    // version would fail the insert and make Stripe retry for three days.
    const { handler, connect } = buildAccountHandler();

    await handler.handlePayout(
      'payout.updated',
      stripeEvent(
        'payout.updated',
        { id: 'po_2', amount: 1, currency: 'usd', status: 'reversed' },
        {
          account: 'acct_1',
        },
      ),
    );

    expect(connect.recordPayout).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending' }),
    );
  });
});
