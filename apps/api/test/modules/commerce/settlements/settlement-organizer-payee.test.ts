/**
 * TASK-222 (`CS-8`, `PAY-3`; PRD §12 q1341 — the owner's option B — and q1342):
 * a Meetup with no venue pays its organizer while `meetup_organizer_payee` is
 * on. Opening fixes the organizer as the payee and charges every guest but
 * them; the charge time asks whether the organizer can be paid; the payout
 * needs no venue booking, takes no venue commission and transfers to the
 * organizer's own account. Over the same in-memory fakes as the venue's tests.
 */

import { describe, expect, it } from 'vitest';

import { settlementPayee } from '../../../../src/modules/commerce/settlements/settlement.entity.js';
import { SettlementPayoutService } from '../../../../src/modules/commerce/settlements/settlement-payout.service.js';
import { SettlementService } from '../../../../src/modules/commerce/settlements/settlement.service.js';
import { FakeAudit, FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
import {
  CHARGE_B,
  EVENT,
  FakeAnnouncer,
  FakeBilling,
  FakeBusinesses,
  FakeConnect,
  FakeCostShare,
  FakeFees,
  FakeLedger,
  FakeMetrics,
  FakeRefunds,
  FakeScheduler,
  FakeSettlementStore,
  ORGANIZER,
  PARTICIPANT,
  PAYER,
  SETTLEMENT,
  T0,
  VENUE,
  at,
  chargeRow,
  settlementRow,
  termsOf,
} from './settlement-fakes.js';

function build(flagOn = true) {
  const store = new FakeSettlementStore();
  const ledger = new FakeLedger();
  const connect = new FakeConnect();
  const billing = new FakeBilling();
  const announcer = new FakeAnnouncer();
  const scheduler = new FakeScheduler();
  const fees = new FakeFees();
  const stripe = new FakeStripeGateway();
  const costShare = new FakeCostShare();
  const asked: { key: string; userId: unknown }[] = [];
  const flags = {
    isOn: async (key: string, context: { userId?: string }) => {
      asked.push({ key, userId: context.userId });
      return flagOn;
    },
  };
  const booking: { value: { status: string; businessId: string } | null } = { value: null };
  const settlements = new SettlementService(
    store as never,
    new FakeConfigStore() as never,
    ledger as never,
    ledger as never,
    new FakeRefunds() as never,
    connect as never,
    billing as never,
    new FakeBusinesses() as never,
    announcer as never,
    scheduler as never,
    new FakeAudit() as never,
    new FakeMetrics() as never,
    fees as never,
    stripe,
    costShare as never,
    undefined,
    flags as never,
  );
  const payouts = new SettlementPayoutService(
    store as never,
    settlements,
    new FakeConfigStore() as never,
    ledger as never,
    new FakeRefunds() as never,
    connect as never,
    announcer as never,
    new FakeAudit() as never,
    new FakeMetrics() as never,
    fees as never,
    stripe,
    { bookingFor: async () => booking.value } as never,
  );
  return {
    settlements,
    payouts,
    store,
    ledger,
    connect,
    billing,
    announcer,
    scheduler,
    fees,
    stripe,
    costShare,
    asked,
    booking,
  };
}

const NO_VENUE = { venueBusinessId: null } as const;

describe('settlementPayee', () => {
  it('names the venue, else the organizer, else nobody', () => {
    expect(settlementPayee({ venueBusinessId: VENUE, payeeUserId: null })).toEqual({
      ownerType: 'business',
      id: VENUE,
    });
    expect(settlementPayee({ venueBusinessId: null, payeeUserId: ORGANIZER })).toEqual({
      ownerType: 'user',
      id: ORGANIZER,
    });
    expect(settlementPayee({ venueBusinessId: null, payeeUserId: null })).toBeNull();
    // A row from before the column, or a hand-built one, has no organizer payee.
    expect(
      settlementPayee({ venueBusinessId: null, payeeUserId: undefined as unknown as null }),
    ).toBeNull();
  });
});

describe('opening a venueless Meetup’s settlement', () => {
  it('pays the organizer and charges every guest but them', async () => {
    const world = build();
    world.costShare.terms = termsOf(NO_VENUE);
    world.fees.fee = 250;

    const row = await world.settlements.open(EVENT, T0);

    expect(row).toMatchObject({
      status: 'scheduled',
      venueBusinessId: null,
      payeeUserId: ORGANIZER,
      depositAmount: '0',
      region: null,
      stream: 'commission_costshare',
    });
    const charges = [...world.store.charges.values()];
    expect(charges.map((charge) => [charge.party, charge.payerUserId, charge.amount])).toEqual([
      ['participant', PAYER, '5000'],
    ]);
    expect(world.asked).toEqual([{ key: 'meetup_organizer_payee', userId: ORGANIZER }]);
    expect(world.scheduler.charges).toEqual([{ id: row?.id, at: row?.chargeDueAt }]);
  });

  it('settles nothing when the switch is off for the organizer', async () => {
    const world = build(false);
    world.costShare.terms = termsOf(NO_VENUE);

    expect(await world.settlements.open(EVENT, T0)).toMatchObject({
      status: 'not_required',
      closeReason: 'no_venue',
      payeeUserId: null,
    });
    expect(world.store.charges.size).toBe(0);
  });

  it('leaves a venueless Date Event unsettled, without asking the switch', async () => {
    const world = build();
    world.costShare.terms = termsOf({ ...NO_VENUE, type: 'date' });

    expect(await world.settlements.open(EVENT, T0)).toMatchObject({ closeReason: 'no_venue' });
    expect(world.asked).toEqual([]);
  });

  it('collects nothing when the organizer covers everything', async () => {
    const world = build();
    world.costShare.terms = termsOf({
      ...NO_VENUE,
      scheme: 'ORGANIZER_ALL',
      parties: [
        { party: 'organizer', participantId: null, userId: ORGANIZER, name: 'Olive', pct: 100 },
        { party: 'participant', participantId: PARTICIPANT, userId: PAYER, name: 'Pat', pct: 0 },
      ],
    });

    expect(await world.settlements.open(EVENT, T0)).toMatchObject({
      status: 'not_required',
      closeReason: 'no_cost',
      payeeUserId: null,
    });
    expect(world.store.charges.size).toBe(0);
    expect(world.scheduler.charges).toHaveLength(0);
  });
});

describe('the charge time of an organizer’s settlement', () => {
  const organizers = { venueBusinessId: null, payeeUserId: ORGANIZER, depositAmount: '0' };

  it('holds it, charging nobody, while the organizer cannot be paid', async () => {
    const world = build();
    world.store.put(settlementRow(organizers));
    world.store.putCharge(chargeRow());
    world.connect.payable(ORGANIZER, false);

    await world.settlements.chargeDue(SETTLEMENT, at(-1).getTime(), T0);

    expect(world.store.settlement()).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_not_payable',
    });
    expect(world.store.charge().status).toBe('scheduled');
  });

  it('charges a guest toward the organizer once they can be paid', async () => {
    const world = build();
    world.costShare.terms = termsOf(NO_VENUE);
    world.store.put(settlementRow(organizers));
    world.store.putCharge(chargeRow());
    world.connect.payable(ORGANIZER);
    world.billing.methods.set(PAYER, 'pm_card');

    await world.settlements.chargeDue(SETTLEMENT, null, T0);

    expect(world.store.charge()).toMatchObject({ status: 'paid' });
    expect(world.ledger.recorded[0]).toMatchObject({
      type: 'settlement',
      payerId: PAYER,
      payeeId: ORGANIZER,
    });
  });
});

describe('paying the organizer out', () => {
  it('needs no venue booking, takes no venue commission and pays their own account', async () => {
    const world = build();
    world.store.put(
      settlementRow({
        venueBusinessId: null,
        payeeUserId: ORGANIZER,
        depositAmount: '0',
        status: 'collected',
        payoutDueAt: at(-1),
      }),
    );
    world.store.putCharge(
      chargeRow({ status: 'paid', transactionId: 'txn-a' }),
      chargeRow({ id: CHARGE_B, status: 'paid', transactionId: 'txn-b' }),
    );
    world.connect.payable(ORGANIZER);
    world.fees.fee = 1_000;

    await world.payouts.payoutDue(SETTLEMENT, null, T0);

    expect(world.ledger.recorded[0]).toMatchObject({
      type: 'payout',
      payeeId: ORGANIZER,
      stream: 'commission_costshare',
      amount: 9_500,
      feeAmount: 0,
      metadata: { transfer_amount: '9500' },
    });
    const [transfer] = [...world.stripe.transfers.values()];
    expect(transfer).toMatchObject({ amount: 9_500, destination: `acct_${ORGANIZER}` });
    expect(world.store.settlement()).toMatchObject({ status: 'paid_out', payoutStatus: 'paid' });
  });

  it('holds it when the organizer can no longer be paid', async () => {
    const world = build();
    world.store.put(
      settlementRow({
        venueBusinessId: null,
        payeeUserId: ORGANIZER,
        status: 'collected',
        payoutDueAt: at(-1),
      }),
    );
    world.connect.payable(ORGANIZER, false);

    await world.payouts.payoutDue(SETTLEMENT, null, T0);

    expect(world.store.settlement()).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_not_payable',
    });
    expect(world.stripe.transfers.size).toBe(0);
  });
});
