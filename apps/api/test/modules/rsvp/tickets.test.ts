/**
 * `RSVP-4` — the decisions P86b makes before and around a card (ADR-104).
 *
 * The services are built here on narrow stubs rather than on `rsvp-fakes`'
 * harness, because what is under test is not the RSVP state machine: it is
 * which refusal comes first, what the ledger is told, and in what order.
 * `packages/contracts/test/tickets.test.ts` owns the arithmetic.
 */

import { describe, expect, it, vi } from 'vitest';

import { TicketCatalogueService } from '../../../src/modules/rsvp/tickets/ticket-catalogue.service.js';
import { TicketCheckoutService } from '../../../src/modules/rsvp/tickets/ticket-checkout.service.js';
import { TicketBillingRejectedError } from '../../../src/modules/commerce/tickets/ticket-billing.port.js';
import { TicketOrderService } from '../../../src/modules/rsvp/tickets/ticket-order.service.js';
import { TicketViewsService } from '../../../src/modules/rsvp/tickets/ticket-views.service.js';
import { RsvpRejectedError } from '../../../src/modules/rsvp/rsvp-errors.js';
import type { EventRsvpFacts } from '../../../src/modules/event/rsvps/event-rsvps.port.js';
import type { RsvpActor } from '../../../src/modules/rsvp/rsvp.types.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000c001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000c001';
const BUYER = 'aaaaaaaa-0000-4000-8000-00000000c002';
const TIER = 'cccccccc-0000-4000-8000-00000000c001';
const NOW = new Date('2026-09-20T12:00:00.000Z');
const STARTS = new Date('2026-10-01T18:00:00.000Z');

function facts(overrides: Partial<EventRsvpFacts> = {}): EventRsvpFacts {
  return {
    eventId: EVENT,
    type: 'standard',
    status: 'published',
    groupId: null,
    organizerUserId: ORGANIZER,
    title: 'A paid evening',
    startsAt: STARTS,
    durationMin: 120,
    timezone: 'Europe/London',
    cancelReason: null,
    isPaid: true,
    currency: 'GBP',
    ...overrides,
  };
}

function actor(userId: string, country?: string): RsvpActor {
  return {
    userId,
    entitlement: { userId, ...(country === undefined ? {} : { country }) },
    flags: { userId, ...(country === undefined ? {} : { country }) },
  };
}

function tierRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TIER,
    eventId: EVENT,
    name: 'Standard',
    description: null,
    currency: 'GBP',
    priceMinor: '2500',
    earlyBirdPriceMinor: null,
    earlyBirdUntil: null,
    quantity: null,
    maxPerOrder: 10,
    salesStartAt: null,
    salesEndAt: null,
    position: 0,
    status: 'on_sale',
    createdBy: ORGANIZER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/* ------------------------------------------------------------- the catalogue */

function catalogueHarness(options: { payable?: boolean; limits?: unknown } = {}) {
  const tiers: Record<string, unknown>[] = [];
  const store = {
    listTiers: vi.fn(async () => tiers),
    countTiers: vi.fn(async () => tiers.length),
    findTier: vi.fn(async (id: string) => tiers.find((tier) => tier['id'] === id) ?? null),
    insertTier: vi.fn(async (tier: Record<string, unknown>) => {
      const row = { ...tierRow(), ...tier, id: `tier-${tiers.length}` };
      tiers.push(row);
      return row;
    }),
    patchTier: vi.fn(async () => undefined),
    deleteTier: vi.fn(async () => undefined),
    tierSold: vi.fn(async () => new Map<string, number>()),
    listPromos: vi.fn(async () => []),
    countPromos: vi.fn(async () => 0),
    findPromoByCode: vi.fn(async () => null),
    insertPromo: vi.fn(async (promo: Record<string, unknown>) => ({
      ...promo,
      id: 'promo-1',
      redeemedCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })),
  };
  const events = {
    factsFor: vi.fn(async () => facts()),
    visibleTo: vi.fn(async () => facts()),
    roleOf: vi.fn(async () => 'editor' as const),
  };
  const payouts = {
    payableAccount: vi.fn(async () =>
      options.payable === false
        ? null
        : {
            ownerType: 'user' as const,
            ownerId: ORGANIZER,
            stripeAccountId: 'acct_1',
            country: 'GB',
            defaultCurrency: 'GBP',
          },
    ),
  };
  const config = {
    get: vi.fn(async (key: string) => {
      if (key === 'ticket.max_tiers_per_event') return 2;
      if (key === 'ticket.max_promo_codes_per_event') return 50;
      if (key === 'ticket.price_limits') {
        if (options.limits === undefined) throw new Error('no row for that key');
        return options.limits;
      }
      return undefined;
    }),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new TicketCatalogueService(
    store as never,
    events as never,
    payouts as never,
    config as never,
    audit as never,
  );
  return { service, store, events, payouts, config, audit, tiers };
}

const TIER_INPUT = {
  name: 'Standard',
  description: null,
  priceMinor: 2_500,
  earlyBirdPriceMinor: null,
  earlyBirdUntil: null,
  quantity: null,
  maxPerOrder: 10,
  salesStartAt: null,
  salesEndAt: null,
  position: 0,
  status: 'draft' as const,
};

describe('the organizer’s catalogue', () => {
  it('refuses a tier on a free event, whatever else is true', async () => {
    const { service, events } = catalogueHarness();
    events.factsFor.mockResolvedValue(facts({ isPaid: false }));
    await expect(service.createTier(actor(ORGANIZER), EVENT, TIER_INPUT)).rejects.toMatchObject({
      reason: 'event_not_paid',
    });
  });

  it('refuses to put a tier on sale when nobody can be paid for it', async () => {
    const { service } = catalogueHarness({ payable: false });
    // A draft is fine — nothing is being sold yet.
    await expect(service.createTier(actor(ORGANIZER), EVENT, TIER_INPUT)).resolves.toMatchObject({
      status: 'draft',
    });
    await expect(
      service.createTier(actor(ORGANIZER), EVENT, { ...TIER_INPUT, status: 'on_sale' }),
    ).rejects.toMatchObject({ reason: 'payouts_unavailable' });
  });

  it('treats an unset ticket.price_limits as no bound at all', async () => {
    const { service, config } = catalogueHarness();
    await expect(
      service.createTier(actor(ORGANIZER), EVENT, { ...TIER_INPUT, priceMinor: 1 }),
    ).resolves.toMatchObject({ priceMinor: 1 });
    expect(config.get).toHaveBeenCalledWith('ticket.price_limits', expect.anything());
  });

  it('applies the bounds an administrator does set, to the early bird as well', async () => {
    const { service } = catalogueHarness({ limits: { minMinor: 500, maxMinor: 5_000 } });
    await expect(
      service.createTier(actor(ORGANIZER), EVENT, { ...TIER_INPUT, priceMinor: 100 }),
    ).rejects.toMatchObject({ reason: 'price_out_of_range' });
    await expect(
      service.createTier(actor(ORGANIZER), EVENT, {
        ...TIER_INPUT,
        priceMinor: 2_500,
        earlyBirdPriceMinor: 100,
        earlyBirdUntil: STARTS.toISOString(),
      }),
    ).rejects.toMatchObject({ reason: 'price_out_of_range' });
  });

  it('refuses more tiers than ticket.max_tiers_per_event', async () => {
    const { service } = catalogueHarness();
    await service.createTier(actor(ORGANIZER), EVENT, TIER_INPUT);
    await service.createTier(actor(ORGANIZER), EVENT, TIER_INPUT);
    await expect(service.createTier(actor(ORGANIZER), EVENT, TIER_INPUT)).rejects.toMatchObject({
      reason: 'too_many_tiers',
    });
  });

  it('refuses to reprice a tier that has sold, and allows everything else', async () => {
    const { service, store, tiers } = catalogueHarness();
    tiers.push(tierRow());
    store.tierSold.mockResolvedValue(new Map([[TIER, 3]]));

    await expect(
      service.updateTier(actor(ORGANIZER), EVENT, TIER, { ...TIER_INPUT, priceMinor: 3_000 }),
    ).rejects.toMatchObject({ reason: 'tier_has_sales' });

    // Taking it off sale is not a reprice, and must always be possible.
    await expect(
      service.updateTier(actor(ORGANIZER), EVENT, TIER, {
        ...TIER_INPUT,
        priceMinor: 2_500,
        status: 'off_sale',
      }),
    ).resolves.toBeDefined();
  });

  it('shows a buyer everything that is not a draft, and an organizer everything', async () => {
    const { service, tiers } = catalogueHarness();
    tiers.push(tierRow(), tierRow({ id: 'draft-1', status: 'draft' }));
    expect(await service.publicTiers(BUYER, EVENT)).toHaveLength(1);
    expect(await service.tiers(actor(ORGANIZER), EVENT)).toHaveLength(2);
  });
});

/* --------------------------------------------------------------- the checkout */

function checkoutHarness(
  options: {
    tiers?: Record<string, unknown>[];
    promo?: Record<string, unknown> | null;
    feeExempt?: boolean;
    flagOn?: boolean;
    frozen?: boolean;
    configured?: boolean;
    capacity?: number;
    ledgerThrows?: boolean;
  } = {},
) {
  const tiers = options.tiers ?? [tierRow()];
  const inserted: Record<string, unknown>[] = [];
  const store = {
    transaction: vi.fn(async (work: (m: unknown) => Promise<unknown>) => work({})),
    listTiers: vi.fn(async () => tiers),
    tierSold: vi.fn(async () => new Map<string, number>()),
    findPromoByCode: vi.fn(async () => options.promo ?? null),
    findPromo: vi.fn(async () => options.promo ?? null),
    promoUses: vi.fn(async () => ({ total: 0, byUser: 0 })),
    insertOrder: vi.fn(async (_m: unknown, order: Record<string, unknown>) => {
      const row = {
        ...order,
        id: 'order-1',
        status: 'pending',
        createdAt: NOW,
        refundedMinor: '0',
      };
      inserted.push(row);
      return row;
    }),
    patchOrder: vi.fn(async () => undefined),
    linesOf: vi.fn(async () => []),
  };
  const rsvps = {
    lockEvent: vi.fn(async () => undefined),
    settingsFor: vi.fn(async () => ({
      capacity: options.capacity ?? 100,
      opensAt: new Date('2026-01-01T00:00:00.000Z'),
      closesAt: STARTS,
    })),
    headcount: vi.fn(async () => 0),
  };
  const orders = { abandon: vi.fn(async () => true) };
  const timers = { scheduleSettle: vi.fn(async () => true) };
  const events = { visibleTo: vi.fn(async () => facts()) };
  const payouts = {
    payableAccount: vi.fn(async () => ({
      ownerType: 'user' as const,
      ownerId: ORGANIZER,
      stripeAccountId: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
    })),
  };
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    record: vi.fn(async (entry: Record<string, unknown>) => {
      if (options.ledgerThrows === true) throw new Error('ledger down');
      recorded.push(entry);
      return { id: 'tx-1' };
    }),
    advance: vi.fn(async () => null),
  };
  const intents: Record<string, unknown>[] = [];
  const stripe = {
    isConfigured: vi.fn(() => options.configured !== false),
    createPaymentIntent: vi.fn(async (args: Record<string, unknown>) => {
      intents.push(args);
      return { id: 'pi_1', status: 'requires_payment_method', clientSecret: 'pi_1_secret' };
    }),
  };
  const resolvedFees: { region?: string; base?: number }[] = [];
  const fees = {
    resolveFee: vi.fn(async (query: { region?: string }, base: number) => {
      resolvedFees.push({ ...(query.region === undefined ? {} : { region: query.region }), base });
      // A tenth in GB, nothing anywhere else — enough to see the region carried.
      const feeAmount = query.region === 'GB' ? Math.round(base / 10) : 0;
      return { feeAmount, currency: 'GBP', row: { id: 'fee-gb' } };
    }),
  };
  const restrictions = { isRestricted: vi.fn(async () => options.frozen === true) };
  const config = {
    get: vi.fn(async (key: string) => {
      if (key === 'ticket.checkout_hold_minutes') return 15;
      if (key === 'ticket.max_tickets_per_order') return 20;
      if (key === 'rsvp.max_capacity') return 10_000;
      return undefined;
    }),
  };
  const flags = { isOn: vi.fn(async () => options.flagOn !== false) };
  const resolver = {
    can: vi.fn(async () => ({ allowed: options.feeExempt === true })),
  };
  const rsvpEvents = { ticketOrderUpdated: vi.fn(async () => undefined) };

  const service = new TicketCheckoutService(
    store as never,
    rsvps as never,
    orders as never,
    timers as never,
    events as never,
    payouts as never,
    ledger as never,
    stripe as never,
    fees as never,
    restrictions as never,
    config as never,
    flags as never,
    resolver as never,
    rsvpEvents as never,
  );
  return {
    service,
    store,
    rsvps,
    orders,
    timers,
    ledger,
    stripe,
    fees,
    resolvedFees,
    recorded,
    intents,
    inserted,
    rsvpEvents,
  };
}

const ORDER_INPUT = { lines: [{ tierId: TIER, quantity: 2 }], promoCode: null };

describe('the checkout', () => {
  it('resolves the service fee for the buyer’s own region, on the discounted subtotal', async () => {
    const { service, resolvedFees } = checkoutHarness();
    const quote = await service.quote(actor(BUYER, 'GB'), EVENT, ORDER_INPUT, NOW);
    expect(resolvedFees).toEqual([{ region: 'GB', base: 5_000 }]);
    expect(quote.serviceFeeMinor).toBe(500);
    expect(quote.totalMinor).toBe(5_500);

    const elsewhere = await service.quote(actor(BUYER, 'FR'), EVENT, ORDER_INPUT, NOW);
    expect(elsewhere.serviceFeeMinor).toBe(0);
    expect(elsewhere.totalMinor).toBe(5_000);
  });

  it('waives the fee for a buyer who holds fee.exempt, and says so on the quote', async () => {
    const { service, fees } = checkoutHarness({ feeExempt: true });
    const quote = await service.quote(actor(BUYER, 'GB'), EVENT, ORDER_INPUT, NOW);
    expect(quote.feeExempt).toBe(true);
    expect(quote.serviceFeeMinor).toBe(0);
    // Not resolved at all: an exempt buyer's fee is not a fee of zero that
    // somebody might later report as revenue.
    expect(fees.resolveFee).not.toHaveBeenCalled();
  });

  it('applies a promo code to the eligible lines and charges the rest at face value', async () => {
    const second = tierRow({ id: 'tier-2', name: 'Cheap', priceMinor: '1000' });
    const { service } = checkoutHarness({
      tiers: [tierRow(), second],
      promo: {
        id: 'promo-1',
        code: 'HALF',
        kind: 'pct',
        value: 5_000,
        maxRedemptions: null,
        maxPerUser: 1,
        startsAt: null,
        expiresAt: null,
        tierIds: ['tier-2'],
        active: true,
      },
    });
    const quote = await service.quote(
      actor(BUYER, 'FR'),
      EVENT,
      {
        lines: [
          { tierId: TIER, quantity: 1 },
          { tierId: 'tier-2', quantity: 2 },
        ],
        promoCode: 'HALF',
      },
      NOW,
    );
    expect(quote.subtotalMinor).toBe(2_500 + 2_000);
    expect(quote.discountMinor).toBe(1_000);
    expect(quote.promoRejection).toBeNull();
  });

  it('carries a bad code as a rejection rather than refusing the quote', async () => {
    const { service } = checkoutHarness({ promo: null });
    const quote = await service.quote(
      actor(BUYER, 'FR'),
      EVENT,
      { ...ORDER_INPUT, promoCode: 'NOPE' },
      NOW,
    );
    expect(quote.promoRejection).toBe('unknown');
    expect(quote.discountMinor).toBe(0);
  });

  it('refuses when ticketing is switched off in this buyer’s context', async () => {
    const { service } = checkoutHarness({ flagOn: false });
    await expect(service.quote(actor(BUYER), EVENT, ORDER_INPUT, NOW)).rejects.toMatchObject({
      reason: 'ticketing_unavailable',
    });
  });

  it('refuses a frozen account, and a deployment with no Stripe key', async () => {
    await expect(
      checkoutHarness({ frozen: true }).service.quote(actor(BUYER), EVENT, ORDER_INPUT, NOW),
    ).rejects.toMatchObject({ reason: 'capability' });
    await expect(
      checkoutHarness({ configured: false }).service.quote(actor(BUYER), EVENT, ORDER_INPUT, NOW),
    ).rejects.toMatchObject({ reason: 'payments_unavailable' });
  });

  it('refuses a tier that is not on sale, and one that has run out', async () => {
    const off = checkoutHarness({ tiers: [tierRow({ status: 'off_sale' })] });
    await expect(off.service.quote(actor(BUYER), EVENT, ORDER_INPUT, NOW)).rejects.toMatchObject({
      reason: 'tier_not_on_sale',
    });

    const soldOut = checkoutHarness({ tiers: [tierRow({ quantity: 3 })] });
    soldOut.store.tierSold.mockResolvedValue(new Map([[TIER, 2]]));
    await expect(
      soldOut.service.checkout(actor(BUYER), EVENT, ORDER_INPUT, NOW),
    ).rejects.toMatchObject({ reason: 'tier_sold_out' });
  });

  it('counts the event’s places under the lock and refuses a full one', async () => {
    const full = checkoutHarness({ capacity: 3 });
    full.rsvps.headcount.mockResolvedValue(2);
    await expect(
      full.service.checkout(actor(BUYER), EVENT, ORDER_INPUT, NOW),
    ).rejects.toMatchObject({ reason: 'capacity_reached' });
    expect(full.rsvps.lockEvent).toHaveBeenCalled();
  });

  it('records the ledger row before the PaymentIntent, and cites the order on it', async () => {
    const { service, recorded, intents, ledger, stripe } = checkoutHarness();
    const result = await service.checkout(actor(BUYER, 'GB'), EVENT, ORDER_INPUT, NOW);

    expect(ledger.record.mock.invocationCallOrder[0]).toBeLessThan(
      stripe.createPaymentIntent.mock.invocationCallOrder[0] as number,
    );
    expect(recorded[0]).toMatchObject({
      type: 'ticket',
      stream: 'ticket_fee',
      status: 'pending',
      amount: 5_500,
      feeAmount: 500,
      region: 'GB',
      eventId: EVENT,
    });
    // The metadata the webhook's race claim reads back.
    expect(intents[0]).toMatchObject({
      metadata: expect.objectContaining({
        jeiger_transaction_id: 'tx-1',
        jeiger_ticket_order_id: 'order-1',
      }),
    });
    expect(result.clientSecret).toBe('pi_1_secret');
  });

  it('abandons the order when the ledger cannot record it', async () => {
    const { service, orders, stripe } = checkoutHarness({ ledgerThrows: true });
    await expect(service.checkout(actor(BUYER), EVENT, ORDER_INPUT, NOW)).rejects.toThrow(
      'ledger down',
    );
    expect(orders.abandon).toHaveBeenCalledWith('order-1', 'ledger_failed');
    // Nothing reached Stripe, so nobody was charged for an order that is gone.
    expect(stripe.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('holds the places it is for, and schedules the settle at the same instant', async () => {
    const { service, inserted, timers } = checkoutHarness();
    await service.checkout(actor(BUYER), EVENT, ORDER_INPUT, NOW);
    const hold = inserted[0]?.['holdExpiresAt'] as Date;
    expect(hold.getTime()).toBe(NOW.getTime() + 15 * 60_000);
    expect(timers.scheduleSettle).toHaveBeenCalledWith('order-1', hold);
  });
});

/* ------------------------------------------------------------------ settling */

function orderHarness(
  options: { status?: string; chargeStatus?: string; refundFee?: boolean } = {},
) {
  const order = {
    id: 'order-1',
    eventId: EVENT,
    buyerUserId: BUYER,
    status: options.status ?? 'pending',
    currency: 'GBP',
    region: 'GB',
    quantity: 2,
    subtotalMinor: '5000',
    discountMinor: '0',
    serviceFeeMinor: '500',
    totalMinor: '5500',
    refundedMinor: '0',
    promoCodeId: null,
    promoCode: null,
    transactionId: 'tx-1',
    holdExpiresAt: new Date(NOW.getTime() + 60_000),
    paidAt: null,
    createdAt: NOW,
  };
  const transitions: unknown[][] = [];
  const store = {
    transaction: vi.fn(async (work: (m: unknown) => Promise<unknown>) => work({})),
    findOrder: vi.fn(async () => order),
    findOrderForUpdate: vi.fn(async () => order),
    transitionOrder: vi.fn(async (...args: unknown[]) => {
      transitions.push(args);
    }),
    settledTicketsFor: vi.fn(async () => (options.status === 'paid' ? 2 : 0)),
    recountPromo: vi.fn(async () => undefined),
    openPayout: vi.fn(async () => undefined),
    findPayout: vi.fn(async () => null),
    patchOrder: vi.fn(async () => undefined),
    lapsedHolds: vi.fn(async () => []),
  };
  const rsvps = {
    lockEvent: vi.fn(async () => undefined),
    find: vi.fn(async () => undefined),
    insert: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
  };
  const ledger = {
    findById: vi.fn(async () => ({ id: 'tx-1', status: options.chargeStatus ?? 'pending' })),
    recordReversal: vi.fn(async () => ({ id: 'tx-refund' })),
  };
  const events = {
    factsFor: vi.fn(async () => facts()),
    roleOf: vi.fn(async () => 'editor' as const),
  };
  const config = {
    get: vi.fn(async (key: string) => {
      if (key === 'ticket.service_fee_refundable') return options.refundFee !== false;
      if (key === 'ticket.payout_delay_hours') return 0;
      return undefined;
    }),
  };
  const notifier = {
    ticketPurchased: vi.fn(async () => undefined),
    ticketRefunded: vi.fn(async () => undefined),
  };
  const rsvpEvents = { ticketOrderUpdated: vi.fn(async () => undefined) };
  const timers = { schedulePayout: vi.fn(async () => true) };
  const billing = {
    refund: vi.fn(async (request: { amount: number }) => ({
      refundTransactionId: 'tx-refund',
      amount: request.amount,
    })),
  };

  const service = new TicketOrderService(
    store as never,
    rsvps as never,
    timers as never,
    events as never,
    ledger as never,
    config as never,
    notifier as never,
    rsvpEvents as never,
    billing as never,
  );
  return {
    service,
    store,
    rsvps,
    ledger,
    billing,
    events,
    notifier,
    rsvpEvents,
    transitions,
    order,
  };
}

describe('settling an order', () => {
  it('does nothing while the charge is still in flight', async () => {
    const { service, transitions } = orderHarness({ chargeStatus: 'pending' });
    expect(await service.settle('order-1', NOW)).toBe(false);
    expect(transitions).toHaveLength(0);
  });

  it('gives the places when the money arrives, and the party is the tickets', async () => {
    const harness = orderHarness({ chargeStatus: 'succeeded' });
    harness.store.settledTicketsFor.mockResolvedValue(2);
    expect(await harness.service.settle('order-1', NOW)).toBe(true);
    expect(harness.rsvps.lockEvent).toHaveBeenCalled();
    expect(harness.rsvps.insert).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'going', guests: 1, userId: BUYER }),
      expect.anything(),
    );
    expect(harness.notifier.ticketPurchased).toHaveBeenCalled();
  });

  it('is idempotent: a redelivery finds a settled order and moves nothing', async () => {
    const harness = orderHarness({ status: 'paid', chargeStatus: 'succeeded' });
    expect(await harness.service.settle('order-1', NOW)).toBe(false);
    expect(harness.transitions).toHaveLength(0);
  });

  it('closes an order whose charge failed', async () => {
    const harness = orderHarness({ chargeStatus: 'failed' });
    expect(await harness.service.settle('order-1', NOW)).toBe(true);
    expect(harness.transitions[0]?.[2]).toBe('cancelled');
  });

  it('asks the ledger before cancelling a lapsed hold, so paid money is never abandoned', async () => {
    const harness = orderHarness({ chargeStatus: 'succeeded' });
    harness.store.lapsedHolds.mockResolvedValue([harness.order as never]);
    expect(await harness.service.sweepHolds(NOW, 10)).toBe(1);
    // It settled rather than cancelling: the transition is `paid`.
    expect(harness.transitions[0]?.[2]).toBe('paid');
  });
});

describe('refunding', () => {
  it('returns the service fee with the ticket by default', async () => {
    const harness = orderHarness({ status: 'paid' });
    await harness.service.refund(
      EVENT,
      'order-1',
      { type: 'organizer', id: ORGANIZER },
      'cancelled',
      NOW,
    );
    expect(harness.billing.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5_500, transactionId: 'tx-1', surface: 'dashboard' }),
    );
    // Never a bare `pending` reversal that nothing sends to Stripe (q1033).
    expect(harness.ledger.recordReversal).not.toHaveBeenCalled();
  });

  it('keeps it when ticket.service_fee_refundable says so', async () => {
    const harness = orderHarness({ status: 'paid', refundFee: false });
    await harness.service.refund(EVENT, 'order-1', { type: 'admin', id: ORGANIZER }, 'admin', NOW);
    expect(harness.billing.refund).toHaveBeenCalledWith(expect.objectContaining({ amount: 5_000 }));
  });

  it('asks Stripe before the transition, so a refusal leaves a paid order', async () => {
    const harness = orderHarness({ status: 'paid' });
    await harness.service.refund(EVENT, 'order-1', { type: 'admin', id: ORGANIZER }, 'admin', NOW);
    expect(harness.billing.refund.mock.invocationCallOrder[0]).toBeLessThan(
      harness.store.transitionOrder.mock.invocationCallOrder[0] as number,
    );
  });

  it.each([
    ['not_configured', 'payments_unavailable'],
    ['not_refundable', 'order_not_refundable'],
  ] as const)('answers Stripe refusing (%s) as %s, and moves nothing', async (reason, answered) => {
    const refused = orderHarness({ status: 'paid' });
    refused.billing.refund.mockRejectedValueOnce(new TicketBillingRejectedError(reason, 'no'));
    await expect(
      refused.service.refund(EVENT, 'order-1', { type: 'admin', id: ORGANIZER }, 'x', NOW),
    ).rejects.toMatchObject({ reason: answered });
    expect(refused.transitions).toHaveLength(0);
    expect(refused.notifier.ticketRefunded).not.toHaveBeenCalled();
  });

  it('refuses an order that has not been paid for', async () => {
    const harness = orderHarness({ status: 'pending' });
    await expect(
      harness.service.refund(EVENT, 'order-1', { type: 'admin', id: ORGANIZER }, 'admin', NOW),
    ).rejects.toBeInstanceOf(RsvpRejectedError);
  });

  it('answers 404, not 403, for an order on an event this organizer does not run', async () => {
    const harness = orderHarness({ status: 'paid' });
    harness.events.roleOf.mockResolvedValue('none' as never);
    await expect(
      harness.service.refund(EVENT, 'order-1', { type: 'organizer', id: BUYER }, 'x', NOW),
    ).rejects.toMatchObject({ reason: 'order_not_found' });

    // And for an order that belongs to another event, whatever the role says.
    harness.events.roleOf.mockResolvedValue('editor' as never);
    await expect(
      harness.service.refund('other', 'order-1', { type: 'admin', id: ORGANIZER }, 'x', NOW),
    ).rejects.toMatchObject({ reason: 'order_not_found' });
  });
});

/* ------------------------------------------------------------- the money page */

describe('the organizer’s sales figures', () => {
  function salesHarness(orders: Record<string, unknown>[]) {
    const store = {
      ordersFor: vi.fn(async () => orders),
      findPayout: vi.fn(async () => null),
    };
    const payouts = { blockedReason: vi.fn(async () => 'nothing_owed' as const) };
    const events = {
      factsFor: vi.fn(async () => facts()),
      roleOf: vi.fn(async () => 'editor' as const),
    };
    const names = { displayNamesOf: vi.fn(async () => new Map<string, string>()) };
    return new TicketViewsService(
      store as never,
      { settle: vi.fn(async () => false) } as never,
      payouts as never,
      events as never,
      names as never,
    );
  }

  const orderRow = (status: string, overrides: Record<string, unknown> = {}) => ({
    id: `order-${status}`,
    eventId: EVENT,
    buyerUserId: BUYER,
    status,
    currency: 'GBP',
    quantity: 2,
    subtotalMinor: '5000',
    discountMinor: '0',
    serviceFeeMinor: '500',
    totalMinor: '5500',
    refundedMinor: '0',
    promoCode: null,
    paidAt: NOW,
    createdAt: NOW,
    ...overrides,
  });

  it('counts a refund once, not twice', async () => {
    // The whole of this test: a refunded order is already out of `grossMinor`,
    // so subtracting `refundedMinor` from it again made one refund read as two
    // and could take a page with real sales on it to zero.
    const views = salesHarness([orderRow('paid'), orderRow('refunded', { refundedMinor: '5500' })]);
    const summary = await views.salesFor(actor(ORGANIZER), EVENT);
    expect(summary.grossMinor).toBe(5_000);
    expect(summary.refundedMinor).toBe(5_500);
    expect(summary.ticketsSold).toBe(2);
  });

  it('counts a disputed order as collected, and a pending one as neither', async () => {
    const views = salesHarness([
      orderRow('disputed'),
      orderRow('pending', { paidAt: null }),
      orderRow('cancelled', { paidAt: null }),
    ]);
    const summary = await views.salesFor(actor(ORGANIZER), EVENT);
    // The card network has not decided, so the money is still collected.
    expect(summary.grossMinor).toBe(5_000);
    expect(summary.disputedOrders).toBe(1);
    expect(summary.pendingOrders).toBe(1);
    expect(summary.ticketsSold).toBe(2);
  });

  it('says a payout nobody has been sent is null, never zero', async () => {
    const views = salesHarness([orderRow('paid')]);
    const summary = await views.salesFor(actor(ORGANIZER), EVENT);
    expect(summary.payoutMinor).toBeNull();
    expect(summary.payoutStatus).toBe('none');
    expect(summary.payoutBlockedReason).toBe('nothing_owed');
  });
});
