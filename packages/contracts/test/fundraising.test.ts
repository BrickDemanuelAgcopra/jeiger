/**
 * Fundraising contracts (P103b · `RSVP-5`): the three machines, the pledge
 * reminder instant, and {@link fundraisingTotals} — TASK-103b's totals test,
 * whose SQL twin `fundraising.integration.test.ts` holds to the same answers.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  canTransitionDonation,
  canTransitionFundraisingCampaign,
  canTransitionPledge,
  COLLECTED_DONATION_STATUSES,
  DONATION_STATUSES,
  DONATION_TRANSITIONS,
  DonationInputSchema,
  donationTotal,
  FUNDRAISING_CAMPAIGN_STATUSES,
  FUNDRAISING_TRANSITION_STATUSES,
  FundraisingCampaignInputSchema,
  fundraisingTotals,
  PLEDGE_STATUSES,
  pledgeReminderAt,
  publicFundraisingTotals,
  RSVP_ERROR_CODES,
  FUNDRAISING_ERROR_CODES,
  type DonationTotalsRow,
  type PledgeTotalsRow,
} from '../src/index.js';

const donation = (overrides: Partial<DonationTotalsRow> = {}): DonationTotalsRow => ({
  id: 'd1',
  status: 'paid',
  amountMinor: 1_000,
  feeMinor: 50,
  refundedMinor: 0,
  donorUserId: 'u1',
  ...overrides,
});

describe('the machines', () => {
  it('lets a campaign close or be cancelled, and a closed one only be cancelled', () => {
    expect(canTransitionFundraisingCampaign('active', 'closed')).toBe(true);
    expect(canTransitionFundraisingCampaign('active', 'cancelled')).toBe(true);
    expect(canTransitionFundraisingCampaign('closed', 'cancelled')).toBe(true);
    expect(canTransitionFundraisingCampaign('closed', 'active')).toBe(false);
    expect(canTransitionFundraisingCampaign('cancelled', 'active')).toBe(false);
  });

  it('honours a payment that settles after a donation was abandoned', () => {
    expect(canTransitionDonation('failed', 'paid')).toBe(true);
    expect(canTransitionDonation('failed', 'refunded')).toBe(false);
  });

  it('never leaves a refunded or charged-back donation', () => {
    expect(DONATION_TRANSITIONS.refunded).toEqual([]);
    expect(DONATION_TRANSITIONS.charged_back).toEqual([]);
    for (const to of DONATION_STATUSES) expect(canTransitionDonation('refunded', to)).toBe(false);
  });

  it('settles a dispute either way', () => {
    expect(canTransitionDonation('paid', 'disputed')).toBe(true);
    expect(canTransitionDonation('disputed', 'paid')).toBe(true);
    expect(canTransitionDonation('disputed', 'charged_back')).toBe(true);
  });

  it('ends a pledge only from open', () => {
    for (const to of PLEDGE_STATUSES.filter((status) => status !== 'open')) {
      expect(canTransitionPledge('open', to)).toBe(true);
      for (const from of PLEDGE_STATUSES.filter((status) => status !== 'open')) {
        expect(canTransitionPledge(from, to)).toBe(false);
      }
    }
  });

  it('names every status of every subject once in the log catalogue', () => {
    const all = new Set([
      ...FUNDRAISING_CAMPAIGN_STATUSES,
      ...DONATION_STATUSES,
      ...PLEDGE_STATUSES,
    ]);
    expect(new Set(FUNDRAISING_TRANSITION_STATUSES)).toEqual(all);
    expect(FUNDRAISING_TRANSITION_STATUSES).toHaveLength(all.size);
  });

  it('folds its refusals into the RSVP codes', () => {
    for (const code of FUNDRAISING_ERROR_CODES) expect(RSVP_ERROR_CODES).toContain(code);
  });
});

describe('pledgeReminderAt', () => {
  const deadline = new Date('2026-12-10T12:00:00.000Z');

  it('reminds the given hours before the deadline', () => {
    expect(pledgeReminderAt(deadline, 48, new Date('2026-12-01T00:00:00.000Z'))).toEqual(
      new Date('2026-12-08T12:00:00.000Z'),
    );
  });

  it('does not remind a pledge made inside the window', () => {
    expect(pledgeReminderAt(deadline, 48, new Date('2026-12-09T00:00:00.000Z'))).toBeNull();
  });
});

describe('the wire', () => {
  it('defaults a donation to named and refuses a zero gift', () => {
    expect(DonationInputSchema.parse({ amountMinor: 500 })).toEqual({
      amountMinor: 500,
      anonymous: false,
    });
    expect(DonationInputSchema.safeParse({ amountMinor: 0 }).success).toBe(false);
    expect(DonationInputSchema.safeParse({ amountMinor: 5, tip: 1 }).success).toBe(false);
  });

  it('needs a goal, a currency and a deadline', () => {
    expect(
      FundraisingCampaignInputSchema.safeParse({ goalMinor: 1, currency: 'CAD' }).success,
    ).toBe(false);
  });

  it('adds the fee on top of the gift', () => {
    expect(donationTotal(1_000, 40)).toBe(1_040);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The totals — TASK-103b's acceptance
 * ---------------------------------------------------------------------------
 */

describe('fundraisingTotals', () => {
  it('sums gifts that arrived, never the fee', () => {
    const totals = fundraisingTotals(10_000, [
      donation({ id: 'a', amountMinor: 2_500, feeMinor: 100 }),
      donation({ id: 'b', amountMinor: 1_500, feeMinor: 60, donorUserId: 'u2' }),
    ]);
    expect(totals.raisedMinor).toBe(4_000);
    expect(totals.feeMinor).toBe(160);
    expect(totals.remainingMinor).toBe(6_000);
    expect(totals.percent).toBe(40);
    expect(totals.goalReached).toBe(false);
    expect(totals.donorCount).toBe(2);
    expect(totals.donationCount).toBe(2);
  });

  it('counts a disputed gift until the network decides, and a lost one never', () => {
    const disputed = fundraisingTotals(1_000, [donation({ status: 'disputed' })], []);
    expect(disputed.raisedMinor).toBe(1_000);
    const lost = fundraisingTotals(1_000, [donation({ status: 'charged_back' })], []);
    expect(lost.raisedMinor).toBe(0);
    expect(lost.chargedBackMinor).toBe(1_050);
  });

  it('takes a refunded gift out once, and reports the refund apart', () => {
    const totals = fundraisingTotals(5_000, [
      donation({ id: 'a' }),
      donation({ id: 'b', status: 'refunded', refundedMinor: 1_050 }),
    ]);
    expect(totals.raisedMinor).toBe(1_000);
    expect(totals.refundedMinor).toBe(1_050);
    expect(totals.donationCount).toBe(1);
  });

  it('counts pending and failed gifts as nothing raised', () => {
    const totals = fundraisingTotals(5_000, [
      donation({ id: 'a', status: 'pending' }),
      donation({ id: 'b', status: 'failed' }),
    ]);
    expect(totals.raisedMinor).toBe(0);
    expect(totals.pendingMinor).toBe(1_000);
    expect(totals.donorCount).toBe(0);
  });

  it('counts a donor once however often they give, and an anonymous donor as a donor', () => {
    const totals = fundraisingTotals(5_000, [
      donation({ id: 'a', donorUserId: 'u1' }),
      donation({ id: 'b', donorUserId: 'u1' }),
      donation({ id: 'c', donorUserId: 'u2' }),
    ]);
    expect(totals.donorCount).toBe(2);
    expect(totals.donationCount).toBe(3);
  });

  it('counts each donation of an erased donor as its own donor', () => {
    const totals = fundraisingTotals(5_000, [
      donation({ id: 'a', donorUserId: null }),
      donation({ id: 'b', donorUserId: null }),
    ]);
    expect(totals.donorCount).toBe(2);
  });

  it('counts open pledges only, so a kept pledge is not counted twice', () => {
    const before = fundraisingTotals(5_000, [], [{ status: 'open', amountMinor: 2_000 }]);
    expect(before.pledgedMinor).toBe(2_000);
    expect(before.raisedMinor).toBe(0);
    const after = fundraisingTotals(
      5_000,
      [donation({ amountMinor: 2_000 })],
      [{ status: 'fulfilled', amountMinor: 2_000 }],
    );
    expect(after.pledgedMinor).toBe(0);
    expect(after.raisedMinor).toBe(2_000);
    expect(after.raisedMinor + after.pledgedMinor).toBe(before.raisedMinor + before.pledgedMinor);
  });

  it('passes 100 percent once the goal is passed', () => {
    const totals = fundraisingTotals(1_000, [donation({ amountMinor: 1_500 })], []);
    expect(totals.percent).toBe(150);
    expect(totals.goalReached).toBe(true);
    expect(totals.remainingMinor).toBe(0);
  });

  it('shows the public nothing about fees or refunds', () => {
    const shown = publicFundraisingTotals(fundraisingTotals(1_000, [donation()], []));
    expect(Object.keys(shown).toSorted()).toEqual(
      [
        'donationCount',
        'donorCount',
        'goalMinor',
        'goalReached',
        'percent',
        'pledgeCount',
        'pledgedMinor',
        'raisedMinor',
        'remainingMinor',
      ].toSorted(),
    );
  });

  /* ------------------------------------------------------------ properties */

  const donationArb = fc.record({
    id: fc.uuid(),
    status: fc.constantFrom(...DONATION_STATUSES),
    amountMinor: fc.integer({ min: 1, max: 1_000_000 }),
    feeMinor: fc.integer({ min: 0, max: 50_000 }),
    donorUserId: fc.option(fc.constantFrom('u1', 'u2', 'u3', 'u4'), { nil: null }),
  });
  const rowsArb = fc.array(donationArb, { maxLength: 40 }).map((rows) =>
    rows.map((row): DonationTotalsRow => ({
      ...row,
      refundedMinor: row.status === 'refunded' ? row.amountMinor + row.feeMinor : 0,
    })),
  );
  const pledgesArb = fc.array(
    fc.record({
      status: fc.constantFrom(...PLEDGE_STATUSES),
      amountMinor: fc.integer({ min: 1, max: 1_000_000 }),
    }),
    { maxLength: 20 },
  );
  const goalArb = fc.integer({ min: 1, max: 100_000_000 });

  it('raised is exactly the collected gifts, and every gift lands in one bucket', () => {
    fc.assert(
      fc.property(goalArb, rowsArb, pledgesArb, (goal, rows, pledges) => {
        const totals = fundraisingTotals(goal, rows, pledges);
        const collected = rows.filter((row) => COLLECTED_DONATION_STATUSES.includes(row.status));
        expect(totals.raisedMinor).toBe(collected.reduce((sum, row) => sum + row.amountMinor, 0));
        expect(totals.donationCount).toBe(collected.length);
        expect(totals.donorCount).toBeLessThanOrEqual(totals.donationCount);
        expect(totals.remainingMinor).toBe(Math.max(0, goal - totals.raisedMinor));
        expect(totals.goalReached).toBe(totals.raisedMinor >= goal);
        expect(totals.percent).toBe(Math.floor((totals.raisedMinor * 100) / goal));
      }),
    );
  });

  it('is independent of row order', () => {
    fc.assert(
      fc.property(goalArb, rowsArb, pledgesArb, (goal, rows, pledges) => {
        expect(fundraisingTotals(goal, rows.toReversed(), pledges.toReversed())).toEqual(
          fundraisingTotals(goal, rows, pledges),
        );
      }),
    );
  });

  it('refunding a paid gift lowers raised by exactly that gift, once', () => {
    fc.assert(
      fc.property(goalArb, rowsArb, (goal, rows) => {
        const index = rows.findIndex((row) => row.status === 'paid');
        if (index === -1) return;
        const target = rows[index];
        if (target === undefined) return;
        const refunded = rows.map((row, at) =>
          at === index
            ? { ...row, status: 'refunded' as const, refundedMinor: row.amountMinor + row.feeMinor }
            : row,
        );
        const before = fundraisingTotals(goal, rows, []);
        const after = fundraisingTotals(goal, refunded, []);
        expect(before.raisedMinor - after.raisedMinor).toBe(target.amountMinor);
        expect(after.refundedMinor - before.refundedMinor).toBe(
          target.amountMinor + target.feeMinor,
        );
      }),
    );
  });

  it('keeping a pledge moves its amount from pledged to raised without counting it twice', () => {
    fc.assert(
      fc.property(
        goalArb,
        rowsArb,
        pledgesArb,
        fc.integer({ min: 1, max: 1_000_000 }),
        (goal, rows, pledges, amount) => {
          const open: PledgeTotalsRow[] = [...pledges, { status: 'open', amountMinor: amount }];
          const kept: PledgeTotalsRow[] = [
            ...pledges,
            { status: 'fulfilled', amountMinor: amount },
          ];
          const before = fundraisingTotals(goal, rows, open);
          const after = fundraisingTotals(
            goal,
            [...rows, donation({ id: 'kept', amountMinor: amount, donorUserId: 'u9' })],
            kept,
          );
          expect(after.pledgedMinor).toBe(before.pledgedMinor - amount);
          expect(after.raisedMinor).toBe(before.raisedMinor + amount);
          expect(after.raisedMinor + after.pledgedMinor).toBe(
            before.raisedMinor + before.pledgedMinor,
          );
        },
      ),
    );
  });
});
