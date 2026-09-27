/**
 * `TicketPayoutService` — paying the organizer once per event (ADR-104).
 *
 * The service never throws: every outcome is the payout row. So each test
 * asserts what the row was patched to, what the ledger and Stripe were told,
 * and that a stale job, a row already in flight, or a blocked event moves no
 * money.
 */

import { describe, expect, it, vi } from 'vitest';

import { TicketPayoutService } from '../../../src/modules/rsvp/tickets/ticket-payout.service.js';
import type { EventRsvpFacts } from '../../../src/modules/event/rsvps/event-rsvps.port.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000d001';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000d001';
const NOW = new Date('2026-10-05T12:00:00.000Z');
const DUE = new Date('2026-10-04T12:00:00.000Z');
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

interface Options {
  row?: Record<string, unknown> | null;
  facts?: EventRsvpFacts | undefined;
  payable?: boolean;
  orders?: { status: string }[];
  proceeds?: number;
  currency?: string | null;
  ledgerThrows?: unknown;
  stripeThrows?: unknown;
}

function payoutRow(overrides: Record<string, unknown> = {}) {
  return {
    eventId: EVENT,
    organizerUserId: ORGANIZER,
    currency: 'GBP',
    status: 'none',
    amountMinor: null,
    transactionId: null,
    paidOutAt: null,
    failureReason: null,
    payoutDueAt: DUE,
    ...overrides,
  };
}

function harness(options: Options = {}) {
  const row = options.row === undefined ? payoutRow() : options.row;
  const patches: Record<string, unknown>[] = [];
  const store = {
    transaction: vi.fn(async (work: (m: unknown) => Promise<unknown>) => work({})),
    findPayout: vi.fn(async () => row),
    findPayoutForUpdate: vi.fn(async () => row),
    patchPayout: vi.fn(async (_m: unknown, _id: string, patch: Record<string, unknown>) => {
      patches.push(patch);
    }),
    proceedsFor: vi.fn(async () => ({
      proceeds: options.proceeds ?? 5_000,
      currency: options.currency === undefined ? 'GBP' : options.currency,
    })),
    ordersFor: vi.fn(async () => options.orders ?? [{ status: 'paid' }]),
    duePayouts: vi.fn(async () => [row, row].filter((r) => r !== null)),
  };
  const timers = { schedulePayout: vi.fn(async () => undefined) };
  const events = {
    factsFor: vi.fn(async () => ('facts' in options ? options.facts : facts())),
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
  const ledger = {
    record: vi.fn(async () => {
      if (options.ledgerThrows !== undefined) throw options.ledgerThrows;
      return { id: 'tx-1' };
    }),
    advance: vi.fn(async () => undefined),
  };
  const stripe = {
    createTransfer: vi.fn(async () => {
      if (options.stripeThrows !== undefined) throw options.stripeThrows;
      return { id: 'tr_1' };
    }),
  };
  const config = { get: vi.fn(async () => 48) };
  const notifier = { ticketPayoutSent: vi.fn(async () => undefined) };
  const service = new TicketPayoutService(
    store as never,
    timers as never,
    events as never,
    payouts as never,
    ledger as never,
    stripe as never,
    config as never,
    notifier as never,
  );
  return { service, store, timers, events, payouts, ledger, stripe, config, notifier, patches };
}

describe('TicketPayoutService.execute', () => {
  it('pays the proceeds once, keyed on the event, and tells the organizer', async () => {
    const h = harness();
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
    expect(h.ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'payout', amount: 5_000, feeAmount: 0, currency: 'GBP' }),
    );
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: 'acct_1',
        amount: 5_000,
        idempotencyKey: `ticket-payout:${EVENT}`,
      }),
    );
    expect(h.ledger.advance).toHaveBeenCalledWith('tx-1', 'succeeded', 'tr_1');
    expect(h.patches).toEqual([
      { status: 'pending', failureReason: null },
      { transactionId: 'tx-1', amountMinor: '5000' },
      { status: 'paid', paidOutAt: NOW, failureReason: null },
    ]);
    expect(h.notifier.ticketPayoutSent).toHaveBeenCalledWith(facts(), ORGANIZER, 5_000, 'GBP');
  });

  it('does nothing without a row, while one is in flight, or before it is due', async () => {
    expect(await harness({ row: null }).service.execute(EVENT, NOW)).toBe(false);
    expect(
      await harness({ row: payoutRow({ status: 'pending' }) }).service.execute(EVENT, NOW),
    ).toBe(false);
    expect(await harness({ row: payoutRow({ status: 'paid' }) }).service.execute(EVENT, NOW)).toBe(
      false,
    );
    const early = harness();
    expect(await early.service.execute(EVENT, new Date(DUE.getTime() - 1))).toBe(false);
    expect(early.patches).toEqual([]);
  });

  it('retries a failed row', async () => {
    const h = harness({ row: payoutRow({ status: 'failed', transactionId: 'tx-0' }) });
    expect(await h.service.execute(EVENT, NOW)).toBe(true);
  });

  it('puts a blocked event back — none without a transaction, failed with one', async () => {
    const h = harness({ orders: [{ status: 'disputed' }] });
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    expect(h.patches.at(-1)).toEqual({ status: 'none', failureReason: 'payouts_disabled' });

    const retried = harness({
      row: payoutRow({ status: 'failed', transactionId: 'tx-0' }),
      payable: false,
    });
    expect(await retried.service.execute(EVENT, NOW)).toBe(false);
    expect(retried.patches.at(-1)).toEqual({
      status: 'failed',
      failureReason: 'no_payout_account',
    });
    expect(retried.ledger.record).not.toHaveBeenCalled();
  });

  it('refuses when the facts vanish between the check and the transfer', async () => {
    const h = harness();
    h.events.factsFor
      .mockResolvedValueOnce(facts())
      .mockResolvedValueOnce(facts({ organizerUserId: null }));
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    expect(h.patches.at(-1)).toEqual({ status: 'none', failureReason: 'no_payout_account' });
  });

  it('owes nothing when the currency cannot be read', async () => {
    const h = harness({ currency: null });
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    expect(h.patches.at(-1)).toEqual({ status: 'none', failureReason: 'nothing_owed' });

    const failedBefore = harness({
      row: payoutRow({ status: 'failed', transactionId: 'tx-0' }),
      currency: null,
    });
    expect(await failedBefore.service.execute(EVENT, NOW)).toBe(false);
    expect(failedBefore.patches.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('records a ledger failure on the row without throwing', async () => {
    const h = harness({ ledgerThrows: new Error('ledger down') });
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    expect(h.stripe.createTransfer).not.toHaveBeenCalled();
    // The row still has no transaction, so the state is still `none`.
    expect(h.patches.at(-1)).toEqual({ status: 'none', failureReason: 'ledger down' });
  });

  it('records a transfer failure as failed, truncated, and a non-Error as unknown', async () => {
    const h = harness({
      row: payoutRow({ transactionId: 'tx-0' }),
      stripeThrows: new Error('x'.repeat(300)),
    });
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    const last = h.patches.at(-1) as { status: string; failureReason: string };
    expect(last.status).toBe('failed');
    expect(last.failureReason).toHaveLength(200);

    const odd = harness({ stripeThrows: 'nope' });
    expect(await odd.service.execute(EVENT, NOW)).toBe(false);
    expect(odd.patches.at(-1)).toMatchObject({ failureReason: 'unknown error' });
  });

  it('does not notify when the facts were never there', async () => {
    const h = harness();
    // The block check reads facts, then the transfer reads them again.
    h.events.factsFor.mockResolvedValueOnce(facts()).mockResolvedValueOnce(undefined);
    expect(await h.service.execute(EVENT, NOW)).toBe(false);
    expect(h.notifier.ticketPayoutSent).not.toHaveBeenCalled();
  });
});

describe('TicketPayoutService.blockedReason', () => {
  it('answers each block in order', async () => {
    expect(await harness({ facts: undefined }).service.blockedReason(EVENT)).toBe(
      'no_payout_account',
    );
    expect(await harness({ payable: false }).service.blockedReason(EVENT)).toBe(
      'no_payout_account',
    );
    expect(
      await harness({ orders: [{ status: 'paid' }, { status: 'disputed' }] }).service.blockedReason(
        EVENT,
      ),
    ).toBe('payouts_disabled');
    expect(await harness({ proceeds: 0 }).service.blockedReason(EVENT)).toBe('nothing_owed');
    expect(await harness().service.blockedReason(EVENT)).toBeNull();
  });
});

describe('TicketPayoutService.payoutDue and sweep', () => {
  it('a job for another instant does nothing', async () => {
    expect(
      await harness({ row: null }).service.payoutDue({ eventId: EVENT, dueAt: DUE.getTime() }, NOW),
    ).toBe(false);
    const stale = harness();
    expect(await stale.service.payoutDue({ eventId: EVENT, dueAt: DUE.getTime() + 1 }, NOW)).toBe(
      false,
    );
    expect(stale.ledger.record).not.toHaveBeenCalled();
    expect(await harness().service.payoutDue({ eventId: EVENT, dueAt: DUE.getTime() }, NOW)).toBe(
      true,
    );
  });

  it('the sweep counts what it paid', async () => {
    const h = harness();
    // The second attempt finds the same row and pays again in this fake; the
    // count is what the sweep reports.
    expect(await h.service.sweep(NOW, 10)).toBe(2);
    const none = harness({ row: null });
    expect(await none.service.sweep(NOW, 10)).toBe(0);
  });
});

describe('TicketPayoutService.reschedule', () => {
  it('leaves a paid, pending or missing payout alone', async () => {
    for (const row of [null, payoutRow({ status: 'paid' }), payoutRow({ status: 'pending' })]) {
      const h = harness({ row });
      // oxlint-disable-next-line no-await-in-loop -- one harness per case, in order
      await h.service.reschedule(EVENT, NOW);
      expect(h.timers.schedulePayout).not.toHaveBeenCalled();
    }
    const gone = harness({ facts: undefined });
    await gone.service.reschedule(EVENT, NOW);
    expect(gone.timers.schedulePayout).not.toHaveBeenCalled();
  });

  it('moves the payout to the new end plus the delay, and schedules it', async () => {
    const h = harness();
    await h.service.reschedule(EVENT, NOW);
    const expected = new Date(STARTS.getTime() + 120 * 60_000 + 48 * 3_600_000);
    expect(h.patches).toEqual([{ payoutDueAt: expected }]);
    expect(h.timers.schedulePayout).toHaveBeenCalledWith(EVENT, expected, NOW);
  });

  it('measures from now when the event has no start, and skips an unchanged instant', async () => {
    const h = harness({ facts: facts({ startsAt: null, durationMin: null }) });
    await h.service.reschedule(EVENT, NOW);
    expect(h.patches).toEqual([{ payoutDueAt: new Date(NOW.getTime() + 48 * 3_600_000) }]);

    const noDuration = harness({ facts: facts({ durationMin: null }) });
    await noDuration.service.reschedule(EVENT, NOW);
    expect(noDuration.patches).toEqual([
      { payoutDueAt: new Date(STARTS.getTime() + 48 * 3_600_000) },
    ]);

    const same = new Date(STARTS.getTime() + 120 * 60_000 + 48 * 3_600_000);
    const unchanged = harness({ row: payoutRow({ payoutDueAt: same }) });
    await unchanged.service.reschedule(EVENT, NOW);
    expect(unchanged.patches).toEqual([]);
    expect(unchanged.timers.schedulePayout).not.toHaveBeenCalled();
  });

  it('defaults now to the moment of the call', async () => {
    const h = harness({ row: payoutRow({ payoutDueAt: new Date('2000-01-01T00:00:00Z') }) });
    await h.service.reschedule(EVENT);
    expect(h.timers.schedulePayout).toHaveBeenCalled();
    expect(await harness({ row: null }).service.execute(EVENT)).toBe(false);
    expect(await harness({ row: null }).service.payoutDue({ eventId: EVENT, dueAt: 0 })).toBe(
      false,
    );
  });
});
