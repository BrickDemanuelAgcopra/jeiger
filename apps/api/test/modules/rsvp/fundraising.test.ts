/**
 * Fundraising campaigns end to end on a fake clock (P103b · `RSVP-5`): setting
 * a campaign, donating, pledging, the totals every page reads, refunds,
 * disputes, closing, the payout, a cancelled event, the sweep and the webhook's
 * redelivery. The SQL — the CHECKs, the trigger, `totalsFor` against
 * `fundraisingTotals` — is `fundraising.integration.test.ts`'s.
 */

import { describe, expect, it } from 'vitest';

import { DonationPaymentListener } from '../../../src/modules/rsvp/fundraising/fundraising-listeners.js';
import { RsvpRejectedError } from '../../../src/modules/rsvp/rsvp-errors.js';
import {
  actorOf,
  DONOR,
  DONOR_TWO,
  EVENT,
  fundraisingHarness,
  ORGANIZER,
  type FundraisingHarnessOptions,
} from './support/fundraising-harness.js';

const NOW = new Date('2026-11-01T00:00:00.000Z');
const DEADLINE = new Date('2026-12-01T00:00:00.000Z');
const later = (ms: number): Date => new Date(NOW.getTime() + ms);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function withCampaign(options: FundraisingHarnessOptions = {}) {
  const h = fundraisingHarness(options);
  await h.campaigns.put(
    actorOf(ORGANIZER),
    EVENT,
    { goalMinor: 10_000, currency: 'CAD', deadline: DEADLINE.toISOString() },
    NOW,
  );
  const campaign = [...h.store.campaigns.values()][0];
  if (campaign === undefined) throw new Error('no campaign');
  return { ...h, campaignId: campaign.id };
}

/** Donate and have the card go through, the way the webhook would say it. */
async function give(
  h: Awaited<ReturnType<typeof withCampaign>>,
  donor: string,
  amountMinor: number,
  extra: { anonymous?: boolean; pledgeId?: string } = {},
  at: Date = NOW,
) {
  const result = await h.donors.donate(
    actorOf(donor),
    EVENT,
    {
      amountMinor,
      anonymous: extra.anonymous ?? false,
      ...(extra.pledgeId ? { pledgeId: extra.pledgeId } : {}),
    },
    at,
  );
  if (result.transactionId === null) throw new Error('no transaction');
  h.ledger.set(result.transactionId, 'succeeded');
  await h.settlement.settle(result.donation.id, at);
  return result;
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RsvpRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('setting a campaign', () => {
  it('lets only an editor of a fundraising event start one, and audits it', async () => {
    const h = fundraisingHarness();
    const input = { goalMinor: 5_000, currency: 'CAD', deadline: DEADLINE.toISOString() };
    expect(await rejection(h.campaigns.put(actorOf(DONOR), EVENT, input, NOW))).toBe('not_found');
    const view = await h.campaigns.put(actorOf(ORGANIZER), EVENT, input, NOW);
    expect(view.status).toBe('active');
    expect(view.totals.raisedMinor).toBe(0);
    expect(h.audit.record).toHaveBeenCalledTimes(1);
    expect(h.timers.scheduleClose).toHaveBeenCalledWith(expect.any(String), DEADLINE, NOW);
  });

  it('refuses an event of another kind', async () => {
    const h = fundraisingHarness({ eventType: 'meetup' });
    const input = { goalMinor: 5_000, currency: 'CAD', deadline: DEADLINE.toISOString() };
    expect(await rejection(h.campaigns.put(actorOf(ORGANIZER), EVENT, input, NOW))).toBe(
      'fundraising_not_fundraising_event',
    );
  });

  it('refuses a deadline in the past or beyond the longest campaign', async () => {
    const h = fundraisingHarness({ config: { 'fundraising.max_duration_days': 30 } });
    const past = { goalMinor: 5_000, currency: 'CAD', deadline: later(-HOUR).toISOString() };
    const far = { goalMinor: 5_000, currency: 'CAD', deadline: later(31 * DAY).toISOString() };
    expect(await rejection(h.campaigns.put(actorOf(ORGANIZER), EVENT, past, NOW))).toBe(
      'fundraising_deadline_invalid',
    );
    expect(await rejection(h.campaigns.put(actorOf(ORGANIZER), EVENT, far, NOW))).toBe(
      'fundraising_deadline_invalid',
    );
  });

  it('fixes the currency once anybody has given, but not the goal', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 1_000);
    const usd = { goalMinor: 20_000, currency: 'USD', deadline: DEADLINE.toISOString() };
    expect(await rejection(h.campaigns.put(actorOf(ORGANIZER), EVENT, usd, NOW))).toBe(
      'fundraising_currency_locked',
    );
    const view = await h.campaigns.put(actorOf(ORGANIZER), EVENT, { ...usd, currency: 'CAD' }, NOW);
    expect(view.goalMinor).toBe(20_000);
    expect(view.totals.percent).toBe(5);
  });

  it('moves every open pledge’s reminder with the deadline', async () => {
    const h = await withCampaign();
    await h.donors.pledge(actorOf(DONOR), EVENT, { amountMinor: 2_000, anonymous: false }, NOW);
    const moved = later(40 * DAY);
    await h.campaigns.put(
      actorOf(ORGANIZER),
      EVENT,
      { goalMinor: 10_000, currency: 'CAD', deadline: moved.toISOString() },
      NOW,
    );
    const pledge = [...h.store.pledges.values()][0];
    expect(pledge?.remindAt).toEqual(new Date(moved.getTime() - 48 * HOUR));
  });
});

describe('donating', () => {
  it('charges the gift plus the fee on top, on a card entered on the page', async () => {
    const h = await withCampaign({ feeBps: 500 });
    const result = await h.donors.donate(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 2_000, anonymous: false },
      NOW,
    );
    expect(result.clientSecret).toBe('pi_secret');
    expect(result.donation.status).toBe('pending');
    expect(result.donation).toMatchObject({ amountMinor: 2_000, feeMinor: 100, totalMinor: 2_100 });
    expect(h.billing.checkouts).toEqual([
      expect.objectContaining({
        amount: 2_100,
        feeAmount: 100,
        key: `donation:${result.donation.id}`,
      }),
    ]);
    expect(h.timers.scheduleSettle).toHaveBeenCalledTimes(1);
    // Nothing is raised until the money arrives.
    const view = await h.donors.view(DONOR, actorOf(DONOR), EVENT, NOW);
    expect(view.campaign?.totals.raisedMinor).toBe(0);
  });

  it('counts a gift once however often the webhook says so', async () => {
    const h = await withCampaign();
    const listener = new DonationPaymentListener(h.store as never, h.settlement);
    const result = await h.donors.donate(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 2_500, anonymous: false },
      NOW,
    );
    const transactionId = result.transactionId ?? '';
    h.ledger.set(transactionId, 'succeeded');
    const envelope = {
      id: 'evt-1',
      name: 'donation.payment.updated',
      subject: { type: 'transaction', id: transactionId },
      payload: { transactionId, status: 'succeeded' },
    } as never;
    await listener.onPayment(envelope);
    await listener.onPayment(envelope);
    await listener.onPayment(envelope);
    const view = await h.donors.view(DONOR, actorOf(DONOR), EVENT, NOW);
    expect(view.campaign?.totals).toMatchObject({
      raisedMinor: 2_500,
      donationCount: 1,
      donorCount: 1,
    });
    expect(h.notifier.received).toHaveBeenCalledTimes(1);
    expect(h.store.transitions.filter((t) => t.toStatus === 'paid')).toHaveLength(1);
  });

  it('ignores an announcement for a payment no donation cites', async () => {
    const h = await withCampaign();
    const listener = new DonationPaymentListener(h.store as never, h.settlement);
    await expect(
      listener.onPayment({
        id: 'evt-2',
        name: 'donation.payment.updated',
        subject: { type: 'transaction', id: 'nobody' },
        payload: {},
      } as never),
    ).resolves.toBeUndefined();
  });

  it('settles the donor’s own open payment when they look', async () => {
    const h = await withCampaign();
    const result = await h.donors.donate(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 1_000, anonymous: false },
      NOW,
    );
    h.ledger.set(result.transactionId ?? '', 'succeeded');
    const view = await h.donors.view(DONOR, actorOf(DONOR), EVENT, NOW);
    expect(view.mine?.donations[0]?.status).toBe('paid');
    expect(view.campaign?.totals.raisedMinor).toBe(1_000);
  });

  it('records a declined card as failed, and honours money that arrives later', async () => {
    const h = await withCampaign();
    const result = await h.donors.donate(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 1_000, anonymous: false },
      NOW,
    );
    h.ledger.set(result.transactionId ?? '', 'failed');
    await h.settlement.settle(result.donation.id, NOW);
    expect(h.store.donations.get(result.donation.id)?.status).toBe('failed');
    h.ledger.set(result.transactionId ?? '', 'succeeded');
    await h.settlement.settle(result.donation.id, NOW);
    expect(h.store.donations.get(result.donation.id)?.status).toBe('paid');
  });

  it('refuses once the campaign has closed, when the flag is off, or when nobody can be paid', async () => {
    const closed = await withCampaign();
    expect(
      await rejection(
        closed.donors.donate(
          actorOf(DONOR),
          EVENT,
          { amountMinor: 100, anonymous: false },
          DEADLINE,
        ),
      ),
    ).toBe('fundraising_campaign_closed');
    const off = await withCampaign({ flag: false });
    expect(
      await rejection(
        off.donors.donate(actorOf(DONOR), EVENT, { amountMinor: 100, anonymous: false }, NOW),
      ),
    ).toBe('fundraising_unavailable');
    const unpaid = await withCampaign({ payable: false });
    expect(
      await rejection(
        unpaid.donors.donate(actorOf(DONOR), EVENT, { amountMinor: 100, anonymous: false }, NOW),
      ),
    ).toBe('payouts_unavailable');
  });

  it('holds a gift to the configured bounds when they are set', async () => {
    const h = await withCampaign({
      config: { 'fundraising.amount_limits': { minMinor: 500, maxMinor: 100_000 } },
    });
    expect(
      await rejection(
        h.donors.donate(actorOf(DONOR), EVENT, { amountMinor: 100, anonymous: false }, NOW),
      ),
    ).toBe('price_out_of_range');
  });

  it('charges no fee to a donor whose plan exempts them', async () => {
    const h = await withCampaign({ feeExempt: true });
    const result = await h.donors.donate(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 2_000, anonymous: false },
      NOW,
    );
    expect(result.donation.feeMinor).toBe(0);
    expect(h.fees.resolveFee).not.toHaveBeenCalled();
  });
});

describe('pledges and the totals', () => {
  it('keeps one open pledge per person, and moves a kept pledge from pledged to raised', async () => {
    const h = await withCampaign();
    const pledge = await h.donors.pledge(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 3_000, anonymous: false },
      NOW,
    );
    expect(
      await rejection(
        h.donors.pledge(actorOf(DONOR), EVENT, { amountMinor: 1_000, anonymous: false }, NOW),
      ),
    ).toBe('fundraising_pledge_exists');
    let totals = (await h.donors.view(null, null, EVENT, NOW)).campaign?.totals;
    expect(totals).toMatchObject({ pledgedMinor: 3_000, pledgeCount: 1, raisedMinor: 0 });

    await give(h, DONOR, 3_000, { pledgeId: pledge.id });
    totals = (await h.donors.view(null, null, EVENT, NOW)).campaign?.totals;
    expect(totals).toMatchObject({ pledgedMinor: 0, pledgeCount: 0, raisedMinor: 3_000 });
    expect(h.store.pledges.get(pledge.id)).toMatchObject({ status: 'fulfilled' });
  });

  it('refuses to keep somebody else’s pledge', async () => {
    const h = await withCampaign();
    const pledge = await h.donors.pledge(
      actorOf(DONOR),
      EVENT,
      { amountMinor: 3_000, anonymous: false },
      NOW,
    );
    expect(
      await rejection(
        h.donors.donate(
          actorOf(DONOR_TWO),
          EVENT,
          { amountMinor: 3_000, anonymous: false, pledgeId: pledge.id },
          NOW,
        ),
      ),
    ).toBe('fundraising_pledge_not_found');
  });

  it('lets a pledger withdraw, and counts the goal, donors and percent from gifts only', async () => {
    const h = await withCampaign();
    await h.donors.pledge(actorOf(DONOR_TWO), EVENT, { amountMinor: 9_000, anonymous: false }, NOW);
    await h.donors.withdrawPledge(actorOf(DONOR_TWO), EVENT);
    await give(h, DONOR, 4_000);
    await give(h, DONOR, 2_000);
    await give(h, DONOR_TWO, 6_000, { anonymous: true });
    const totals = (await h.donors.view(null, null, EVENT, NOW)).campaign?.totals;
    expect(totals).toEqual({
      goalMinor: 10_000,
      raisedMinor: 12_000,
      remainingMinor: 0,
      percent: 120,
      goalReached: true,
      donorCount: 2,
      donationCount: 3,
      pledgedMinor: 0,
      pledgeCount: 0,
    });
  });
});

describe('the donor list', () => {
  it('names nobody who asked to stay anonymous — not the public, not the organizer', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 1_000);
    await give(h, DONOR_TWO, 2_000, { anonymous: true });
    const list = await h.donors.donors(null, EVENT, 1);
    expect(list.total).toBe(2);
    expect(list.items.map((item) => item.displayName).toSorted()).toEqual(
      ['Donor One', null].toSorted(),
    );
    const summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    const anonymous = summary.donations.find((row) => row.anonymous);
    expect(anonymous?.donorName).toBeNull();
    // An anonymous donor's id is never even looked up.
    for (const call of h.names.displayNamesOf.mock.calls as unknown as string[][][]) {
      expect(call[0]).not.toContain(DONOR_TWO);
    }
  });
});

describe('refunds', () => {
  it('asks Stripe first, then takes the gift out of the totals once', async () => {
    const h = await withCampaign({ feeBps: 500 });
    const { donation } = await give(h, DONOR, 2_000);
    await h.campaigns.refund(actorOf(ORGANIZER), EVENT, donation.id, 'duplicate', NOW);
    expect(h.billing.refunds).toEqual([expect.objectContaining({ amount: 2_100 })]);
    expect(h.store.donations.get(donation.id)).toMatchObject({
      status: 'refunded',
      refundedMinor: '2100',
      refundRequestedAt: null,
    });
    const summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    expect(summary.campaign.totals.raisedMinor).toBe(0);
    expect(summary.refundedMinor).toBe(2_100);
    expect(h.notifier.refunded).toHaveBeenCalledTimes(1);
    expect(
      await rejection(h.campaigns.refund(actorOf(ORGANIZER), EVENT, donation.id, 'again', NOW)),
    ).toBe('fundraising_donation_not_refundable');
  });

  it('keeps the fee when the operator says it is not refundable', async () => {
    const h = await withCampaign({ feeBps: 500, config: { 'fundraising.fee_refundable': false } });
    const { donation } = await give(h, DONOR, 2_000);
    await h.campaigns.refund(actorOf(ORGANIZER), EVENT, donation.id, 'asked', NOW);
    expect(h.billing.refunds).toEqual([expect.objectContaining({ amount: 2_000 })]);
  });

  it('leaves a refused refund paid, with no hold on the payout', async () => {
    const h = await withCampaign();
    const { donation } = await give(h, DONOR, 2_000);
    h.billing.refuseRefund = true;
    expect(
      await rejection(h.campaigns.refund(actorOf(ORGANIZER), EVENT, donation.id, 'x', NOW)),
    ).toBe('fundraising_donation_not_refundable');
    expect(h.store.donations.get(donation.id)).toMatchObject({
      status: 'paid',
      refundRequestedAt: null,
    });
  });

  it('refuses a refund once the campaign has been paid out', async () => {
    const h = await withCampaign();
    const { donation } = await give(h, DONOR, 2_000);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    await h.payouts.execute(h.campaignId, later(4 * DAY));
    expect(
      await rejection(h.campaigns.refund(actorOf(ORGANIZER), EVENT, donation.id, 'late', NOW)),
    ).toBe('fundraising_donation_not_refundable');
  });

  it('refuses a donor who does not run the event, with a 404', async () => {
    const h = await withCampaign();
    const { donation } = await give(h, DONOR, 2_000);
    expect(
      await rejection(h.campaigns.refund(actorOf(DONOR), EVENT, donation.id, 'mine', NOW)),
    ).toBe('not_found');
  });

  it('reconciles a refund recorded somewhere else, and lifts a crashed hold', async () => {
    const h = await withCampaign();
    const { donation, transactionId } = await give(h, DONOR, 2_000);
    h.ledger.set(transactionId ?? '', 'refunded', 2_100);
    await h.settlement.settle(donation.id, NOW);
    expect(h.store.donations.get(donation.id)?.status).toBe('refunded');

    const second = await give(h, DONOR_TWO, 1_000);
    await h.store.patchDonation({} as never, second.donation.id, { refundRequestedAt: NOW });
    await h.campaigns.sweep(later(2 * HOUR), 50);
    expect(h.store.donations.get(second.donation.id)).toMatchObject({
      status: 'paid',
      refundRequestedAt: null,
    });
  });
});

describe('closing and the payout', () => {
  it('expires open pledges at the deadline and pays out the gifts, not the fees, once', async () => {
    const h = await withCampaign({ feeBps: 500 });
    await give(h, DONOR, 4_000);
    await give(h, DONOR_TWO, 1_000);
    await h.donors.pledge(actorOf(DONOR), EVENT, { amountMinor: 500, anonymous: false }, NOW);

    const job = { id: h.campaignId, dueAt: DEADLINE.getTime() };
    expect(await h.campaigns.closeDue(job, later(-HOUR))).toBe(false);
    expect(await h.campaigns.closeDue(job, DEADLINE)).toBe(true);
    const campaign = h.store.campaigns.get(h.campaignId);
    expect(campaign).toMatchObject({ status: 'closed', closedAt: DEADLINE });
    expect([...h.store.pledges.values()][0]?.status).toBe('expired');
    const due = campaign?.payoutDueAt ?? DEADLINE;
    expect(due).toEqual(new Date(DEADLINE.getTime() + 72 * HOUR));

    expect(await h.payouts.execute(h.campaignId, DEADLINE)).toBe(false);
    expect(await h.payouts.execute(h.campaignId, due)).toBe(true);
    expect(await h.payouts.execute(h.campaignId, due)).toBe(false);
    expect(h.stripe.createTransfer).toHaveBeenCalledTimes(1);
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 5_000,
        idempotencyKey: `fundraising-payout:${h.campaignId}`,
      }),
    );
    expect(h.store.campaigns.get(h.campaignId)).toMatchObject({
      payoutStatus: 'paid',
      payoutAmountMinor: '5000',
    });
    expect(h.notifier.payoutSent).toHaveBeenCalledWith(expect.anything(), ORGANIZER, 5_000);
  });

  it('refuses gifts after closing', async () => {
    const h = await withCampaign();
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    expect(
      await rejection(
        h.donors.donate(actorOf(DONOR), EVENT, { amountMinor: 100, anonymous: false }, NOW),
      ),
    ).toBe('fundraising_campaign_closed');
  });

  it('holds the payout while a gift is disputed, and pays the rest once it is lost', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 4_000);
    const disputed = await give(h, DONOR_TWO, 1_000);
    h.ledger.set(disputed.transactionId ?? '', 'disputed');
    await h.settlement.settle(disputed.donation.id, NOW);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    const due = later(3 * DAY);
    expect(await h.payouts.execute(h.campaignId, due)).toBe(false);
    expect(h.store.campaigns.get(h.campaignId)?.payoutFailureReason).toBe('donation_disputed');
    let summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    expect(summary.payout.blockedReason).toBe('donation_disputed');
    expect(summary.campaign.totals.raisedMinor).toBe(5_000);

    h.ledger.set(disputed.transactionId ?? '', 'reversed');
    await h.settlement.settle(disputed.donation.id, NOW);
    summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    expect(summary.campaign.totals.raisedMinor).toBe(4_000);
    expect(summary.chargedBackMinor).toBeGreaterThan(0);
    expect(await h.payouts.execute(h.campaignId, due)).toBe(true);
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 4_000 }),
    );
  });

  it('waits while a payment is still open', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 4_000);
    await h.donors.donate(actorOf(DONOR_TWO), EVENT, { amountMinor: 1_000, anonymous: false }, NOW);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    expect(await h.payouts.execute(h.campaignId, later(3 * DAY))).toBe(false);
    expect(h.store.campaigns.get(h.campaignId)?.payoutFailureReason).toBe('payment_pending');
  });

  it('refunds money that settles after the payout was claimed', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 4_000);
    const late = await h.donors.donate(
      actorOf(DONOR_TWO),
      EVENT,
      { amountMinor: 1_000, anonymous: false },
      NOW,
    );
    h.ledger.set(late.transactionId ?? '', 'failed');
    await h.settlement.settle(late.donation.id, NOW);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    await h.payouts.execute(h.campaignId, later(3 * DAY));
    expect(h.stripe.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 4_000 }),
    );

    h.ledger.set(late.transactionId ?? '', 'succeeded');
    await h.settlement.settle(late.donation.id, later(4 * DAY));
    expect(h.store.donations.get(late.donation.id)?.status).toBe('refunded');
    expect(h.billing.refunds).toEqual([
      expect.objectContaining({ transactionId: late.transactionId }),
    ]);
  });

  it('says why nothing is moving while nobody can be paid', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 4_000);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    h.payoutAccounts.payableAccount.mockResolvedValue(null);
    expect(await h.payouts.execute(h.campaignId, later(3 * DAY))).toBe(false);
    const summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    expect(summary.payout).toMatchObject({ status: 'none', blockedReason: 'no_payout_account' });
  });
});

describe('a cancelled event', () => {
  it('cancels the campaign, cancels pledges and refunds every gift in full', async () => {
    const h = await withCampaign({ feeBps: 500, config: { 'fundraising.fee_refundable': false } });
    await give(h, DONOR, 2_000);
    await give(h, DONOR_TWO, 1_000);
    await h.donors.pledge(actorOf(DONOR), EVENT, { amountMinor: 500, anonymous: false }, NOW);
    expect(await h.campaigns.cancelForEvent(EVENT, NOW)).toBe(2);
    expect(h.store.campaigns.get(h.campaignId)?.status).toBe('cancelled');
    expect([...h.store.pledges.values()][0]?.status).toBe('cancelled');
    // Fee included, whatever `fundraising.fee_refundable` says (q1039).
    expect(h.billing.refunds.map((r) => r.amount).toSorted()).toEqual([1_050, 2_100]);
    const summary = await h.campaigns.summary(actorOf(ORGANIZER), EVENT);
    expect(summary.campaign.totals.raisedMinor).toBe(0);
    expect(await h.payouts.execute(h.campaignId, later(10 * DAY))).toBe(false);
  });

  it('retries a refund that failed on the next sweep', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 2_000);
    h.billing.refuseRefund = true;
    expect(await h.campaigns.cancelForEvent(EVENT, NOW)).toBe(0);
    h.billing.refuseRefund = false;
    await h.campaigns.sweep(later(HOUR), 50);
    expect(h.billing.refunds).toHaveLength(1);
  });

  it('refunds nothing once the campaign has been paid out', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 2_000);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    await h.payouts.execute(h.campaignId, later(3 * DAY));
    expect(await h.campaigns.cancelForEvent(EVENT, later(4 * DAY))).toBe(0);
    expect(h.store.campaigns.get(h.campaignId)?.status).toBe('closed');
    expect(h.billing.refunds).toEqual([]);
  });
});

describe('the sweep', () => {
  it('closes what is due, abandons stale payments and reminds each open pledge once', async () => {
    const h = await withCampaign();
    await h.donors.pledge(actorOf(DONOR), EVENT, { amountMinor: 1_000, anonymous: false }, NOW);
    const open = await h.donors.donate(
      actorOf(DONOR_TWO),
      EVENT,
      { amountMinor: 1_000, anonymous: false },
      NOW,
    );

    const remindAt = new Date(DEADLINE.getTime() - 48 * HOUR);
    await h.campaigns.sweep(remindAt, 50);
    await h.campaigns.sweep(new Date(remindAt.getTime() + HOUR), 50);
    expect(h.notifier.pledgeReminder).toHaveBeenCalledTimes(1);
    expect(h.store.donations.get(open.donation.id)?.status).toBe('failed');

    await h.campaigns.sweep(DEADLINE, 50);
    expect(h.store.campaigns.get(h.campaignId)?.status).toBe('closed');
  });

  it('pays out a closed campaign whose job never ran', async () => {
    const h = await withCampaign();
    await give(h, DONOR, 3_000);
    await h.campaigns.closeEarly(actorOf(ORGANIZER), EVENT, NOW);
    const result = await h.campaigns.sweep(later(4 * DAY), 50);
    expect(result.acted).toBeGreaterThan(0);
    expect(h.stripe.createTransfer).toHaveBeenCalledTimes(1);
  });
});
