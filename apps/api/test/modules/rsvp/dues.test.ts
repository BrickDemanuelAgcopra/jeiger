/**
 * Membership dues — P103a's acceptance: **renewal and retry** (`RSVP-5`; ADR-150).
 *
 * Whole cycles on a fake clock, through the real services over an in-memory
 * store (`support/dues-harness.ts`): a trial ending, a renewal paid, a renewal
 * declined and recovered on the retry schedule, one that lapses when the
 * schedule is spent, the unpaid period paid by hand, a waiver, a refund before
 * and after the payout, cancellation at the period's end, a leaver, and the
 * sweep doing every job's work when no job ran. The SQL — CHECKs, the trigger,
 * the `(dues_id, period_start)` race — is `dues.integration.test.ts`'s.
 */

import { describe, expect, it } from 'vitest';
import { duesPeriodEnd } from '@jeiger/contracts';

import { FeeCurrencyMismatchError } from '../../../src/modules/monetization/fees/fee.port.js';
import { DuesMembershipListener } from '../../../src/modules/rsvp/dues/dues-listeners.js';
import { RsvpRejectedError } from '../../../src/modules/rsvp/rsvp-errors.js';
import {
  actorOf,
  duesHarness,
  GROUP,
  MEMBER,
  ORGANIZER,
  type DuesHarnessOptions,
} from './support/dues-harness.js';

const T0 = new Date('2026-01-15T10:00:00.000Z');
const hours = (n: number): number => n * 3_600_000;
const plus = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

/** A harness with a CAD 10.00 monthly plan already set by the organizer. */
async function withPlan(
  plan: { amountMinor?: number; trialDays?: number; interval?: 'month' | 'quarter' | 'year' } = {},
  options: DuesHarnessOptions = {},
) {
  const h = duesHarness(options);
  h.store.clock = T0;
  await h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
    amountMinor: plan.amountMinor ?? 1_000,
    currency: 'CAD',
    interval: plan.interval ?? 'month',
    trialDays: plan.trialDays ?? 0,
  });
  return h;
}

/** Subscribe the member at T0 with the first period paid on-session. */
async function subscribed(
  plan: Parameters<typeof withPlan>[0] = {},
  options: DuesHarnessOptions = {},
) {
  const h = await withPlan(plan, options);
  const result = await h.memberService.subscribe(actorOf(MEMBER), GROUP, T0);
  return { h, duesId: result.dues.id };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RsvpRejectedError) return error.reason;
    throw error;
  }
  return 'resolved';
}

describe('joining', () => {
  it('charges the first period on-session, with the dues_fee on top, and is active through it', async () => {
    const { h, duesId } = await subscribed();
    const dues = await h.store.findDues(duesId);
    const end = duesPeriodEnd(T0, 'month', 15);
    expect(dues?.status).toBe('active');
    expect(dues?.currentPeriodStart).toEqual(T0);
    expect(dues?.currentPeriodEnd).toEqual(end);
    expect(dues?.nextChargeAt).toEqual(end);
    // Reminded three days before (dues.renewal_reminder_hours = [72]).
    expect(dues?.nextReminderAt).toEqual(plus(end, -hours(72)));
    expect(h.billing.calls).toEqual([
      { kind: 'checkout', amount: 1_040, feeAmount: 40, key: expect.stringMatching(/:1$/u) },
    ]);
    const [charge] = h.store.chargesOf(duesId);
    expect(charge?.status).toBe('paid');
    expect(charge?.payoutDueAt).toEqual(plus(T0, hours(72)));
    expect(h.timers.schedulePayout).toHaveBeenCalled();
    expect(h.timers.scheduleRenewal).toHaveBeenCalledWith(duesId, end, T0);
  });

  it('starts a first-time member on the trial and charges nothing until it ends', async () => {
    const { h, duesId } = await subscribed({ trialDays: 14 });
    const dues = await h.store.findDues(duesId);
    expect(dues?.status).toBe('trialing');
    expect(dues?.trialEndsAt).toEqual(plus(T0, hours(14 * 24)));
    expect(dues?.nextChargeAt).toEqual(dues?.trialEndsAt);
    expect(h.billing.calls).toEqual([]);
  });

  it('offers a trial once: a member who comes back after cancelling pays at once', async () => {
    const { h, duesId } = await subscribed({ trialDays: 14 });
    await h.memberService.cancel(actorOf(MEMBER), GROUP, T0);
    const trialEnd = plus(T0, hours(14 * 24));
    await h.cycle.renew(duesId, trialEnd);
    expect((await h.store.findDues(duesId))?.status).toBe('cancelled');

    const again = await h.memberService.subscribe(actorOf(MEMBER), GROUP, plus(trialEnd, hours(1)));
    expect(again.dues.id).toBe(duesId);
    expect(again.dues.status).toBe('active');
    expect(h.billing.calls.map((call) => call.kind)).toEqual(['checkout']);
  });

  it('refuses in the documented order: flag, membership, a saved card, a payee', async () => {
    expect(
      await rejection(
        (await withPlan({}, { flag: false })).memberService.subscribe(actorOf(MEMBER), GROUP, T0),
      ),
    ).toBe('dues_unavailable');
    expect(
      await rejection(
        (await withPlan({}, { members: [] })).memberService.subscribe(actorOf(MEMBER), GROUP, T0),
      ),
    ).toBe('dues_not_member');
    const noCard = await withPlan();
    noCard.billing.hasCard = false;
    expect(await rejection(noCard.memberService.subscribe(actorOf(MEMBER), GROUP, T0))).toBe(
      'dues_no_saved_method',
    );
    const h = duesHarness({ payable: false });
    expect(
      await rejection(
        h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
          amountMinor: 1_000,
          currency: 'CAD',
          interval: 'month',
          trialDays: 0,
        }),
      ),
    ).toBe('payouts_unavailable');
  });

  it('charges no fee to a member whose plan exempts them', async () => {
    const { h } = await subscribed({}, { feeExempt: true });
    expect(h.billing.calls[0]).toMatchObject({ amount: 1_000, feeAmount: 0 });
  });

  it('answers the client secret when the card wants the member, and settles when it is confirmed', async () => {
    const h = await withPlan();
    h.billing.checkoutStatus = 'requires_action';
    const result = await h.memberService.subscribe(actorOf(MEMBER), GROUP, T0);
    expect(result.clientSecret).toBe('pi_secret');
    expect(result.dues.status).toBe('pending');
    expect(h.timers.scheduleSettle).toHaveBeenCalled();

    // The member confirms; the webhook (or the settle job) reads the ledger.
    const transactionId = result.transactionId ?? '';
    h.ledger.set(transactionId, 'succeeded');
    const [charge] = h.store.chargesOf(result.dues.id);
    expect(await h.cycle.settle(charge?.id ?? '', transactionId, T0)).toBe(true);
    expect((await h.store.findDues(result.dues.id))?.status).toBe('active');
  });
});

describe('the price shown before joining (TASK-103c)', () => {
  it('prices one period for the caller, fee on top, exactly as joining then charges it', async () => {
    const h = await withPlan();
    const before = await h.memberService.view(actorOf(MEMBER), GROUP, T0);
    expect(before.price).toEqual({
      currency: 'CAD',
      amountMinor: 1_000,
      feeMinor: 40,
      totalMinor: 1_040,
      feeExempt: false,
    });
    await h.memberService.subscribe(actorOf(MEMBER), GROUP, T0);
    expect(h.billing.calls[0]).toMatchObject({
      amount: before.price?.totalMinor,
      feeAmount: before.price?.feeMinor,
    });
  });

  it('says why an exempt member’s fee is nought, and resolves none', async () => {
    const h = await withPlan({}, { feeExempt: true });
    h.fees.resolveFee.mockClear();
    const view = await h.memberService.view(actorOf(MEMBER), GROUP, T0);
    expect(view.price).toMatchObject({ feeMinor: 0, totalMinor: 1_000, feeExempt: true });
    expect(h.fees.resolveFee).not.toHaveBeenCalled();
  });

  it('is null with no live plan, and when the fee cannot be priced in the plan’s currency', async () => {
    const none = duesHarness();
    expect((await none.memberService.view(actorOf(MEMBER), GROUP, T0)).price).toBeNull();

    const h = await withPlan();
    h.fees.resolveFee.mockRejectedValueOnce(new FeeCurrencyMismatchError('dues_fee', 'EUR', 'CAD'));
    expect((await h.memberService.view(actorOf(MEMBER), GROUP, T0)).price).toBeNull();
  });
});

describe('renewal', () => {
  it('opens the next period at its due instant and charges it off-session', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    expect(await h.cycle.renew(duesId, plus(due, -1))).toBe(false); // not yet
    expect(await h.cycle.renew(duesId, due)).toBe(true);

    const dues = await h.store.findDues(duesId);
    expect(dues?.status).toBe('active');
    expect(dues?.currentPeriodStart).toEqual(due);
    expect(dues?.currentPeriodEnd).toEqual(duesPeriodEnd(due, 'month', 15));
    expect(h.billing.calls.map((call) => call.kind)).toEqual(['checkout', 'saved']);
    expect(h.notifier.paid).toHaveBeenCalledTimes(2);
  });

  it('charges a period once, however many doors reach it', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    await Promise.all([h.cycle.renew(duesId, due), h.cycle.renew(duesId, due)]);
    await h.cycle.renew(duesId, plus(due, 1_000));
    await h.cycle.sweep(plus(due, 2_000), 50);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(1);
    expect(h.store.chargesOf(duesId)).toHaveLength(2);
  });

  it('keeps a 31st anchor through February', async () => {
    const h = await withPlan();
    const jan31 = new Date('2026-01-31T09:00:00.000Z');
    const { dues } = await h.memberService.subscribe(actorOf(MEMBER), GROUP, jan31);
    expect(dues.currentPeriodEnd).toBe('2026-02-28T09:00:00.000Z');
    await h.cycle.renew(dues.id, new Date('2026-02-28T09:00:00.000Z'));
    expect((await h.store.findDues(dues.id))?.currentPeriodEnd).toEqual(
      new Date('2026-03-31T09:00:00.000Z'),
    );
  });

  it('charges a trial member at the trial’s end', async () => {
    const { h, duesId } = await subscribed({ trialDays: 14 });
    const trialEnd = plus(T0, hours(14 * 24));
    await h.cycle.renew(duesId, trialEnd);
    const dues = await h.store.findDues(duesId);
    expect(dues?.status).toBe('active');
    expect(dues?.currentPeriodStart).toEqual(trialEnd);
    expect(h.billing.calls).toEqual([
      { kind: 'saved', amount: 1_040, feeAmount: 40, key: expect.stringMatching(/:1$/u) },
    ]);
  });

  it('applies a price change from the next renewal, not to the period already paid', async () => {
    const { h, duesId } = await subscribed();
    await h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
      amountMinor: 2_000,
      currency: 'CAD',
      interval: 'month',
      trialDays: 0,
    });
    expect(h.store.chargesOf(duesId)[0]?.amountMinor).toBe('1000');
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    expect(h.billing.calls.at(-1)).toMatchObject({ amount: 2_080, feeAmount: 80 });
  });

  it('ends a cycle set to cancel at the period’s end, and charges nothing', async () => {
    const { h, duesId } = await subscribed();
    const view = await h.memberService.cancel(actorOf(MEMBER), GROUP, T0);
    expect(view.status).toBe('active');
    expect(view.cancelAtPeriodEnd).toBe(true);
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    expect((await h.store.findDues(duesId))?.status).toBe('cancelled');
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(0);
  });

  it('reminds the member before a renewal, with what it will cost', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    expect(await h.cycle.remind(duesId, plus(due, -hours(73)))).toBe(false);
    expect(await h.cycle.remind(duesId, plus(due, -hours(72)))).toBe(true);
    expect(h.notifier.renewalUpcoming).toHaveBeenCalledWith(expect.anything(), 1_040, due);
    expect((await h.store.findDues(duesId))?.nextReminderAt).toBeNull();
  });
});

describe('failed payments and retries', () => {
  it('retries a declined renewal on the schedule and recovers', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed', 'failed', 'succeeded'];

    await h.cycle.renew(duesId, due);
    let dues = await h.store.findDues(duesId);
    let [, charge] = h.store.chargesOf(duesId);
    expect(dues?.status).toBe('past_due');
    expect(charge?.status).toBe('open');
    // dues.retry_schedule_hours = [24, 72, 168], offsets from the due instant.
    expect(charge?.nextRetryAt).toEqual(plus(due, hours(24)));
    expect(h.notifier.paymentFailed).toHaveBeenLastCalledWith(
      expect.anything(),
      plus(due, hours(24)),
    );
    expect(h.timers.scheduleRetry).toHaveBeenLastCalledWith(charge?.id, plus(due, hours(24)), due);

    // Too early: nothing is charged.
    expect(await h.cycle.attempt(charge?.id ?? '', plus(due, hours(23)))).toBe(false);

    await h.cycle.attempt(charge?.id ?? '', plus(due, hours(24)));
    [, charge] = h.store.chargesOf(duesId);
    expect(charge?.nextRetryAt).toEqual(plus(due, hours(72)));
    expect((await h.store.findDues(duesId))?.status).toBe('past_due');

    await h.cycle.attempt(charge?.id ?? '', plus(due, hours(72)));
    dues = await h.store.findDues(duesId);
    [, charge] = h.store.chargesOf(duesId);
    expect(charge?.status).toBe('paid');
    expect(charge?.attempts).toBe(3);
    expect(dues?.status).toBe('active');
    // Paid for the period that fell due, not one starting at the recovery.
    expect(dues?.currentPeriodStart).toEqual(due);
    expect(dues?.nextChargeAt).toEqual(duesPeriodEnd(due, 'month', 15));
    // A new intent per attempt (the P77 rule).
    const keys = h.billing.calls.filter((call) => call.kind === 'saved').map((call) => call.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys.map((key) => key.split(':').at(-1))).toEqual(['1', '2', '3']);
    expect(h.store.transitions.filter((t) => t.subject === 'dues').map((t) => t.toStatus)).toEqual([
      'active',
      'past_due',
      'active',
    ]);
  });

  it('lapses unpaid when the schedule is spent, and stops trying', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, due);
    for (const offset of [24, 72, 168]) {
      const [, open] = h.store.chargesOf(duesId);
      // oxlint-disable-next-line no-await-in-loop -- each retry follows the one before.
      await h.cycle.attempt(open?.id ?? '', plus(due, hours(offset)));
    }
    const dues = await h.store.findDues(duesId);
    const [, charge] = h.store.chargesOf(duesId);
    expect(dues?.status).toBe('lapsed');
    expect(dues?.nextChargeAt).toBeNull();
    expect(charge?.status).toBe('open');
    expect(charge?.nextRetryAt).toBeNull();
    expect(charge?.attempts).toBe(4);
    expect(h.notifier.lapsed).toHaveBeenCalledTimes(1);

    // Nothing more is attempted, by a job or by the sweep.
    await h.cycle.attempt(charge?.id ?? '', plus(due, hours(500)));
    await h.cycle.sweep(plus(due, hours(500)), 50);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(4);

    const summary = await h.organizerService.summary(GROUP);
    expect(summary.unpaidMinor).toBe(1_040);
    expect(summary.counts.lapsed).toBe(1);
    expect(summary.members[0]).toMatchObject({ status: 'lapsed', unpaidMinor: 1_040 });
  });

  it('lapses at once with an empty schedule', async () => {
    const { h, duesId } = await subscribed({}, { config: { 'dues.retry_schedule_hours': [] } });
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    expect((await h.store.findDues(duesId))?.status).toBe('lapsed');
    expect(h.store.transitions.filter((t) => t.subject === 'dues').map((t) => t.toStatus)).toEqual([
      'active',
      'past_due',
      'lapsed',
    ]);
  });

  it('treats a member with no card left as a failed attempt', async () => {
    const { h, duesId } = await subscribed();
    h.billing.saved = ['no_method'];
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    expect((await h.store.findDues(duesId))?.status).toBe('past_due');
  });

  it('records a redelivered decline once', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, due);
    const [, charge] = h.store.chargesOf(duesId);
    const lastTx = [...h.ledger.rows.keys()].at(-1) ?? '';
    // The webhook's echo of the decline the attempt already recorded.
    expect(await h.cycle.settle(charge?.id ?? '', lastTx, due)).toBe(false);
    expect(await h.cycle.recordFailure(charge?.id ?? '', lastTx, 'card_declined', due)).toBe(false);
    expect(h.notifier.paymentFailed).toHaveBeenCalledTimes(1);
  });

  it('lets a past-due member pay the retried period by hand', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, due);
    const paid = await h.memberService.pay(actorOf(MEMBER), GROUP, plus(due, hours(2)));
    expect(paid.dues.status).toBe('active');
    expect(paid.dues.currentPeriodStart).toBe(due.toISOString());
    // The retry it replaced is not attempted later.
    await h.cycle.sweep(plus(due, hours(30)), 50);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(1);
  });

  it('starts a lapsed member who pays by hand on a fresh period today', async () => {
    const { h, duesId } = await subscribed({}, { config: { 'dues.retry_schedule_hours': [] } });
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, due);
    const later = plus(due, hours(24 * 40));
    const paid = await h.memberService.pay(actorOf(MEMBER), GROUP, later);
    expect(paid.dues.status).toBe('active');
    expect(paid.dues.currentPeriodStart).toBe(later.toISOString());
    const statuses = h.store.chargesOf(duesId).map((charge) => charge.status);
    expect(statuses).toEqual(['paid', 'void', 'paid']);
  });

  it('settles an attempt Stripe is still deciding when the ledger says so', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['pending'];
    await h.cycle.renew(duesId, due);
    const [, charge] = h.store.chargesOf(duesId);
    expect(charge?.transactionId).not.toBeNull();
    expect(h.timers.scheduleSettle).toHaveBeenCalled();
    // Nothing is attempted again while one is in flight.
    expect(await h.cycle.attempt(charge?.id ?? '', plus(due, hours(48)))).toBe(false);

    h.ledger.set(charge?.transactionId ?? '', 'succeeded');
    // The sweep re-reads attempts in flight for more than ten minutes.
    await h.cycle.sweep(plus(due, 11 * 60_000), 50);
    expect(h.store.chargesOf(duesId)[1]?.status).toBe('paid');
    expect((await h.store.findDues(duesId))?.status).toBe('active');
  });

  it('never starts a second attempt while one is in flight, even with a retry due', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['pending'];
    await h.cycle.renew(duesId, due);
    const [, charge] = h.store.chargesOf(duesId);
    // Every path that starts an attempt clears the retry instant, so this state
    // is built by hand: the guard is what holds if a later path forgets to.
    await h.store.patchCharge({} as never, charge?.id ?? '', { nextRetryAt: due });
    expect(await h.cycle.attempt(charge?.id ?? '', plus(due, hours(1)))).toBe(false);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(1);
  });

  it('refunds money that arrives for a period already paid', async () => {
    const { h, duesId } = await subscribed();
    const [charge] = h.store.chargesOf(duesId);
    const stray = h.ledger.record(1_040, 'succeeded');
    await h.cycle.markPaid(charge?.id ?? '', stray.id, T0);
    expect(h.billing.refunds).toEqual([{ transactionId: stray.id, amount: 1_040 }]);
    expect(h.store.chargesOf(duesId)[0]?.paidTransactionId).not.toBe(stray.id);
  });
});

describe('the sweep is the guarantee', () => {
  it('does every job’s work when no job ran: renewal, retry, payout', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed', 'succeeded'];

    await h.cycle.sweep(due, 50); // the renewal, declined
    expect((await h.store.findDues(duesId))?.status).toBe('past_due');
    await h.cycle.sweep(plus(due, hours(24)), 50); // the retry, paid
    expect((await h.store.findDues(duesId))?.status).toBe('active');
    // Both paid periods are paid out once their delay has passed.
    await h.cycle.sweep(plus(due, hours(24 + 72)), 50);
    expect(h.stripe.createTransfer).toHaveBeenCalledTimes(2);
    expect(h.store.chargesOf(duesId).map((charge) => charge.payoutStatus)).toEqual([
      'paid',
      'paid',
    ]);
    // The payout is the dues, not the fee.
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 1_000,
        idempotencyKey: expect.stringMatching(/^dues-payout:/u),
      }),
    );
  });

  it('abandons a first payment the member never finished', async () => {
    const h = await withPlan();
    h.billing.checkoutStatus = 'requires_action';
    const { dues } = await h.memberService.subscribe(actorOf(MEMBER), GROUP, T0);
    await h.cycle.sweep(plus(T0, hours(2)), 50);
    expect((await h.store.findDues(dues.id))?.status).toBe('cancelled');
    expect(h.store.chargesOf(dues.id)[0]?.status).toBe('void');
  });
});

describe('waive, refund and leaving', () => {
  it('waives a past-due member’s open period: paid up through it, no more retries', async () => {
    const { h, duesId } = await subscribed();
    const due = duesPeriodEnd(T0, 'month', 15);
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, due);
    await h.organizerService.waive(actorOf(ORGANIZER), GROUP, duesId, 'Hardship', plus(due, 1));

    const dues = await h.store.findDues(duesId);
    const [, charge] = h.store.chargesOf(duesId);
    expect(charge?.status).toBe('waived');
    expect(charge?.waiveNote).toBe('Hardship');
    expect(dues?.status).toBe('active');
    expect(dues?.currentPeriodEnd).toEqual(charge?.periodEnd);
    await h.cycle.sweep(plus(due, hours(30)), 50);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(1);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'group.dues.waive' }),
      expect.anything(),
    );
  });

  it('waives the next period in advance, which is never charged', async () => {
    const { h, duesId } = await subscribed();
    await h.organizerService.waive(actorOf(ORGANIZER), GROUP, duesId, 'Volunteer', T0);
    const due = duesPeriodEnd(T0, 'month', 15);
    await h.cycle.renew(duesId, due);
    expect(h.store.chargesOf(duesId).map((charge) => charge.status)).toEqual(['paid', 'waived']);
    expect(h.billing.calls.filter((call) => call.kind === 'saved')).toHaveLength(0);
    expect((await h.store.findDues(duesId))?.nextChargeAt).toEqual(duesPeriodEnd(due, 'month', 15));
  });

  it('refunds a paid period before it is paid out, fee included, and not after', async () => {
    const { h, duesId } = await subscribed();
    const [first] = h.store.chargesOf(duesId);
    await h.organizerService.refund(actorOf(ORGANIZER), GROUP, first?.id ?? '', 'Duplicate');
    expect(h.billing.refunds).toEqual([{ transactionId: first?.paidTransactionId, amount: 1_040 }]);
    expect(h.store.chargesOf(duesId)[0]).toMatchObject({
      status: 'refunded',
      refundedMinor: '1040',
    });
    // A refunded period is never paid out.
    await h.payouts.sweep(plus(T0, hours(100)), 50);
    expect(h.stripe.createTransfer).not.toHaveBeenCalled();

    const due = duesPeriodEnd(T0, 'month', 15);
    await h.cycle.renew(duesId, due);
    await h.payouts.sweep(plus(due, hours(72)), 50);
    const [, second] = h.store.chargesOf(duesId);
    expect(second?.payoutStatus).toBe('paid');
    expect(
      await rejection(
        h.organizerService.refund(actorOf(ORGANIZER), GROUP, second?.id ?? '', 'Late'),
      ),
    ).toBe('dues_charge_not_refundable');
  });

  it('keeps the fee when dues.fee_refundable says so', async () => {
    const { h, duesId } = await subscribed({}, { config: { 'dues.fee_refundable': false } });
    const [first] = h.store.chargesOf(duesId);
    await h.organizerService.refund(actorOf(ORGANIZER), GROUP, first?.id ?? '', 'Goodwill');
    expect(h.billing.refunds[0]?.amount).toBe(1_000);
  });

  it('ends the cycle of somebody who left the group, and voids what they owed', async () => {
    const { h, duesId } = await subscribed();
    h.billing.saved = ['failed'];
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    h.members.delete(MEMBER);
    const listener = new DuesMembershipListener(h.store as never, h.cycle, h.groups as never);
    expect(await listener.reconcile(GROUP, T0)).toBe(1);
    expect((await h.store.findDues(duesId))?.status).toBe('cancelled');
    expect(h.store.chargesOf(duesId).map((charge) => charge.status)).toEqual(['paid', 'void']);
    expect(h.billing.refunds).toEqual([]);
  });

  it('retires a plan: paid-up members end with their period, members who owe end now', async () => {
    const { h, duesId } = await subscribed();
    await h.organizerService.retirePlan(actorOf(ORGANIZER), GROUP, T0);
    expect((await h.store.findDues(duesId))?.cancelAtPeriodEnd).toBe(true);
    await h.cycle.renew(duesId, duesPeriodEnd(T0, 'month', 15));
    expect((await h.store.findDues(duesId))?.status).toBe('cancelled');
    expect(await rejection(h.memberService.subscribe(actorOf(MEMBER), GROUP, T0))).toBe(
      'dues_plan_not_found',
    );
  });
});

describe('the plan’s rules', () => {
  it('holds an organizer to dues.intervals, dues.trial_max_days and dues.amount_limits', async () => {
    const h = duesHarness({
      config: {
        'dues.intervals': ['month'],
        'dues.amount_limits': { minMinor: 500, maxMinor: 5_000 },
      },
    });
    const put = (input: { amountMinor: number; interval: 'month' | 'year'; trialDays: number }) =>
      rejection(
        h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, { currency: 'CAD', ...input }),
      );
    expect(await put({ amountMinor: 1_000, interval: 'year', trialDays: 0 })).toBe(
      'dues_interval_not_allowed',
    );
    expect(await put({ amountMinor: 1_000, interval: 'month', trialDays: 31 })).toBe(
      'dues_trial_too_long',
    );
    expect(await put({ amountMinor: 100, interval: 'month', trialDays: 0 })).toBe(
      'price_out_of_range',
    );
    expect(await put({ amountMinor: 1_000, interval: 'month', trialDays: 30 })).toBe('resolved');
  });

  it('answers the console exactly what putPlan accepts (TASK-103d)', async () => {
    const h = duesHarness({
      config: {
        'dues.intervals': ['month', 'quarter'],
        'dues.trial_max_days': 14,
        'dues.amount_limits': { minMinor: 500, maxMinor: 5_000 },
      },
    });
    const rules = await h.organizerService.rules(actorOf(ORGANIZER), GROUP);
    expect(rules).toEqual({
      intervals: ['month', 'quarter'],
      trialMaxDays: 14,
      amountLimits: { minMinor: 500, maxMinor: 5_000 },
      payoutsReady: true,
    });
    // Every offered interval, the longest trial and both bounds are taken; one past each is not.
    const put = (input: {
      amountMinor: number;
      interval: 'month' | 'quarter' | 'year';
      trialDays: number;
    }) =>
      rejection(
        h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, { currency: 'CAD', ...input }),
      );
    for (const interval of rules.intervals) {
      // oxlint-disable-next-line no-await-in-loop -- one plan, rewritten in turn
      expect(await put({ amountMinor: 500, interval, trialDays: rules.trialMaxDays })).toBe(
        'resolved',
      );
    }
    expect(await put({ amountMinor: 5_000, interval: 'month', trialDays: 0 })).toBe('resolved');
    expect(await put({ amountMinor: 5_001, interval: 'month', trialDays: 0 })).toBe(
      'price_out_of_range',
    );
    expect(await put({ amountMinor: 500, interval: 'month', trialDays: 15 })).toBe(
      'dues_trial_too_long',
    );
    expect(await put({ amountMinor: 500, interval: 'year', trialDays: 0 })).toBe(
      'dues_interval_not_allowed',
    );
  });

  it('says payouts are not ready exactly when putPlan would refuse for it', async () => {
    const h = duesHarness({ payable: false });
    const rules = await h.organizerService.rules(actorOf(ORGANIZER), GROUP);
    expect(rules.payoutsReady).toBe(false);
    expect(rules.amountLimits).toBeNull();
    expect(
      await rejection(
        h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
          amountMinor: 1_000,
          currency: 'CAD',
          interval: 'month',
          trialDays: 0,
        }),
      ),
    ).toBe('payouts_unavailable');
  });

  it('accepts any amount while dues.amount_limits is unset', async () => {
    const h = duesHarness();
    const plan = await h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
      amountMinor: 999_999,
      currency: 'CAD',
      interval: 'year',
      trialDays: 0,
    });
    expect(plan.amountMinor).toBe(999_999);
  });

  it('refuses a currency change while anybody is paying', async () => {
    const { h } = await subscribed();
    expect(
      await rejection(
        h.organizerService.putPlan(actorOf(ORGANIZER), GROUP, {
          amountMinor: 1_000,
          currency: 'USD',
          interval: 'month',
          trialDays: 0,
        }),
      ),
    ).toBe('currency_mismatch');
  });
});
