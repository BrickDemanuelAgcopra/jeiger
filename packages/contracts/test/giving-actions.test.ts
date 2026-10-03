/**
 * What a member's and a donor's screen offers (TASK-103c · `RSVP-5`):
 * {@link memberDuesActions}, {@link fundraisingDonorActions} and
 * {@link fundraisingBarPercent} — the one decision the web and the phone both
 * draw their controls from.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  canTransitionMemberDues,
  fundraisingBarPercent,
  fundraisingDonorActions,
  giftAmountText,
  memberDuesActions,
  parseGiftAmount,
  MEMBER_DUES_STATUSES,
  type DuesCharge,
  type FundraisingView,
  type GroupDuesPlan,
  type MemberDues,
  type MemberDuesStatus,
} from '../src/index.js';

const ID = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
const AT = '2026-01-15T10:00:00.000Z';

const plan = (status: GroupDuesPlan['status'] = 'active'): GroupDuesPlan => ({
  groupId: ID,
  status,
  amountMinor: 1_000,
  currency: 'CAD',
  interval: 'month',
  trialDays: 0,
  updatedAt: AT,
});

const charge: DuesCharge = {
  id: ID,
  status: 'open',
  periodStart: AT,
  periodEnd: AT,
  currency: 'CAD',
  amountMinor: 1_000,
  feeMinor: 40,
  totalMinor: 1_040,
  refundedMinor: 0,
  attempts: 1,
  nextRetryAt: null,
  paidAt: null,
  createdAt: AT,
};

const dues = (status: MemberDuesStatus, overrides: Partial<MemberDues> = {}): MemberDues => ({
  id: ID,
  groupId: ID,
  status,
  interval: 'month',
  currency: 'CAD',
  feeExempt: false,
  currentPeriodStart: AT,
  currentPeriodEnd: AT,
  trialEndsAt: null,
  nextChargeAt: AT,
  cancelAtPeriodEnd: false,
  openCharge: null,
  createdAt: AT,
  ...overrides,
});

describe('memberDuesActions', () => {
  it('offers Join to somebody with no dues, or whose cycle ended', () => {
    expect(memberDuesActions({ plan: plan(), mine: null })).toEqual(['join']);
    expect(memberDuesActions({ plan: plan(), mine: dues('cancelled') })).toEqual(['join']);
  });

  it('offers nothing to join, pay or resume once the plan is retired, but still a way out', () => {
    expect(memberDuesActions({ plan: null, mine: null })).toEqual([]);
    expect(memberDuesActions({ plan: plan('retired'), mine: dues('cancelled') })).toEqual([]);
    expect(
      memberDuesActions({ plan: null, mine: dues('past_due', { openCharge: charge }) }),
    ).toEqual(['cancel']);
  });

  it('lets a paid-up member cancel, and one set to cancel resume instead', () => {
    expect(memberDuesActions({ plan: plan(), mine: dues('active') })).toEqual(['cancel']);
    expect(memberDuesActions({ plan: plan(), mine: dues('trialing') })).toEqual(['cancel']);
    expect(
      memberDuesActions({ plan: plan(), mine: dues('active', { cancelAtPeriodEnd: true }) }),
    ).toEqual(['resume']);
  });

  it('offers Pay for a period being retried or left unpaid, and never for a first payment in flight', () => {
    expect(
      memberDuesActions({ plan: plan(), mine: dues('past_due', { openCharge: charge }) }),
    ).toEqual(['pay', 'cancel']);
    expect(
      memberDuesActions({ plan: plan(), mine: dues('lapsed', { openCharge: charge }) }),
    ).toEqual(['pay', 'cancel']);
    expect(
      memberDuesActions({ plan: plan(), mine: dues('pending', { openCharge: charge }) }),
    ).toEqual(['cancel']);
    // Nothing owed is nothing to pay, whatever the status says.
    expect(memberDuesActions({ plan: plan(), mine: dues('past_due') })).toEqual(['cancel']);
  });

  it('agrees with the transition table for every state it can be given', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...MEMBER_DUES_STATUSES),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom<'active' | 'retired' | null>('active', 'retired', null),
        (status, cancelAtPeriodEnd, owes, planStatus) => {
          const mine = dues(status, { cancelAtPeriodEnd, openCharge: owes ? charge : null });
          const actions = memberDuesActions({
            plan: planStatus === null ? null : plan(planStatus),
            mine,
          });
          if (actions.includes('join')) {
            expect(canTransitionMemberDues(status, 'pending')).toBe(true);
            expect(actions).toEqual(['join']);
          }
          if (actions.includes('cancel')) {
            expect(canTransitionMemberDues(status, 'cancelled')).toBe(true);
            expect(actions).not.toContain('resume');
          }
          if (actions.includes('pay')) {
            expect(owes).toBe(true);
            expect(canTransitionMemberDues(status, 'active')).toBe(true);
          }
          if (planStatus !== 'active') {
            expect(actions.filter((action) => action !== 'cancel')).toEqual([]);
          }
        },
      ),
    );
  });
});

const NOW = new Date('2026-03-01T12:00:00.000Z');

interface ViewOptions {
  readonly canDonate?: boolean;
  readonly status?: 'active' | 'closed' | 'cancelled';
  readonly deadline?: string;
  readonly pledge?: 'open' | 'fulfilled' | 'cancelled' | 'expired' | null;
  readonly signedIn?: boolean;
}

function view(options: ViewOptions = {}): FundraisingView {
  const pledge = options.pledge ?? null;
  return {
    campaign: {
      eventId: ID,
      status: options.status ?? 'active',
      goalMinor: 100_000,
      currency: 'CAD',
      deadline: options.deadline ?? '2026-04-01T00:00:00.000Z',
      closedAt: null,
      totals: {
        goalMinor: 100_000,
        raisedMinor: 0,
        remainingMinor: 100_000,
        percent: 0,
        goalReached: false,
        donorCount: 0,
        donationCount: 0,
        pledgedMinor: 0,
        pledgeCount: 0,
      },
      updatedAt: AT,
    },
    canDonate: options.canDonate ?? true,
    mine:
      options.signedIn === false
        ? null
        : {
            donations: [],
            pledge:
              pledge === null
                ? null
                : {
                    id: ID,
                    eventId: ID,
                    status: pledge,
                    currency: 'CAD',
                    amountMinor: 2_500,
                    anonymous: false,
                    fulfilledDonationId: null,
                    createdAt: AT,
                  },
          },
  };
}

describe('fundraisingDonorActions', () => {
  it('offers Donate and Pledge while the campaign takes gifts', () => {
    expect(fundraisingDonorActions(view(), NOW)).toEqual(['donate', 'pledge']);
  });

  it('offers keeping or withdrawing an open pledge instead of a second one', () => {
    expect(fundraisingDonorActions(view({ pledge: 'open' }), NOW)).toEqual([
      'donate',
      'keepPledge',
      'withdrawPledge',
    ]);
    // A kept, withdrawn or expired pledge is history; another may be made.
    for (const status of ['fulfilled', 'cancelled', 'expired'] as const) {
      expect(fundraisingDonorActions(view({ pledge: status }), NOW)).toEqual(['donate', 'pledge']);
    }
  });

  it('takes nothing new from a visitor, a closed campaign, or after the deadline by the server clock', () => {
    expect(fundraisingDonorActions(view({ canDonate: false, signedIn: false }), NOW)).toEqual([]);
    expect(fundraisingDonorActions(view({ status: 'closed' }), NOW)).toEqual([]);
    expect(fundraisingDonorActions(view({ status: 'cancelled' }), NOW)).toEqual([]);
    expect(fundraisingDonorActions(view({ deadline: NOW.toISOString() }), NOW)).toEqual([]);
  });

  it('always lets a promise be taken back, even when nothing new is taken', () => {
    expect(fundraisingDonorActions(view({ canDonate: false, pledge: 'open' }), NOW)).toEqual([
      'withdrawPledge',
    ]);
  });

  it('offers nothing where there is no campaign', () => {
    expect(fundraisingDonorActions({ campaign: null, canDonate: false, mine: null }, NOW)).toEqual(
      [],
    );
  });
});

describe('fundraisingBarPercent', () => {
  it('fills the bar to the percent, and no further than full', () => {
    expect(fundraisingBarPercent({ percent: 0 })).toBe(0);
    expect(fundraisingBarPercent({ percent: 42 })).toBe(42);
    expect(fundraisingBarPercent({ percent: 140 })).toBe(100);
  });
});

describe('parseGiftAmount', () => {
  it('reads a typed gift as minor units, in the currency’s own decimals', () => {
    expect(parseGiftAmount('25', 'CAD')).toBe(2_500);
    expect(parseGiftAmount(' 25.5 ', 'CAD')).toBe(2_550);
    expect(parseGiftAmount('25,50', 'EUR')).toBe(2_550);
    expect(parseGiftAmount('0.07', 'GBP')).toBe(7);
    expect(parseGiftAmount('1500', 'JPY')).toBe(1_500);
  });

  it('refuses what it would have to guess at', () => {
    for (const text of ['', 'abc', '-5', '1,250.00', '12.345', '1e3', '0', '0.00']) {
      expect(parseGiftAmount(text, 'CAD')).toBeNull();
    }
    expect(parseGiftAmount('1500.5', 'JPY')).toBeNull();
  });

  it('never loses a cent to floating point', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 99_999_999 }), (minor) => {
        const text = `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
        expect(parseGiftAmount(text, 'USD')).toBe(minor);
      }),
    );
  });
});

describe('giftAmountText', () => {
  it('writes minor units as the gift box reads them', () => {
    expect(giftAmountText(2_500, 'CAD')).toBe('25.00');
    expect(giftAmountText(7, 'GBP')).toBe('0.07');
    expect(giftAmountText(1_500, 'JPY')).toBe('1500');
    expect(giftAmountText(1_234, 'KWD')).toBe('1.234');
  });

  it('round-trips through parseGiftAmount in a zero-, two- and three-decimal currency', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 999_999_999 }),
        fc.constantFrom('JPY', 'EUR', 'KWD'),
        (minor, currency) => {
          expect(parseGiftAmount(giftAmountText(minor, currency), currency)).toBe(minor);
        },
      ),
    );
  });
});
