/**
 * What the organizer's dues and campaign pages offer (TASK-103d · `RSVP-5`):
 * {@link duesWaiveKind}, {@link duesChargeRefundable},
 * {@link fundraisingOrganizerActions} and {@link donationRefundable} — each the
 * rule the service applies under its row lock, read from the summary the page
 * already has, so a button appears exactly where the press would be taken.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  canTransitionDonation,
  canTransitionDuesCharge,
  donationRefundable,
  duesChargeRefundable,
  duesWaiveKind,
  fundraisingOrganizerActions,
  DONATION_STATUSES,
  DUES_CHARGE_STATUSES,
  DUES_PAYOUT_STATUSES,
  FUNDRAISING_CAMPAIGN_STATUSES,
  FUNDRAISING_PAYOUT_STATUSES,
  MEMBER_DUES_STATUSES,
  type FundraisingCampaignStatus,
  type FundraisingDonationRow,
  type FundraisingSummary,
  type MemberDuesStatus,
} from '../src/index.js';

const ID = '7b1d7a64-6c5b-4b5e-9a39-2d5f7c0e1a01';
const AT = '2026-01-15T10:00:00.000Z';

describe('duesWaiveKind', () => {
  it('waives the owed period wherever one is open, and the next one for a paid-up member', () => {
    expect(duesWaiveKind({ status: 'past_due', openChargeId: ID })).toBe('owed');
    expect(duesWaiveKind({ status: 'lapsed', openChargeId: ID })).toBe('owed');
    expect(duesWaiveKind({ status: 'active', openChargeId: ID })).toBe('owed');
    expect(duesWaiveKind({ status: 'active', openChargeId: null })).toBe('next');
    expect(duesWaiveKind({ status: 'trialing', openChargeId: null })).toBe('next');
  });

  it('offers nothing for a first payment in flight, a finished cycle, or an owing member with no period', () => {
    expect(duesWaiveKind({ status: 'pending', openChargeId: ID })).toBeNull();
    expect(duesWaiveKind({ status: 'cancelled', openChargeId: null })).toBeNull();
    expect(duesWaiveKind({ status: 'past_due', openChargeId: null })).toBeNull();
  });

  it('is total over every status', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<MemberDuesStatus>(...MEMBER_DUES_STATUSES),
        fc.boolean(),
        (status, open) => {
          const kind = duesWaiveKind({ status, openChargeId: open ? ID : null });
          if (kind === 'next') expect(['trialing', 'active']).toContain(status);
          if (kind === 'owed') expect(open).toBe(true);
          if (status === 'pending' || status === 'cancelled') expect(kind).toBeNull();
        },
      ),
    );
  });
});

describe('duesChargeRefundable', () => {
  it('is a paid period not yet paid out — and a failed payout moved nothing', () => {
    expect(duesChargeRefundable({ status: 'paid', payoutStatus: 'none' })).toBe(true);
    expect(duesChargeRefundable({ status: 'paid', payoutStatus: 'failed' })).toBe(true);
    expect(duesChargeRefundable({ status: 'paid', payoutStatus: 'pending' })).toBe(false);
    expect(duesChargeRefundable({ status: 'paid', payoutStatus: 'paid' })).toBe(false);
    expect(duesChargeRefundable({ status: 'disputed', payoutStatus: 'none' })).toBe(false);
    expect(duesChargeRefundable({ status: 'open', payoutStatus: 'none' })).toBe(false);
  });

  it('never offers a move the charge table refuses', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DUES_CHARGE_STATUSES),
        fc.constantFrom(...DUES_PAYOUT_STATUSES),
        (status, payoutStatus) => {
          if (duesChargeRefundable({ status, payoutStatus })) {
            expect(canTransitionDuesCharge(status, 'refunded')).toBe(true);
            expect(['none', 'failed']).toContain(payoutStatus);
          }
        },
      ),
    );
  });
});

const donation = (status: FundraisingDonationRow['status']): FundraisingDonationRow => ({
  id: ID,
  eventId: ID,
  status,
  currency: 'GBP',
  amountMinor: 1_000,
  feeMinor: 40,
  totalMinor: 1_040,
  refundedMinor: 0,
  anonymous: false,
  paidAt: AT,
  createdAt: AT,
  donorName: 'Ada',
});

const summary = (
  status: FundraisingCampaignStatus,
  donations: readonly FundraisingDonationRow[] = [],
): Pick<FundraisingSummary, 'campaign' | 'donations'> => ({
  campaign: {
    eventId: ID,
    status,
    goalMinor: 50_000,
    currency: 'GBP',
    deadline: AT,
    closedAt: status === 'active' ? null : AT,
    totals: {
      goalMinor: 50_000,
      raisedMinor: 0,
      remainingMinor: 50_000,
      percent: 0,
      goalReached: false,
      donorCount: 0,
      donationCount: 0,
      pledgedMinor: 0,
      pledgeCount: 0,
    },
    updatedAt: AT,
  },
  donations: [...donations],
});

describe('fundraisingOrganizerActions', () => {
  it('edits and closes an active campaign only', () => {
    for (const status of FUNDRAISING_CAMPAIGN_STATUSES) {
      const actions = fundraisingOrganizerActions(summary(status));
      expect(actions.edit).toBe(status === 'active');
      expect(actions.close).toBe(status === 'active');
    }
  });

  it('locks the currency once any donation row exists, whatever its status (q1041)', () => {
    expect(fundraisingOrganizerActions(summary('active')).currencyLocked).toBe(false);
    for (const status of DONATION_STATUSES) {
      expect(
        fundraisingOrganizerActions(summary('active', [donation(status)])).currencyLocked,
      ).toBe(true);
    }
  });
});

describe('donationRefundable', () => {
  it('is a collected gift before the payout is claimed (q1038)', () => {
    expect(donationRefundable(donation('paid'), { status: 'none' })).toBe(true);
    expect(donationRefundable(donation('paid'), { status: 'failed' })).toBe(true);
    expect(donationRefundable(donation('paid'), { status: 'pending' })).toBe(false);
    expect(donationRefundable(donation('paid'), { status: 'paid' })).toBe(false);
    expect(donationRefundable(donation('pending'), { status: 'none' })).toBe(false);
    expect(donationRefundable(donation('disputed'), { status: 'none' })).toBe(false);
  });

  it('never offers a move the donation table refuses', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DONATION_STATUSES),
        fc.constantFrom(...FUNDRAISING_PAYOUT_STATUSES),
        (status, payout) => {
          if (donationRefundable(donation(status), { status: payout })) {
            expect(canTransitionDonation(status, 'refunded')).toBe(true);
          }
        },
      ),
    );
  });
});
