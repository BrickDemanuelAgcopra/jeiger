/**
 * `SettlementPayoutService` (P77 · `CS-8`, `PAY-3`; ADR-085) over in-memory
 * fakes: the payout only for an accepted booking and a payable venue, the
 * gross/fee/transfer arithmetic, a failure that can be retried, finance's
 * retry, and a cancellation's refunds and retained deposit.
 */

import { describe, expect, it } from 'vitest';

import { SettlementPayoutService } from '../../../../src/modules/commerce/settlements/settlement-payout.service.js';
import { SettlementService } from '../../../../src/modules/commerce/settlements/settlement.service.js';
import { FeeCurrencyMismatchError } from '../../../../src/modules/monetization/fees/fee.port.js';
import { ADMIN, FakeAudit, FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
import {
  CHARGE_A,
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
  SETTLEMENT,
  T0,
  VENUE,
  at,
  chargeRow,
  settlementRow,
  termsOf,
} from './settlement-fakes.js';

function build() {
  const store = new FakeSettlementStore();
  const config = new FakeConfigStore();
  const ledger = new FakeLedger();
  const refunds = new FakeRefunds();
  const connect = new FakeConnect();
  const announcer = new FakeAnnouncer();
  const audit = new FakeAudit();
  const metrics = new FakeMetrics();
  const fees = new FakeFees();
  const stripe = new FakeStripeGateway();
  const costShare = new FakeCostShare();
  costShare.terms = termsOf();
  const booking: { value: { status: string; businessId: string } | null } = {
    value: { status: 'accepted', businessId: VENUE },
  };
  const settlements = new SettlementService(
    store as never,
    config as never,
    ledger as never,
    ledger as never,
    refunds as never,
    connect as never,
    new FakeBilling() as never,
    new FakeBusinesses() as never,
    announcer as never,
    new FakeScheduler() as never,
    audit as never,
    metrics as never,
    fees as never,
    stripe,
    costShare as never,
  );
  const service = new SettlementPayoutService(
    store as never,
    settlements,
    config as never,
    ledger as never,
    refunds as never,
    connect as never,
    announcer as never,
    audit as never,
    metrics as never,
    fees as never,
    stripe,
    { bookingFor: async () => booking.value } as never,
  );
  return {
    service,
    store,
    config,
    ledger,
    refunds,
    connect,
    announcer,
    audit,
    metrics,
    fees,
    stripe,
    booking,
  };
}

type World = ReturnType<typeof build>;

/** A collected settlement with two paid shares of 5 000, fee 250 each. */
function collected(world: World, extra: Parameters<typeof settlementRow>[0] = {}) {
  world.store.put(settlementRow({ status: 'collected', payoutDueAt: at(-1), ...extra }));
  world.store.putCharge(
    chargeRow({ status: 'paid', transactionId: 'txn-a' }),
    chargeRow({ id: CHARGE_B, status: 'paid', transactionId: 'txn-b' }),
  );
}

describe('the payout time', () => {
  it('does nothing for a settlement that is missing, not collected, already paying, moved or early', async () => {
    const world = build();
    await world.service.payoutDue(SETTLEMENT, null, T0);
    world.store.put(settlementRow({ status: 'collecting' }));
    await world.service.payoutDue(SETTLEMENT, null, T0);
    world.store.put(settlementRow({ status: 'collected', payoutStatus: 'pending' }));
    await world.service.payoutDue(SETTLEMENT, null, T0);
    world.store.put(settlementRow({ status: 'collected', payoutDueAt: at(-1) }));
    await world.service.payoutDue(SETTLEMENT, at(-2).getTime(), T0);
    world.store.put(settlementRow({ status: 'collected', payoutDueAt: at(1) }));
    await world.service.payoutDue(SETTLEMENT, null, T0);
    expect(world.ledger.recorded).toHaveLength(0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('does nothing when the settlement moved under the lock', async () => {
    const world = build();
    collected(world);
    world.connect.payable();
    world.store.lockSettlement = async () => settlementRow({ status: 'on_hold' });
    await world.service.payoutDue(SETTLEMENT, null, T0);
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('holds for finance when the venue never accepted the booking, or it is another venue’s', async () => {
    const world = build();
    collected(world);
    world.connect.payable();
    world.booking.value = null;
    await world.service.payoutDue(SETTLEMENT, null, T0);
    expect(world.store.settlement()).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_booking_not_accepted',
    });
    expect(world.announcer.kinds()).toEqual(['held']);
    expect(world.metrics.payouts).toEqual(['held']);

    const other = build();
    collected(other);
    other.booking.value = { status: 'accepted', businessId: 'elsewhere' };
    await other.service.payoutDue(SETTLEMENT, at(-1).getTime(), T0);
    expect(other.store.settlement().holdReason).toBe('venue_booking_not_accepted');
  });

  it('holds when the venue cannot be paid', async () => {
    const world = build();
    collected(world);
    await world.service.payoutDue(SETTLEMENT, null, T0);
    expect(world.store.settlement().holdReason).toBe('venue_not_payable');
  });

  it('pays the venue what was collected less both commissions, and closes the settlement', async () => {
    const world = build();
    collected(world);
    world.connect.payable();
    world.fees.fee = 1_000;
    world.fees.rowId = 'venue-fee';

    await world.service.payoutDue(SETTLEMENT, null, T0);

    expect(world.ledger.recorded[0]).toMatchObject({
      type: 'payout',
      amount: 9_500,
      feeAmount: 1_000,
      feeScheduleId: 'venue-fee',
      metadata: { transfer_amount: '8500', kind: 'settlement' },
    });
    const [transfer] = [...world.stripe.transfers.values()];
    expect(transfer).toMatchObject({ amount: 8_500, destination: `acct_${VENUE}` });
    expect(world.store.settlement()).toMatchObject({
      status: 'paid_out',
      payoutStatus: 'paid',
      paidOutAt: T0,
      closedAt: T0,
    });
    expect(world.metrics.payouts).toEqual(['paid']);
    expect(world.metrics.lags[0]).toMatchObject({ stage: 'paid_out' });
    expect(world.announcer.kinds()).toEqual(['paid_out']);
  });
});

describe('executing a payout', () => {
  it('does nothing for a missing settlement, one already paid, or one with no venue', async () => {
    const world = build();
    await world.service.execute(SETTLEMENT, null, T0);
    world.store.put(settlementRow({ payoutStatus: 'paid' }));
    await world.service.execute(SETTLEMENT, null, T0);
    world.store.put(settlementRow({ venueBusinessId: null }));
    await world.service.execute(SETTLEMENT, null, T0);
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('prices no commission in a currency the schedule does not price, and reuses the recorded row', async () => {
    const world = build();
    collected(world, { payoutTransactionId: 'existing-payout' });
    world.ledger.row({ id: 'existing-payout', type: 'payout' });
    world.connect.payable();
    world.fees.error = new FeeCurrencyMismatchError('commission_venue_booking', 'EUR', 'GBP');

    await world.service.execute(SETTLEMENT, null, T0);

    expect(world.ledger.recorded).toHaveLength(0);
    expect([...world.stripe.transfers.values()][0]?.amount).toBe(9_500);
    expect(world.ledger.rows.get('existing-payout')?.status).toBe('succeeded');
  });

  it('transfers nothing when there is nothing to transfer, and still marks it paid', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collected' }));

    await world.service.execute(SETTLEMENT, null, T0);

    expect(world.stripe.transfers.size).toBe(0);
    expect(world.store.settlement()).toMatchObject({ status: 'paid_out', payoutStatus: 'paid' });
  });

  it('marks a retained deposit paid without moving a refunded settlement', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'refunded', payoutStatus: 'pending' }));
    world.connect.payable();

    await world.service.execute(SETTLEMENT, 2_000, T0);

    expect(world.ledger.recorded[0]).toMatchObject({
      amount: 2_000,
      metadata: { kind: 'retained_deposit' },
    });
    expect(world.store.settlement()).toMatchObject({ status: 'refunded', payoutStatus: 'paid' });
  });

  it('announces nothing when the settlement vanished before the final write', async () => {
    const world = build();
    collected(world);
    world.connect.payable();
    world.store.lockSettlement = async () => null;

    await world.service.execute(SETTLEMENT, null, T0);
    expect(world.metrics.payouts).toEqual(['paid']);
    expect(world.announcer.changes).toHaveLength(0);
  });

  it('records a failure that can be retried when the venue cannot be paid now', async () => {
    const world = build();
    collected(world);
    world.connect.payable(VENUE, false);

    await world.service.execute(SETTLEMENT, null, T0);

    expect(world.metrics.payouts).toEqual(['failed']);
    expect(world.store.settlement().payoutStatus).toBe('failed');
  });

  it('records nothing attempted when the ledger row could not be written', async () => {
    const world = build();
    collected(world, { payoutStatus: 'pending' });
    world.ledger.failRecord = true;

    await world.service.execute(SETTLEMENT, null, T0);
    expect(world.store.settlement().payoutStatus).toBe('none');
  });

  it('fails when Stripe is not configured, and lets any other pricing failure fail the payout', async () => {
    const world = build();
    collected(world);
    world.connect.payable();
    world.stripe.configured = false;
    await world.service.execute(SETTLEMENT, null, T0);
    expect(world.store.settlement().payoutStatus).toBe('failed');

    const pricing = build();
    collected(pricing);
    pricing.fees.error = new Error('fees unreachable');
    await pricing.service.execute(SETTLEMENT, null, T0);
    expect(pricing.metrics.payouts).toEqual(['failed']);
  });

  it('survives the failure bookkeeping itself failing or finding no row', async () => {
    const world = build();
    collected(world);
    world.ledger.failRecord = true;
    world.store.lockSettlement = async () => null;
    await expect(world.service.execute(SETTLEMENT, null, T0)).resolves.toBeUndefined();

    const broken = build();
    collected(broken);
    broken.ledger.failRecord = true;
    broken.store.lockSettlement = async () => {
      throw new Error('db down');
    };
    await expect(broken.service.execute(SETTLEMENT, null, T0)).resolves.toBeUndefined();
  });
});

describe('finance retries a payout', () => {
  it('refuses what does not exist or has nothing to retry', async () => {
    const world = build();
    await expect(world.service.retryPayout(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_found',
    });
    world.store.put(settlementRow({ status: 'collected', payoutStatus: 'none' }));
    await expect(world.service.retryPayout(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
  });

  it('pays a failed payout again, audited', async () => {
    const world = build();
    collected(world, { payoutStatus: 'failed' });
    world.connect.payable();

    const row = await world.service.retryPayout(SETTLEMENT, ADMIN, T0);

    expect(row).toMatchObject({ status: 'paid_out' });
    expect(world.audit.records).toEqual([
      expect.objectContaining({ action: 'settlement.payout_retry', actorId: ADMIN }),
    ]);
  });

  it('approves a payout held for a booking the venue never accepted', async () => {
    const world = build();
    collected(world, {
      status: 'on_hold',
      holdReason: 'venue_booking_not_accepted',
      heldFrom: 'collected',
    });
    world.connect.payable();
    const find = world.store.findById.bind(world.store);
    world.store.findById = async (id: string) =>
      world.store.settlement().status === 'paid_out' ? null : find(id);

    const row = await world.service.retryPayout(SETTLEMENT, ADMIN, T0);

    expect(world.store.transitions[0]).toMatchObject({
      to: 'collected',
      reason: 'payout_approved',
      actor: { type: 'admin', id: ADMIN },
    });
    // The re-read found nothing, so the decided row is answered.
    expect(row.id).toBe(SETTLEMENT);
  });
});

describe('the payout sweep', () => {
  it('pays each due settlement and survives one that throws', async () => {
    const world = build();
    world.store.duePayout = [settlementRow({ id: 'a' }), settlementRow({ id: 'b' })];
    let calls = 0;
    world.store.findById = async () => {
      calls += 1;
      if (calls === 1) throw new Error('db blip');
      return null;
    };

    expect(await world.service.sweep(T0, 10)).toBe(2);
  });
});

describe('a cancelled event', () => {
  it('leaves a missing or closed settlement alone', async () => {
    const world = build();
    await world.service.eventCancelled(EVENT, T0);
    world.store.put(settlementRow({ status: 'paid_out' }));
    await world.service.eventCancelled(EVENT, T0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('cancels unpaid shares and their intents when nothing was paid', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.ledger.row({ id: 'open-link', providerRef: null });
    world.store.putCharge(
      chargeRow({ status: 'action_required', transactionId: 'open-link' }),
      chargeRow({ id: CHARGE_B, status: 'unpaid' }),
    );

    await world.service.eventCancelled(EVENT, T0);

    expect(world.store.charge(CHARGE_A).status).toBe('cancelled');
    expect(world.store.charge(CHARGE_B).status).toBe('unpaid');
    expect(world.ledger.rows.get('open-link')?.status).toBe('cancelled');
    expect(world.store.settlement()).toMatchObject({
      status: 'cancelled',
      closeReason: 'event_cancelled',
      retainedAmount: '0',
    });
    expect(world.announcer.kinds()).toEqual(['cancelled']);
  });

  it('keeps the deposit for a venue that accepted, refunds the rest and pays the deposit out', async () => {
    const world = build();
    collected(world);
    world.connect.payable();

    await world.service.eventCancelled(EVENT, T0);

    expect(world.refunds.issued.map((refund) => refund['amount'])).toEqual([4_000, 4_000]);
    expect(world.store.charge(CHARGE_A)).toMatchObject({
      status: 'partially_refunded',
      refundedAmount: '4000',
    });
    expect(world.announcer.refundNotices).toEqual([
      { chargeId: CHARGE_A, amount: 4_000, retained: true },
      { chargeId: CHARGE_B, amount: 4_000, retained: true },
    ]);
    expect(world.ledger.recorded[0]).toMatchObject({
      amount: 2_000,
      metadata: { kind: 'retained_deposit' },
    });
    expect(world.store.settlement()).toMatchObject({ status: 'refunded', payoutStatus: 'paid' });
    expect(world.announcer.kinds()).toContain('refunded');
  });

  it('refunds everything when the rule is off or the booking was not accepted', async () => {
    const world = build();
    collected(world);
    world.config.set('settlement.deposit_retained_on_cancel', false);
    await world.service.eventCancelled(EVENT, T0);
    expect(world.refunds.issued.map((refund) => refund['amount'])).toEqual([5_000, 5_000]);
    expect(world.store.charge(CHARGE_A).status).toBe('refunded');

    const unaccepted = build();
    collected(unaccepted);
    unaccepted.booking.value = { status: 'requested', businessId: VENUE };
    await unaccepted.service.eventCancelled(EVENT, T0);
    expect(unaccepted.store.settlement().retainedAmount).toBe('0');
  });

  it('leaves a charge as it was when its refund failed, and skips charges with no payment', async () => {
    const world = build();
    world.config.set('settlement.deposit_retained_on_cancel', false);
    world.store.put(settlementRow({ status: 'collected' }));
    world.store.putCharge(
      chargeRow({ status: 'paid', transactionId: 'txn-a' }),
      chargeRow({ id: CHARGE_B, status: 'paid', transactionId: null }),
    );
    world.refunds.fail = true;

    await world.service.eventCancelled(EVENT, T0);

    expect(world.store.charge(CHARGE_A).status).toBe('paid');
    expect(world.store.charge(CHARGE_B).status).toBe('paid');
    expect(world.announcer.refundNotices).toHaveLength(0);
  });

  it('sends no refund notice when the charge vanished under the lock', async () => {
    const world = build();
    world.config.set('settlement.deposit_retained_on_cancel', false);
    world.store.put(settlementRow({ status: 'collected' }));
    world.store.putCharge(chargeRow({ status: 'paid', transactionId: 'txn-a' }));
    const lock = world.store.lockCharges.bind(world.store);
    let locks = 0;
    world.store.lockCharges = async (manager: unknown, id: string) => {
      locks += 1;
      return locks > 1 ? [] : lock(manager, id);
    };

    await world.service.eventCancelled(EVENT, T0);
    expect(world.refunds.issued).toHaveLength(1);
    expect(world.announcer.refundNotices).toHaveLength(0);
  });
});

describe('finance closes a settlement', () => {
  it('refunds every paid share in full, audited', async () => {
    const world = build();
    collected(world);

    const row = await world.service.refundByAdmin(SETTLEMENT, ADMIN, T0);

    expect(row).toMatchObject({ status: 'refunded', closeReason: 'admin_refunded' });
    expect(world.refunds.issued).toHaveLength(2);
    expect(world.audit.records).toEqual([
      expect.objectContaining({ action: 'settlement.refund', actorId: ADMIN }),
    ]);
  });

  it('refuses a refund with nothing paid or a dispute open, and a missing settlement', async () => {
    const world = build();
    await expect(world.service.refundByAdmin(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_found',
    });
    world.store.put(settlementRow({ status: 'collecting' }));
    await expect(world.service.refundByAdmin(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
    world.store.putCharge(
      chargeRow({ status: 'paid' }),
      chargeRow({ id: CHARGE_B, status: 'disputed' }),
    );
    await expect(world.service.refundByAdmin(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
  });

  it('cancels a settlement nobody paid into, and refuses one with money in it', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());
    expect(await world.service.cancelByAdmin(SETTLEMENT, ADMIN, T0)).toMatchObject({
      status: 'cancelled',
      closeReason: 'admin_cancelled',
    });

    const paid = build();
    collected(paid);
    await expect(paid.service.cancelByAdmin(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
    const closed = build();
    closed.store.put(settlementRow({ status: 'paid_out' }));
    await expect(closed.service.cancelByAdmin(SETTLEMENT, ADMIN, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });
  });

  it('answers the closed row when it cannot be re-read', async () => {
    const world = build();
    world.store.put(settlementRow());
    const find = world.store.findById.bind(world.store);
    world.store.findById = async (id: string) =>
      world.store.settlement().status === 'cancelled' ? null : find(id);
    expect(await world.service.cancelByAdmin(SETTLEMENT, ADMIN, T0)).toMatchObject({
      id: SETTLEMENT,
      status: 'cancelled',
    });

    const refund = build();
    collected(refund);
    const findRefund = refund.store.findById.bind(refund.store);
    refund.store.findById = async (id: string) =>
      refund.store.settlement().status === 'refunded' ? null : findRefund(id);
    expect(await refund.service.refundByAdmin(SETTLEMENT, ADMIN, T0)).toMatchObject({
      status: 'refunded',
    });
  });
});
