/**
 * Paid tournament entry — TASK-244c (`TRN-5`; PDD §8.14 "Money", PRD §12 q1354,
 * q1357, q1359).
 *
 * The services over the in-memory store and the money fakes
 * (`fake-payment-ports.ts`): the ledger's status is set by the test, which is
 * the webhook's part. The acceptance cases: two players race for the last paid
 * place and one holds it (the other is waitlisted); a card payment that lands
 * after its hold lapsed is refunded and never overfills; a doubles entry is
 * confirmed only when both shares are paid. Then the refund schedule, the
 * offline rail's audited mark, a cancellation's refunds (a failed one retried
 * by the sweep) and the payout after the tournament ends. The SQL is the
 * integration suite's.
 *
 * TASK-244h (q1362, q1363): the hold after the first paid share, the captain
 * paying a partner's share, and the organizer's offline-fee bills — the sum,
 * `none`, retries to past due, what past due refuses, paying and waiving.
 */

import {
  PICKLEBALL_USAP_2026_PRESET,
  TournamentCheckoutViewSchema,
  TournamentEntryViewSchema,
  allow,
  configKey,
  type ConfigKey,
  type FlagKey,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TournamentRejectedError } from '../../../src/modules/tournament/tournament.errors.js';
import { TournamentAdmissionService } from '../../../src/modules/tournament/tournament-admission.service.js';
import {
  TournamentGate,
  type TournamentActor,
} from '../../../src/modules/tournament/tournament-gate.service.js';
import {
  cappedFee,
  fullRefund,
  shareAmount,
  sharePayout,
  shareRefund,
  withdrawalRefundPercent,
} from '../../../src/modules/tournament/tournament-money.js';
import {
  TournamentOrganizerService,
  type DivisionInput,
} from '../../../src/modules/tournament/tournament-organizer.service.js';
import {
  TournamentFeeBillService,
  nextFeeBillAttempt,
} from '../../../src/modules/tournament/tournament-fee-bill.service.js';
import {
  TournamentPaymentService,
  partnerPaymentDue,
} from '../../../src/modules/tournament/tournament-payment.service.js';
import { TournamentRegistrationService } from '../../../src/modules/tournament/tournament-registration.service.js';
import { FakeFeeBillStore } from './fake-fee-bill-store.js';
import { FakeNotifier, FakeVault } from './fake-notifier.js';
import { FakeMoney } from './fake-payment-ports.js';
import { FakeTournamentStore } from './fake-tournament-store.js';

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-0000000244c1';
const DIRECTOR = 'aaaaaaaa-0000-4000-8000-0000000244c2';
const ANA = 'bbbbbbbb-0000-4000-8000-0000000244c1';
const BEN = 'bbbbbbbb-0000-4000-8000-0000000244c2';
const CY = 'bbbbbbbb-0000-4000-8000-0000000244c3';
const NOW = new Date('2026-12-01T12:00:00.000Z');
const MINUTE = 60_000;
const DAY = 86_400_000;
const STARTS = new Date('2027-01-16T14:00:00.000Z');
const ENDS = new Date('2027-01-16T22:00:00.000Z');

const SINGLES: DivisionInput = {
  name: 'Open singles',
  entryKind: 'singles',
  format: 'round_robin',
  formatSettings: { pools: null, qualifiersPerPool: null, thirdPlace: false },
  capacity: 2,
  entryFeeMinor: 2500,
};
const DOUBLES: DivisionInput = { ...SINGLES, name: 'Mixed doubles', entryKind: 'doubles' };

interface Harness {
  readonly notifier: FakeNotifier;
  readonly vault: FakeVault;
  readonly store: FakeTournamentStore;
  readonly money: FakeMoney;
  readonly config: Map<string, unknown>;
  readonly organizer: TournamentOrganizerService;
  readonly registration: TournamentRegistrationService;
  readonly payments: TournamentPaymentService;
  readonly bills: FakeFeeBillStore;
  readonly feeBills: TournamentFeeBillService;
  readonly audit: { record: ReturnType<typeof vi.fn> };
}

function harness(): Harness {
  const store = new FakeTournamentStore();
  store.seedRuleset({
    sport: 'pickleball',
    key: 'pickleball_usap_2026',
    version: 1,
    name: 'USA Pickleball 2026',
    settings: PICKLEBALL_USAP_2026_PRESET,
    status: 'published',
    createdBy: null,
    publishedAt: new Date('2026-11-25T00:00:00.000Z'),
  });
  const resolver = {
    can: async () => allow({ limit: null, remaining: null, resetsAt: null }),
  };
  const flags = new Set<FlagKey>(['tournaments', 'tournaments_pickleball']);
  const gate = new TournamentGate(
    resolver as never,
    { isOn: async (key: FlagKey) => flags.has(key) } as never,
  );
  // The US row an administrator writes (q1357): both rails.
  const overrides = new Map<string, unknown>([['tournament.payment_rails', ['card', 'offline']]]);
  const config = {
    get: async (key: string) =>
      overrides.has(key) ? overrides.get(key) : configKey(key as ConfigKey)?.default,
  };
  const admission = new TournamentAdmissionService(store.asStore(), config as never);
  const money = new FakeMoney();
  const notifier = new FakeNotifier();
  const vault = new FakeVault();
  const payments = new TournamentPaymentService(
    store.asStore(),
    admission,
    gate,
    config as never,
    money.fees as never,
    money.payouts as never,
    money.billing as never,
    money.ledger as never,
    money.stripe as never,
    notifier.asNotifier(),
  );
  const names = { displayNamesOf: async () => new Map<string, string>() };
  // TASK-244h: the organizer has a saved card, so priced divisions publish.
  money.savedCards.add(ORGANIZER);
  const bills = new FakeFeeBillStore(store);
  const audit = { record: vi.fn(async () => undefined) };
  const feeBills = new TournamentFeeBillService(
    bills.asStore(),
    payments,
    config as never,
    audit as never,
    money.billing as never,
    money.ledger as never,
    notifier.asNotifier(),
  );
  return {
    notifier,
    vault,
    store,
    money,
    config: overrides,
    payments,
    bills,
    feeBills,
    audit,
    organizer: new TournamentOrganizerService(
      store.asStore(),
      gate,
      admission,
      payments,
      feeBills,
      names,
      notifier.asNotifier(),
      audit as never,
    ),
    registration: new TournamentRegistrationService(
      store.asStore(),
      gate,
      admission,
      config as never,
      names,
      payments,
      vault,
      notifier.asNotifier(),
    ),
  };
}

const actor = (userId: string = ORGANIZER): TournamentActor => ({
  userId,
  entitlement: { userId, audience: 'organizer' },
  flags: { userId },
});
const entrant = (userId: string) => ({ userId, flags: { userId } });

async function rejection(run: () => Promise<unknown>): Promise<TournamentRejectedError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function openPaid(
  h: Harness,
  division: DivisionInput = SINGLES,
  feePayer: 'participant' | 'organizer' = 'participant',
): Promise<{ id: string; divisionId: string }> {
  const created = await h.organizer.create(actor(), {
    sport: 'pickleball',
    title: 'Paid Classic',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: STARTS,
    endsAt: ENDS,
    feePayer,
  });
  const withDivision = await h.organizer.addDivision(actor(), created.id, division);
  await h.organizer.publish(actor(), created.id, NOW);
  await h.organizer.openRegistration(actor(), created.id);
  return { id: created.id, divisionId: withDivision.divisions[0]?.id ?? '' };
}

/** Check out a share by card and let the processor say yes. */
async function payByCard(
  h: Harness,
  userId: string,
  tournamentId: string,
  entryId: string,
  at: Date,
): Promise<string> {
  const checkout = await h.payments.checkout(entrant(userId), tournamentId, entryId, at);
  const share = h.store.payments.get(checkout.paymentId);
  const transactionId = share?.transactionId ?? '';
  h.money.decide(transactionId, 'succeeded');
  await h.payments.settle(transactionId, at);
  return transactionId;
}

describe('paid entry: the acceptance cases (TASK-244c)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.money.fee = 200;
  });

  it('lets two players race for the last place: one holds it, the other is waitlisted', async () => {
    const t = await openPaid(h, { ...SINGLES, capacity: 1 });
    const [first, second] = await Promise.all([
      h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW),
      h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW),
    ]);
    expect([first.admission, second.admission].toSorted()).toEqual([
      'pending_payment',
      'waitlisted',
    ]);
    const holder = first.admission === 'pending_payment' ? first : second;
    const holderId = holder.id;
    const holderUser = holder === first ? ANA : BEN;
    expect(TournamentEntryViewSchema.parse(holder)).toMatchObject({
      payment: 'pending',
      paymentRail: 'card',
      paymentDueAt: new Date(NOW.getTime() + 15 * MINUTE).toISOString(),
    });
    // The fee is passed on: share 2500 + fee 200.
    expect(holder.payments).toEqual([
      expect.objectContaining({ shareMinor: 2500, feeMinor: 200, amountMinor: 2700 }),
    ]);

    await payByCard(h, holderUser, t.id, holderId, new Date(NOW.getTime() + 5 * MINUTE));
    const admitted = [...h.store.entries.values()].filter((e) => e.admission === 'confirmed');
    expect(admitted.map((e) => e.id)).toEqual([holderId]);
    expect(h.store.entries.get(holderId)?.payment).toBe('paid');
  });

  it('refunds a card payment that lands after its hold lapsed, and never overfills', async () => {
    const t = await openPaid(h, { ...SINGLES, capacity: 1 });
    const late = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const checkout = await h.payments.checkout(entrant(ANA), t.id, late.id, NOW);
    const transactionId = h.store.payments.get(checkout.paymentId)?.transactionId ?? '';

    // The hold lapses; the next registration's touch releases the place and takes it.
    const after = new Date(NOW.getTime() + 20 * MINUTE);
    const next = await h.registration.register(entrant(BEN), t.id, t.divisionId, {}, after);
    expect(next.admission).toBe('pending_payment');
    expect(h.store.entries.get(late.id)).toMatchObject({
      admission: 'withdrawn',
      payment: 'failed',
    });

    // The webhook for the first card arrives now.
    h.money.decide(transactionId, 'succeeded');
    await h.payments.settle(transactionId, new Date(after.getTime() + MINUTE));
    expect(h.money.refunds).toEqual([{ transactionId, amount: 2700 }]);
    expect(h.store.payments.get(checkout.paymentId)).toMatchObject({
      status: 'refunded',
      refundMinor: 2700,
    });
    const holding = [...h.store.entries.values()].filter((e) =>
      ['pending_payment', 'confirmed', 'offered', 'pending_partner'].includes(e.admission),
    );
    expect(holding.map((e) => e.id)).toEqual([next.id]);
    // A redelivered webhook refunds nothing twice.
    await h.payments.settle(transactionId, new Date(after.getTime() + 2 * MINUTE));
    expect(h.money.refunds).toHaveLength(1);
  });

  it('honours a payment that settles past the deadline while nothing released the place', async () => {
    const t = await openPaid(h, { ...SINGLES, capacity: 1 });
    const entry = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const checkout = await h.payments.checkout(entrant(ANA), t.id, entry.id, NOW);
    const transactionId = h.store.payments.get(checkout.paymentId)?.transactionId ?? '';
    h.money.decide(transactionId, 'succeeded');
    // The webhook lands 30 minutes on; nobody touched the division in between.
    await h.payments.settle(transactionId, new Date(NOW.getTime() + 30 * MINUTE));
    expect(h.store.entries.get(entry.id)?.admission).toBe('confirmed');
    expect(h.money.refunds).toEqual([]);
  });

  it('confirms a doubles entry only when both shares are paid', async () => {
    const t = await openPaid(h, DOUBLES);
    const entry = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    expect(entry.admission).toBe('pending_partner');
    expect(entry.payments).toEqual([]);
    const accepted = await h.registration.answerPartner(entrant(BEN), t.id, entry.id, true, NOW);
    expect(accepted.admission).toBe('pending_payment');
    expect(accepted.payments.map((p) => p.userId).toSorted()).toEqual([ANA, BEN].toSorted());

    await payByCard(h, ANA, t.id, entry.id, new Date(NOW.getTime() + MINUTE));
    expect(h.store.entries.get(entry.id)).toMatchObject({
      admission: 'pending_payment',
      payment: 'pending',
    });
    await payByCard(h, BEN, t.id, entry.id, new Date(NOW.getTime() + 2 * MINUTE));
    expect(h.store.entries.get(entry.id)).toMatchObject({
      admission: 'confirmed',
      payment: 'paid',
    });
  });

  it('refunds the paid share when a doubles hold lapses half paid (after the q1362 window)', async () => {
    const t = await openPaid(h, DOUBLES);
    const entry = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { partnerUserId: BEN },
      NOW,
    );
    await h.registration.answerPartner(entrant(BEN), t.id, entry.id, true, NOW);
    const paid = await payByCard(h, ANA, t.id, entry.id, new Date(NOW.getTime() + MINUTE));
    // TASK-244h: half paid, the hold runs `tournament.partner_payment_hours` (24) from the payment.
    await h.payments.sweep(new Date(NOW.getTime() + 20 * MINUTE), 50);
    expect(h.store.entries.get(entry.id)?.admission).toBe('pending_payment');
    await h.payments.sweep(new Date(NOW.getTime() + 2 * MINUTE + 24 * 3_600_000), 50);
    expect(h.store.entries.get(entry.id)).toMatchObject({
      admission: 'withdrawn',
      payment: 'failed',
    });
    expect(h.money.refunds).toEqual([{ transactionId: paid, amount: 2700 }]);
  });
});

describe('rails, refunds, offline money and payout', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.money.fee = 200;
  });

  it('refuses card entry while the organizer cannot be paid, and a rail the region lacks', async () => {
    const t = await openPaid(h);
    h.money.payable = false;
    const unpayable = await rejection(async () =>
      h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW),
    );
    expect(unpayable.reason).toBe('payee_unpayable');
    h.config.set('tournament.payment_rails', ['offline']);
    const noCard = await rejection(async () =>
      h.registration.register(entrant(ANA), t.id, t.divisionId, { paymentRail: 'card' }, NOW),
    );
    expect(noCard.reason).toBe('rail_unavailable');
    // Offline needs no Connect account: the money never passes JEIGER.
    const offline = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    expect(offline).toMatchObject({ admission: 'pending_payment', paymentRail: 'offline' });
    expect(offline.paymentDueAt).toBe(new Date(NOW.getTime() + 72 * 3_600_000).toISOString());
  });

  it('lets a director mark an offline share paid, audited with its reference', async () => {
    h.config.set('tournament.payment_rails', ['offline']);
    const t = await openPaid(h);
    await h.organizer.addStaff(actor(), t.id, DIRECTOR, 'director');
    const entry = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const share = entry.payments[0];
    expect(share).toMatchObject({ rail: 'offline', feePayer: 'organizer', amountMinor: 2500 });

    // A stranger is told nothing exists; a card checkout is refused.
    const stranger = await rejection(async () =>
      h.payments.markPaid(actor(CY), t.id, entry.id, share?.id ?? '', 'GCash 123', NOW),
    );
    expect(stranger.reason).toBe('not_found');
    const byCard = await rejection(async () =>
      h.payments.checkout(entrant(ANA), t.id, entry.id, NOW),
    );
    expect(byCard.reason).toBe('rail_unavailable');

    const marked = await h.payments.markPaid(
      actor(DIRECTOR),
      t.id,
      entry.id,
      share?.id ?? '',
      'GCash 4417 2290',
      new Date(NOW.getTime() + 3_600_000),
    );
    expect(marked).toMatchObject({ admission: 'confirmed', payment: 'paid' });
    expect(h.store.audit.at(-1)).toMatchObject({
      action: 'payment_marked_paid',
      actorUserId: DIRECTOR,
      entryId: entry.id,
      reason: 'GCash 4417 2290',
      detail: expect.objectContaining({ paymentId: share?.id, amountMinor: 2500 }),
    });
    expect(h.store.payments.get(share?.id ?? '')).toMatchObject({
      status: 'paid',
      verifiedBy: DIRECTOR,
      reference: 'GCash 4417 2290',
    });
    // Marked twice: a conflict, never a second audit row.
    const twice = await rejection(async () =>
      h.payments.markPaid(actor(), t.id, entry.id, share?.id ?? '', 'again', NOW),
    );
    expect(twice.reason).toBe('transition');
    expect(h.store.audit.filter((row) => row.action === 'payment_marked_paid')).toHaveLength(1);
  });

  it('refunds a confirmed withdrawal by the schedule, the fee kept', async () => {
    const t = await openPaid(h);
    const entry = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const charge = await payByCard(h, ANA, t.id, entry.id, NOW);
    // Five days before the start: the 50 % step (7 → 100 %, 2 → 50 %, 0 → 0 %).
    const fiveDaysBefore = new Date(STARTS.getTime() - 5 * DAY);
    const withdrawn = await h.registration.withdraw(entrant(ANA), t.id, entry.id, fiveDaysBefore);
    expect(withdrawn.admission).toBe('withdrawn');
    expect(h.money.refunds).toEqual([{ transactionId: charge, amount: 1250 }]);
    // Decided under the lock, made after the commit.
    expect(h.store.entries.get(entry.id)?.payment).toBe('refunded');
    expect(h.store.payments.get(withdrawn.payments[0]?.id ?? '')).toMatchObject({
      status: 'refunded',
      refundMinor: 1250,
      feeRefundedMinor: 0,
    });
  });

  it('refunds every paid entry in full when the organizer cancels; a failed refund is retried', async () => {
    const t = await openPaid(h);
    const ana = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const ben = await h.registration.register(entrant(BEN), t.id, t.divisionId, {}, NOW);
    const anaCharge = await payByCard(h, ANA, t.id, ana.id, NOW);
    const benCharge = await payByCard(h, BEN, t.id, ben.id, NOW);

    h.money.failNextRefund = true;
    await h.organizer.cancel({ userId: ORGANIZER }, t.id, 'venue flooded', NOW);
    // The first refund failed and stays owed; the second went through.
    expect(h.money.refunds).toEqual([{ transactionId: benCharge, amount: 2500 }]);
    expect(h.store.entries.get(ana.id)?.payment).toBe('refund_pending');

    await h.payments.sweep(new Date(NOW.getTime() + MINUTE), 50);
    // In full of the share; the platform fee is not refundable by default.
    expect(h.money.refunds).toContainEqual({ transactionId: anaCharge, amount: 2500 });
    expect(h.store.entries.get(ana.id)?.payment).toBe('refunded');
    expect(h.store.entries.get(ben.id)?.payment).toBe('refunded');
  });

  it('lets a Super Admin cancel somebody else’s tournament: the same refunds, audited (q1371)', async () => {
    const t = await openPaid(h);
    const ana = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const anaCharge = await payByCard(h, ANA, t.id, ana.id, NOW);
    const admin = '00000000-0000-4000-8000-00000000ad01';

    const cancelled = await h.organizer.adminCancel(admin, t.id, 'organizer unreachable', NOW);
    expect(cancelled.status).toBe('cancelled');
    expect(h.money.refunds).toEqual([{ transactionId: anaCharge, amount: 2500 }]);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: admin,
        action: 'tournament.cancel',
        entityType: 'tournament',
        entityId: t.id,
        after: { status: 'cancelled', reason: 'organizer unreachable' },
      }),
      expect.anything(),
    );
    // A second cancel is a transition refusal, not a second set of refunds.
    await expect(h.organizer.adminCancel(admin, t.id, 'again', NOW)).rejects.toThrow();
    expect(h.money.refunds).toHaveLength(1);
  });

  it('pays the organizer after the tournament ends, net of the fee, once', async () => {
    const t = await openPaid(h, SINGLES, 'organizer');
    const entry = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    expect(entry.payments[0]).toMatchObject({ amountMinor: 2500, feeMinor: 200 });
    await payByCard(h, ANA, t.id, entry.id, NOW);

    await h.payments.sweep(new Date(ENDS.getTime() - MINUTE), 50);
    expect(h.money.transfers).toEqual([]);
    await h.payments.sweep(new Date(ENDS.getTime() + MINUTE), 50);
    await h.payments.sweep(new Date(ENDS.getTime() + 2 * MINUTE), 50);
    expect(h.money.transfers).toHaveLength(1);
    expect(h.money.transfers[0]?.amount).toBe(2300);
  });

  it('answers a checkout with a client secret for the caller’s own share', async () => {
    const t = await openPaid(h);
    const entry = await h.registration.register(entrant(ANA), t.id, t.divisionId, {}, NOW);
    const checkout = await h.payments.checkout(entrant(ANA), t.id, entry.id, NOW);
    expect(TournamentCheckoutViewSchema.parse(checkout).clientSecret).toMatch(/^secret_/u);
    const notMine = await rejection(async () =>
      h.payments.checkout(entrant(BEN), t.id, entry.id, NOW),
    );
    expect(notMine.reason).toBe('not_found');
  });
});

const DAN = 'bbbbbbbb-0000-4000-8000-0000000244a4';
const EVE = 'bbbbbbbb-0000-4000-8000-0000000244a5';
const FAY = 'bbbbbbbb-0000-4000-8000-0000000244a6';
const GUS = 'bbbbbbbb-0000-4000-8000-0000000244a7';
const HOUR = 3_600_000;

/** A doubles entry both members accepted at `at`, waiting for both shares. */
async function heldDoubles(
  h: Harness,
  tournamentId: string,
  divisionId: string,
  captain: string,
  partner: string,
  at: Date = NOW,
) {
  const entry = await h.registration.register(
    entrant(captain),
    tournamentId,
    divisionId,
    { partnerUserId: partner },
    at,
  );
  return h.registration.answerPartner(entrant(partner), tournamentId, entry.id, true, at);
}

/** A priced tournament published (not opened) for the organizer. */
async function publishedPaid(h: Harness): Promise<string> {
  const created = await h.organizer.create(actor(), {
    sport: 'pickleball',
    title: 'Second Classic',
    region: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    startsAt: STARTS,
    endsAt: ENDS,
  });
  await h.organizer.addDivision(actor(), created.id, SINGLES);
  await h.organizer.publish(actor(), created.id, NOW);
  return created.id;
}

describe('doubles payment window and the captain paying (TASK-244h, q1362)', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
    h.money.fee = 200;
  });

  it('extends the hold after the first paid share, and the draw lock still withdraws it', async () => {
    const t = await openPaid(h, { ...DOUBLES, capacity: 3 });
    const held = await heldDoubles(h, t.id, t.divisionId, ANA, BEN);
    expect(held.paymentDueAt).toBe(new Date(NOW.getTime() + 15 * MINUTE).toISOString());

    const paidAt = new Date(NOW.getTime() + MINUTE);
    const charge = await payByCard(h, ANA, t.id, held.id, paidAt);
    // `tournament.partner_payment_hours` (24) from the first payment, not the card's 15 minutes.
    expect(h.store.entries.get(held.id)?.paymentDueAt).toEqual(
      new Date(paidAt.getTime() + 24 * HOUR),
    );
    await h.payments.sweep(new Date(NOW.getTime() + 20 * MINUTE), 50);
    expect(h.store.entries.get(held.id)?.admission).toBe('pending_payment');
    expect(h.money.refunds).toEqual([]);

    // Two complete entries, so the draw can lock; the half-paid one is withdrawn and refunded.
    const second = await heldDoubles(h, t.id, t.divisionId, CY, DAN);
    await payByCard(h, CY, t.id, second.id, paidAt);
    await payByCard(h, DAN, t.id, second.id, paidAt);
    const third = await heldDoubles(h, t.id, t.divisionId, EVE, FAY);
    await payByCard(h, EVE, t.id, third.id, paidAt);
    await payByCard(h, FAY, t.id, third.id, paidAt);
    await h.organizer.closeRegistration(actor(), t.id);
    await h.organizer.lockDraw(actor(), t.id, new Date(NOW.getTime() + 2 * HOUR));
    expect(h.store.entries.get(held.id)).toMatchObject({ admission: 'withdrawn' });
    expect(h.money.refunds).toEqual([{ transactionId: charge, amount: 2700 }]);
  });

  it('caps the extended hold at the tournament’s start, and never shortens it', () => {
    const lateNow = new Date(STARTS.getTime() - 2 * HOUR);
    expect(partnerPaymentDue(lateNow, 24, STARTS)).toEqual(STARTS);
    expect(partnerPaymentDue(NOW, 24, STARTS)).toEqual(new Date(NOW.getTime() + 24 * HOUR));
    // Paid after the start (a late webhook): the deadline is now, never in the past.
    const afterStart = new Date(STARTS.getTime() + HOUR);
    expect(partnerPaymentDue(afterStart, 24, STARTS)).toEqual(afterStart);
  });

  it('lets the captain pay the partner’s share, and never the partner the captain’s', async () => {
    const t = await openPaid(h, DOUBLES);
    const held = await heldDoubles(h, t.id, t.divisionId, ANA, BEN);
    const anas = held.payments.find((share) => share.userId === ANA);
    const bens = held.payments.find((share) => share.userId === BEN);

    const refused = await rejection(async () =>
      h.payments.checkout(entrant(BEN), t.id, held.id, NOW, anas?.id),
    );
    expect(refused.reason).toBe('not_found');
    // A stranger naming a share is told the same.
    const stranger = await rejection(async () =>
      h.payments.checkout(entrant(GUS), t.id, held.id, NOW, bens?.id),
    );
    expect(stranger.reason).toBe('not_found');

    const checkout = await h.payments.checkout(entrant(ANA), t.id, held.id, NOW, bens?.id);
    expect(checkout.paymentId).toBe(bens?.id);
    const charge = h.store.payments.get(checkout.paymentId)?.transactionId ?? '';
    expect(h.money.charges.get(charge)?.request.payerUserId).toBe(ANA);
    h.money.decide(charge, 'succeeded');
    await h.payments.settle(charge, NOW);
    expect(h.store.payments.get(bens?.id ?? '')).toMatchObject({
      status: 'paid',
      payerUserId: BEN,
      paidByUserId: ANA,
    });

    await payByCard(h, ANA, t.id, held.id, NOW);
    expect(h.store.entries.get(held.id)).toMatchObject({ admission: 'confirmed', payment: 'paid' });
    const [mine] = await h.registration.mine(ANA);
    const view = TournamentEntryViewSchema.parse(mine?.entry);
    expect(view.payments.find((share) => share.id === bens?.id)?.paidByUserId).toBe(ANA);
  });
});

describe('offline-fee bills (TASK-244h, q1363)', () => {
  let h: Harness;
  const afterEnd = new Date(ENDS.getTime() + MINUTE);
  beforeEach(() => {
    h = harness();
    h.money.fee = 200;
  });

  /** A finished tournament with one offline share paid, one unpaid and one card share paid. */
  async function endedWithOfflineFees(): Promise<string> {
    const t = await openPaid(h, { ...SINGLES, capacity: 4 }, 'organizer');
    const offlinePaid = await h.registration.register(
      entrant(ANA),
      t.id,
      t.divisionId,
      { paymentRail: 'offline' },
      NOW,
    );
    await h.payments.markPaid(
      actor(),
      t.id,
      offlinePaid.id,
      offlinePaid.payments[0]?.id ?? '',
      'cash',
      NOW,
    );
    await h.registration.register(
      entrant(BEN),
      t.id,
      t.divisionId,
      { paymentRail: 'offline' },
      NOW,
    );
    const card = await h.registration.register(entrant(CY), t.id, t.divisionId, {}, NOW);
    await payByCard(h, CY, t.id, card.id, NOW);
    return t.id;
  }

  it('sums only the fees of offline shares that ended paid, and charges the organizer once', async () => {
    const tournamentId = await endedWithOfflineFees();
    await h.feeBills.sweep(new Date(ENDS.getTime() - MINUTE), 50);
    expect(h.bills.bills.size).toBe(0);

    await h.feeBills.sweep(afterEnd, 50);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + MINUTE), 50);
    const [bill] = [...h.bills.bills.values()];
    expect(h.bills.bills.size).toBe(1);
    expect(bill).toMatchObject({ tournamentId, amountMinor: 200, status: 'paid', attempts: 1 });
    expect(h.money.feeCharges).toEqual([
      expect.objectContaining({
        payerUserId: ORGANIZER,
        amount: 200,
        idempotencyKey: `tournament-fee-bill:${bill?.id ?? ''}:0`,
      }),
    ]);
  });

  it('writes a 0 bill as none and charges nothing', async () => {
    h.money.fee = 0;
    await endedWithOfflineFees();
    await h.feeBills.sweep(afterEnd, 50);
    expect([...h.bills.bills.values()]).toEqual([
      expect.objectContaining({ amountMinor: 0, status: 'none', nextAttemptAt: null }),
    ]);
    expect(h.money.feeCharges).toEqual([]);
  });

  it('retries a declined bill on the schedule, then makes the organizer past due', async () => {
    await endedWithOfflineFees();
    h.money.feeOutcomes.push('failed', 'failed', 'failed');
    await h.feeBills.sweep(afterEnd, 50);
    const bill = [...h.bills.bills.values()][0];
    expect(bill).toMatchObject({ status: 'pending', attempts: 1 });
    expect(bill?.nextAttemptAt).toEqual(new Date(afterEnd.getTime() + 24 * HOUR));
    expect(h.bills.standings.get(ORGANIZER)).toBeUndefined();

    // Not due yet: nothing is tried.
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 23 * HOUR), 50);
    expect(h.money.feeCharges).toHaveLength(1);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 24 * HOUR), 50);
    expect([...h.bills.bills.values()][0]?.nextAttemptAt).toEqual(
      new Date(afterEnd.getTime() + 48 * HOUR),
    );
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 48 * HOUR), 50);
    expect([...h.bills.bills.values()][0]).toMatchObject({
      status: 'failed',
      attempts: 3,
      nextAttemptAt: null,
    });
    expect(h.money.feeCharges.map((charge) => charge.idempotencyKey.split(':').at(-1))).toEqual([
      '0',
      '1',
      '2',
    ]);
    expect(h.bills.standings.get(ORGANIZER)).toBe('past_due');
    expect((await h.feeBills.mine(ORGANIZER)).standing).toBe('past_due');
  });

  it('refuses a priced publish while past due, never a free one or the running of one', async () => {
    const running = await publishedPaid(h);
    h.bills.standings.set(ORGANIZER, 'past_due');

    const priced = await h.organizer.create(actor(), {
      sport: 'pickleball',
      title: 'Third Classic',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: STARTS,
      endsAt: ENDS,
    });
    await h.organizer.addDivision(actor(), priced.id, SINGLES);
    const refused = await rejection(async () => h.organizer.publish(actor(), priced.id, NOW));
    expect(refused.reason).toBe('fee_bill_past_due');

    const free = await h.organizer.create(actor(), {
      sport: 'pickleball',
      title: 'Free Social',
      region: 'US',
      currency: 'USD',
      timezone: 'America/New_York',
      startsAt: STARTS,
      endsAt: ENDS,
    });
    await h.organizer.addDivision(actor(), free.id, { ...SINGLES, entryFeeMinor: 0 });
    expect((await h.organizer.publish(actor(), free.id, NOW)).status).toBe('published');

    // Running what is already published is never blocked.
    expect((await h.organizer.openRegistration(actor(), running)).status).toBe('registration_open');
    const entry = await h.registration.register(
      entrant(ANA),
      running,
      (await h.organizer.manage(ORGANIZER, running)).tournament.divisions[0]?.id ?? '',
      { paymentRail: 'offline' },
      NOW,
    );
    const marked = await h.payments.markPaid(
      actor(),
      running,
      entry.id,
      entry.payments[0]?.id ?? '',
      'cash',
      NOW,
    );
    expect(marked.admission).toBe('confirmed');
  });

  it('restores good standing when the organizer pays the failed bill', async () => {
    await endedWithOfflineFees();
    h.money.feeOutcomes.push('failed', 'failed', 'failed');
    await h.feeBills.sweep(afterEnd, 50);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 24 * HOUR), 50);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 48 * HOUR), 50);
    expect(h.bills.standings.get(ORGANIZER)).toBe('past_due');
    const billId = [...h.bills.bills.keys()][0] ?? '';

    // Not anybody else's to pay.
    const notMine = await rejection(async () => h.feeBills.payNow(ANA, billId, afterEnd));
    expect(notMine.reason).toBe('not_found');

    // A decline by hand is counted and refused; the bill stays failed.
    h.money.feeOutcomes.push('failed');
    const declined = await rejection(async () =>
      h.feeBills.payNow(ORGANIZER, billId, new Date(afterEnd.getTime() + 49 * HOUR)),
    );
    expect(declined.reason).toBe('fee_bill_declined');
    expect(h.bills.bills.get(billId)).toMatchObject({ status: 'failed', attempts: 4 });

    const paid = await h.feeBills.payNow(
      ORGANIZER,
      billId,
      new Date(afterEnd.getTime() + 50 * HOUR),
    );
    expect(paid).toMatchObject({ status: 'paid', attempts: 5 });
    expect(h.money.feeCharges.at(-1)?.idempotencyKey).toBe(`tournament-fee-bill:${billId}:4`);
    expect(h.bills.standings.get(ORGANIZER)).toBe('good');
    // Paid: nothing more is owed.
    const again = await rejection(async () => h.feeBills.payNow(ORGANIZER, billId, afterEnd));
    expect(again.reason).toBe('transition');
  });

  it('lets an administrator waive a failed bill, audited, which restores good standing', async () => {
    const tournamentId = await endedWithOfflineFees();
    h.money.feeOutcomes.push('no_method', 'no_method', 'no_method');
    await h.feeBills.sweep(afterEnd, 50);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 24 * HOUR), 50);
    await h.feeBills.sweep(new Date(afterEnd.getTime() + 48 * HOUR), 50);
    expect(h.bills.standings.get(ORGANIZER)).toBe('past_due');
    const waived = await h.feeBills.waive('admin-1', tournamentId, 'goodwill, venue closed');
    expect(waived).toMatchObject({ status: 'waived', waivedReason: 'goodwill, venue closed' });
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'tournament.fee_bill.waive', actorId: 'admin-1' }),
      expect.anything(),
    );
    expect(h.bills.standings.get(ORGANIZER)).toBe('good');
  });

  it('refuses a priced publish with an offline fee and no saved card', async () => {
    h.money.savedCards.clear();
    const refused = await rejection(async () => publishedPaid(h));
    expect(refused.reason).toBe('offline_fees_need_card');

    // No fee resolved: nothing will be billed, so no card is needed.
    h.money.fee = 0;
    expect(await publishedPaid(h)).toBeTruthy();
    // Card only: the organizer is never billed for offline fees.
    h.money.fee = 200;
    h.config.set('tournament.payment_rails', ['card']);
    expect(await publishedPaid(h)).toBeTruthy();
  });

  it('schedules retries from when the bill was written', () => {
    const written = new Date('2027-01-17T00:00:00.000Z');
    expect(nextFeeBillAttempt(written, 1, [24, 48], written)).toEqual(
      new Date(written.getTime() + 24 * HOUR),
    );
    expect(nextFeeBillAttempt(written, 2, [24, 48], written)).toEqual(
      new Date(written.getTime() + 48 * HOUR),
    );
    expect(nextFeeBillAttempt(written, 3, [24, 48], written)).toBeNull();
    // A retry already overdue is tried now, never in the past.
    const late = new Date(written.getTime() + 30 * HOUR);
    expect(nextFeeBillAttempt(written, 1, [24, 48], late)).toEqual(late);
  });
});

describe('share arithmetic (pure)', () => {
  const passed = { shareMinor: 2500, feeMinor: 200, feePayer: 'participant' as const };
  const absorbed = { ...passed, feePayer: 'organizer' as const };

  it('charges the fee on top when passed on, and not when absorbed', () => {
    expect(shareAmount(passed)).toBe(2700);
    expect(shareAmount(absorbed)).toBe(2500);
    expect(cappedFee(9000, 2500)).toBe(2500);
    expect(cappedFee(-5, 2500)).toBe(0);
  });

  it('refunds by percentage, the fee only when refundable', () => {
    expect(shareRefund(passed, 50, false)).toEqual({ refundMinor: 1250, feeRefundedMinor: 0 });
    expect(shareRefund(passed, 50, true)).toEqual({ refundMinor: 1350, feeRefundedMinor: 100 });
    expect(shareRefund(absorbed, 100, true)).toEqual({ refundMinor: 2500, feeRefundedMinor: 200 });
    expect(fullRefund(passed)).toEqual({ refundMinor: 2700, feeRefundedMinor: 200 });
  });

  it('pays the organizer what was charged, less refunds and the fee kept', () => {
    expect(sharePayout({ ...passed, refundMinor: 0, feeRefundedMinor: 0 })).toBe(2500);
    expect(sharePayout({ ...absorbed, refundMinor: 0, feeRefundedMinor: 0 })).toBe(2300);
    expect(sharePayout({ ...passed, refundMinor: 1250, feeRefundedMinor: 0 })).toBe(1250);
    expect(sharePayout({ ...passed, ...fullRefund(passed) })).toBe(0);
    // An absorbed fee the platform keeps on a full refund is never a negative payout.
    expect(sharePayout({ ...absorbed, refundMinor: 2500, feeRefundedMinor: 0 })).toBe(0);
  });

  it('reads the refund schedule by days before the start', () => {
    const schedule = [
      { daysBefore: 7, refundPercent: 100 },
      { daysBefore: 2, refundPercent: 50 },
      { daysBefore: 0, refundPercent: 0 },
    ];
    expect(withdrawalRefundPercent(schedule, STARTS, new Date(STARTS.getTime() - 8 * DAY))).toBe(
      100,
    );
    expect(withdrawalRefundPercent(schedule, STARTS, new Date(STARTS.getTime() - 7 * DAY))).toBe(
      100,
    );
    expect(withdrawalRefundPercent(schedule, STARTS, new Date(STARTS.getTime() - 3 * DAY))).toBe(
      50,
    );
    expect(withdrawalRefundPercent(schedule, STARTS, new Date(STARTS.getTime() - DAY))).toBe(0);
  });
});
