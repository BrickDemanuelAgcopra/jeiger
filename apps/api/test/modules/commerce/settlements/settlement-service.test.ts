/**
 * `SettlementService` (P77 · `CS-8`, `PAY-3`; ADR-085) over in-memory fakes:
 * opening with the terms fixed, the charge time (saved card or a pay link), a
 * saved-card attempt's every outcome, the webhook outcomes, the sweep's
 * retries, reminders and closing windows, holds and disputes, and a moved
 * event. Every assertion is a status, a transition, a ledger row or a notice
 * the service writes; the SQL is `settlements.integration.test.ts`'s.
 */

import { describe, expect, it } from 'vitest';

import { StripeCallError } from '../../../../src/modules/commerce/stripe/stripe.gateway.js';
import {
  SettlementRejectedError,
  SettlementService,
  contextOf,
} from '../../../../src/modules/commerce/settlements/settlement.service.js';
import { FeeCurrencyMismatchError } from '../../../../src/modules/monetization/fees/fee.port.js';
import { FakeAudit, FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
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
  ORGANIZER,
  PAYER,
  SETTLEMENT,
  T0,
  at,
  chargeRow,
  settlementRow,
  termsOf,
} from './settlement-fakes.js';

function build(options: { trust?: boolean; trustFails?: boolean } = {}) {
  const store = new FakeSettlementStore();
  const config = new FakeConfigStore();
  const ledger = new FakeLedger();
  const refunds = new FakeRefunds();
  const connect = new FakeConnect();
  const billing = new FakeBilling();
  const businesses = new FakeBusinesses();
  const announcer = new FakeAnnouncer();
  const scheduler = new FakeScheduler();
  const audit = new FakeAudit();
  const metrics = new FakeMetrics();
  const fees = new FakeFees();
  const stripe = new FakeStripeGateway();
  const costShare = new FakeCostShare();
  const filed: Record<string, unknown>[] = [];
  const trust =
    options.trust === false
      ? undefined
      : {
          open: async (input: Record<string, unknown>) => {
            if (options.trustFails === true) throw new Error('trust down');
            filed.push(input);
            return { caseId: 'case' };
          },
        };
  const service = new SettlementService(
    store as never,
    config as never,
    ledger as never,
    ledger as never,
    refunds as never,
    connect as never,
    billing as never,
    businesses as never,
    announcer as never,
    scheduler as never,
    audit as never,
    metrics as never,
    fees as never,
    stripe,
    costShare as never,
    trust as never,
  );
  return {
    service,
    store,
    config,
    ledger,
    refunds,
    connect,
    billing,
    businesses,
    announcer,
    scheduler,
    audit,
    metrics,
    fees,
    stripe,
    costShare,
    filed,
  };
}

type World = ReturnType<typeof build>;

/** A charge in `processing` with a saved card, and its settlement collecting. */
function processing(world: World, extra: Parameters<typeof chargeRow>[0] = {}) {
  world.store.put(settlementRow({ status: 'collecting' }));
  world.store.putCharge(chargeRow({ status: 'processing', attempts: 1, ...extra }));
  world.billing.methods.set(PAYER, 'pm_card');
}

/** A ledger row whose metadata names a charge. */
function paymentFor(world: World, chargeId = CHARGE_A, confirm = 'off_session') {
  const row = world.ledger.row({ id: `txn-${chargeId}-${confirm}` });
  world.ledger.metadata.set(row.id, { settlement_charge_id: chargeId, confirm });
  return row;
}

describe('contextOf', () => {
  it('scopes rules to the venue’s country when there is one', () => {
    expect(contextOf({ region: 'GB' })).toEqual({ region: 'GB' });
    expect(contextOf({ region: null })).toEqual({});
  });
});

describe('opening a settlement', () => {
  it('returns the existing row on a redelivery', async () => {
    const world = build();
    world.store.put(settlementRow());

    expect(await world.service.open(EVENT, T0)).toMatchObject({ id: SETTLEMENT });
    expect(world.announcer.changes).toHaveLength(0);
  });

  it('opens nothing for an event that is not a confirmed cost share', async () => {
    const world = build();
    expect(await world.service.open(EVENT, T0)).toBeNull();
  });

  it('records a settlement with no venue as not required', async () => {
    const world = build();
    world.costShare.terms = termsOf({ venueBusinessId: null, startsAt: null });

    const row = await world.service.open(EVENT, T0);

    expect(row).toMatchObject({ status: 'not_required', closeReason: 'no_venue', region: null });
    expect(world.announcer.kinds()).toEqual(['opened']);
    expect(world.scheduler.charges).toHaveLength(0);
  });

  it('treats a venue that cannot be read as no venue', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    world.businesses.fail = true;

    expect(await world.service.open(EVENT, T0)).toMatchObject({ closeReason: 'no_venue' });
  });

  it('records a free event as not required, at the venue', async () => {
    const world = build();
    world.costShare.terms = termsOf({ finalCostMinor: -5 });
    world.businesses.venue();

    expect(await world.service.open(EVENT, T0)).toMatchObject({
      status: 'not_required',
      closeReason: 'no_cost',
      venueBusinessId: expect.any(String),
      totalAmount: '0',
    });
  });

  it('fixes each share, its commission and the deposit, and schedules the charge', async () => {
    const world = build();
    world.costShare.terms = termsOf({ decidedByRps: true });
    world.businesses.venue();
    world.fees.fee = 9_999;
    world.fees.rowId = 'fee-row';

    const row = await world.service.open(EVENT, T0);

    expect(row).toMatchObject({
      status: 'scheduled',
      depositAmount: '2000',
      stream: 'commission_rps',
      region: 'GB',
    });
    const charges = [...world.store.charges.values()];
    expect(
      charges.map((charge) => [charge.amount, charge.feeAmount, charge.feeScheduleId]),
    ).toEqual([
      ['5000', '5000', 'fee-row'],
      ['5000', '5000', 'fee-row'],
    ]);
    expect(world.scheduler.charges).toEqual([{ id: row?.id, at: row?.chargeDueAt }]);
  });

  it('charges no commission in a currency the schedule does not price, and no deposit without pricing', async () => {
    const world = build();
    world.costShare.terms = termsOf({ durationMin: null });
    world.businesses.venue(undefined, { venuePricing: null, address: null });
    world.fees.error = new FeeCurrencyMismatchError('commission_costshare', 'EUR', 'GBP');

    const row = await world.service.open(EVENT, T0);

    expect(row).toMatchObject({ depositAmount: '0', region: null, eventEndsAt: null });
    expect([...world.store.charges.values()].map((charge) => charge.feeAmount)).toEqual(['0', '0']);
  });

  it('lets any other pricing failure through', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    world.businesses.venue();
    world.fees.error = new Error('fee table unreachable');

    await expect(world.service.open(EVENT, T0)).rejects.toThrow('fee table unreachable');
  });

  it('announces nothing when the insert found a row already there', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    world.businesses.venue();
    world.store.insertIgnored = true;
    // The row appears between the read and the insert: a concurrent delivery.
    const findByEvent = world.store.findByEvent.bind(world.store);
    let reads = 0;
    world.store.findByEvent = async (eventId: string) => {
      reads += 1;
      if (reads === 1) return null;
      world.store.put(settlementRow());
      return findByEvent(eventId);
    };

    expect(await world.service.open(EVENT, T0)).toMatchObject({ id: SETTLEMENT });
    expect(world.announcer.changes).toHaveLength(0);
  });
});

describe('the charge time', () => {
  it('leaves everything scheduled while Stripe is not configured', async () => {
    const world = build();
    world.stripe.configured = false;
    world.store.put(settlementRow());

    await world.service.chargeDue(SETTLEMENT, null, T0);
    expect(world.store.settlement().status).toBe('scheduled');
  });

  it('does nothing for a settlement that is gone, moved on, rescheduled or not yet due', async () => {
    const world = build();
    await world.service.chargeDue(SETTLEMENT, null, T0);

    world.store.put(settlementRow({ status: 'collecting' }));
    await world.service.chargeDue(SETTLEMENT, null, T0);

    world.store.put(settlementRow());
    await world.service.chargeDue(SETTLEMENT, at(-5).getTime(), T0);

    world.store.put(settlementRow({ chargeDueAt: at(2) }));
    await world.service.chargeDue(SETTLEMENT, null, T0);

    expect(world.store.transitions).toHaveLength(0);
  });

  it('does nothing when the settlement moved between the read and the lock', async () => {
    const world = build();
    world.connect.payable();
    world.store.put(settlementRow());
    const lock = world.store.lockSettlement.bind(world.store);
    world.store.lockSettlement = async (manager: unknown, id: string) => {
      world.store.put(settlementRow({ status: 'on_hold' }));
      return lock(manager, id);
    };

    await world.service.chargeDue(SETTLEMENT, null, T0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('holds a settlement whose venue cannot be paid, charging nobody', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());

    await world.service.chargeDue(SETTLEMENT, at(-1).getTime(), T0);

    expect(world.store.settlement()).toMatchObject({
      status: 'on_hold',
      holdReason: 'venue_not_payable',
      heldFrom: 'scheduled',
    });
    expect(world.store.charge().status).toBe('scheduled');
    expect(world.announcer.kinds()).toEqual(['held']);
    expect(world.metrics.payouts).toEqual(['held']);
  });

  it('charges a saved card, asks a payer without one through a link, and completes when both are settled', async () => {
    const world = build();
    world.connect.payable();
    world.costShare.terms = termsOf();
    world.store.put(settlementRow());
    world.store.putCharge(
      chargeRow(),
      chargeRow({ id: CHARGE_B, payerUserId: null, party: 'participant' }),
      chargeRow({ id: 'already-paid', status: 'paid' }),
    );
    world.billing.methods.set(PAYER, 'pm_card');

    await world.service.chargeDue(SETTLEMENT, null, T0);

    expect(world.store.charge(CHARGE_A)).toMatchObject({ status: 'paid', attempts: 1 });
    expect(world.store.charge(CHARGE_B)).toMatchObject({
      status: 'action_required',
      askedAt: T0,
      payBy: at(72),
      nextReminderAt: at(24),
    });
    expect(world.store.charge(CHARGE_B).payTokenHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(world.announcer.due).toEqual([
      { chargeId: CHARGE_B, token: expect.any(String), declined: false },
    ]);
    expect(world.announcer.receipts).toEqual([CHARGE_A]);
    // CHARGE_B is still open, so the settlement is still collecting.
    expect(world.store.settlement().status).toBe('collecting');
    expect(world.announcer.kinds()).toContain('collecting');
  });

  it('skips a notice for a charge that vanished after the commit', async () => {
    const world = build();
    world.connect.payable();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow({ payerUserId: null }));
    const find = world.store.findCharge.bind(world.store);
    world.store.findCharge = async (id: string) =>
      world.store.settlement().status === 'collecting' ? null : find(id);

    await world.service.chargeDue(SETTLEMENT, null, T0);
    expect(world.announcer.due).toHaveLength(0);
  });
});

describe('a saved-card attempt', () => {
  it('does nothing for a charge that is not processing, or whose settlement is gone', async () => {
    const world = build();
    await world.service.attemptSavedCard(CHARGE_A, T0);
    world.store.putCharge(chargeRow({ status: 'processing' }));
    await world.service.attemptSavedCard(CHARGE_A, T0);
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('asks through a link when the card was removed in the meantime', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(chargeRow({ status: 'processing', attempts: 1 }));

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'no_saved_method',
    });
  });

  it('retries later when the attempt could not be recorded', async () => {
    const world = build();
    processing(world);
    world.ledger.failRecord = true;

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({
      status: 'processing',
      nextRetryAt: T0,
      lastFailureCode: 'provider_unavailable',
    });
  });

  it('asks through the link once the provider has failed as often as allowed', async () => {
    const world = build();
    processing(world, { attempts: 3 });
    world.billing.failCustomer = true;

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'provider_unavailable',
      nextRetryAt: null,
    });
  });

  it('turns a decline into a request to pay, citing the intent Stripe left behind', async () => {
    const world = build();
    processing(world, { feeScheduleId: 'fee-row' });
    world.stripe.declineNextWith('authentication_required');

    await world.service.attemptSavedCard(CHARGE_A, T0);

    const [record] = world.ledger.recorded;
    expect(record).toMatchObject({ feeScheduleId: 'fee-row', status: 'pending' });
    const txn = [...world.ledger.rows.values()][0];
    expect(txn).toMatchObject({ status: 'failed', providerRef: expect.stringMatching(/^pi_/u) });
    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'authentication_required',
      // Retry 1 is 24h after the ask, inside a 72h window.
      nextRetryAt: at(24),
    });
    expect(world.announcer.due).toEqual([
      { chargeId: CHARGE_A, token: expect.any(String), declined: true },
    ]);
    expect(world.store.transitions.at(-1)).toMatchObject({ reason: 'declined' });
  });

  it('keeps going when the declined intent cannot be cited', async () => {
    const world = build();
    processing(world, { attempts: 3 });
    world.stripe.declineNext();
    world.ledger.failAttach = true;

    await world.service.attemptSavedCard(CHARGE_A, T0);

    // Out of attempts: no retry is scheduled.
    expect(world.store.charge()).toMatchObject({ status: 'action_required', nextRetryAt: null });
  });

  it('uses the decline code, then the card_declined default, when Stripe names no code', async () => {
    const world = build();
    processing(world);
    world.stripe.createPaymentIntent = async () => {
      throw new StripeCallError(
        'paymentIntents.create',
        'declined',
        'card_declined',
        'do_not_honor',
      );
    };
    await world.service.attemptSavedCard(CHARGE_A, T0);
    expect(world.store.charge().lastFailureCode).toBe('do_not_honor');

    const other = build();
    processing(other);
    other.stripe.createPaymentIntent = async () => {
      throw new StripeCallError('paymentIntents.create', 'declined', 'card_declined');
    };
    await other.service.attemptSavedCard(CHARGE_A, T0);
    expect(other.store.charge().lastFailureCode).toBe('card_declined');
  });

  it('fails the row and tries again later when Stripe did not answer', async () => {
    const world = build();
    processing(world);
    world.stripe.createPaymentIntent = async () => {
      throw new Error('socket hang up');
    };

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect([...world.ledger.rows.values()][0]?.status).toBe('failed');
    expect(world.store.charge()).toMatchObject({ status: 'processing', nextRetryAt: T0 });
  });

  it('leaves a bank debit processing for its webhook', async () => {
    const world = build();
    processing(world);
    const create = world.stripe.createPaymentIntent.bind(world.stripe);
    world.stripe.createPaymentIntent = async (args) => ({
      ...(await create(args)),
      status: 'processing',
    });

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect(world.store.charge().status).toBe('processing');
    expect([...world.ledger.rows.values()][0]).toMatchObject({ status: 'pending' });
  });

  it('cancels an intent that needs the payer, and asks them through the link', async () => {
    const world = build();
    processing(world);
    const create = world.stripe.createPaymentIntent.bind(world.stripe);
    world.stripe.createPaymentIntent = async (args) => ({
      ...(await create(args)),
      status: 'requires_action',
    });
    world.stripe.cancelPaymentIntent = async () => {
      throw new Error('already gone');
    };

    await world.service.attemptSavedCard(CHARGE_A, T0);

    expect([...world.ledger.rows.values()][0]?.status).toBe('cancelled');
    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'authentication_required',
    });
  });
});

describe('asking a payer to pay', () => {
  it('does nothing for a charge that is not processing, or with no settlement', async () => {
    const world = build();
    await world.service.toActionRequired(CHARGE_A, 'x', false, T0);
    world.store.putCharge(chargeRow({ status: 'processing' }));
    await world.service.toActionRequired(CHARGE_A, 'x', false, T0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('does nothing when the charge moved before the lock', async () => {
    const world = build();
    processing(world);
    const lock = world.store.lockCharges.bind(world.store);
    world.store.lockCharges = async (manager: unknown, id: string) =>
      (await lock(manager, id)).map((row) => Object.assign({}, row, { status: 'paid' as const }));

    await world.service.toActionRequired(CHARGE_A, 'x', false, T0);
    expect(world.announcer.due).toHaveLength(0);
  });

  it('keeps the first window and schedules no retry for a payer with no account', async () => {
    const world = build();
    processing(world, { payerUserId: null, askedAt: at(-10), payBy: at(62), remindersSent: 1 });

    await world.service.toActionRequired(CHARGE_A, 'canceled', false, T0);

    expect(world.store.charge()).toMatchObject({
      askedAt: at(-10),
      payBy: at(62),
      nextRetryAt: null,
      // The second reminder (60h) is still before the window closes.
      nextReminderAt: at(50),
    });
    expect(world.store.transitions.at(-1)).toMatchObject({ reason: 'canceled' });
  });

  it('schedules no retry that would land after the window closes', async () => {
    const world = build();
    world.config.set('settlement.payment_window_hours', 12);
    processing(world);

    await world.service.toActionRequired(CHARGE_A, 'card_declined', true, T0);
    expect(world.store.charge()).toMatchObject({ nextRetryAt: null, nextReminderAt: null });
  });

  it('sends nothing when the charge disappeared after the commit', async () => {
    const world = build();
    processing(world);
    const find = world.store.findCharge.bind(world.store);
    world.store.findCharge = async (id: string) => {
      const row = await find(id);
      return row?.status === 'action_required' ? null : row;
    };

    await world.service.toActionRequired(CHARGE_A, 'x', false, T0);
    expect(world.announcer.due).toHaveLength(0);
  });
});

describe('the money arrived', () => {
  it('ignores a payment that is not a settlement’s, or for a charge that is gone', async () => {
    const world = build();
    world.ledger.row({ id: 'plain' });
    await world.service.paymentSucceeded('plain', T0);
    const txn = paymentFor(world);
    await world.service.paymentSucceeded(txn.id, T0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('ignores a charge whose settlement vanished under the lock', async () => {
    const world = build();
    world.store.putCharge(chargeRow({ status: 'action_required' }));
    const txn = paymentFor(world);
    await world.service.paymentSucceeded(txn.id, T0);
    expect(world.store.charge().status).toBe('action_required');
  });

  it('pays the share, cancels a superseded intent, records the lag and completes', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    const old = world.ledger.row({ id: 'old-link', providerRef: 'pi_old' });
    world.stripe.paymentIntents.set('pi_old', {
      id: 'pi_old',
      status: 'requires_payment_method',
      clientSecret: 's',
      amount: 5_000,
    });
    world.store.putCharge(chargeRow({ status: 'action_required', transactionId: old.id }));
    const txn = paymentFor(world);

    await world.service.paymentSucceeded(txn.id, T0);

    expect(world.store.charge()).toMatchObject({
      status: 'paid',
      transactionId: txn.id,
      paidAt: T0,
    });
    expect(world.ledger.rows.get('old-link')?.status).toBe('cancelled');
    expect(world.metrics.lags).toEqual([{ stage: 'charged', seconds: 48 * 3_600 }]);
    expect(world.announcer.receipts).toEqual([CHARGE_A]);
    expect(world.store.settlement().status).toBe('collected');
    expect(world.scheduler.payouts).toHaveLength(1);
  });

  it('does nothing on a replay of the payment that paid the share', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    const txn = paymentFor(world);
    world.store.putCharge(chargeRow({ status: 'paid', transactionId: txn.id, paidAt: T0 }));

    await world.service.paymentSucceeded(txn.id, T0);
    expect(world.refunds.issued).toHaveLength(0);
  });

  it('returns money that arrived for a share no longer open, and survives a failed refund', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'cancelled' }));
    world.store.putCharge(chargeRow({ status: 'cancelled' }));
    const txn = paymentFor(world);

    await world.service.paymentSucceeded(txn.id, T0);
    expect(world.refunds.issued).toEqual([
      expect.objectContaining({
        transactionId: txn.id,
        reason: 'duplicate',
        idempotencyKey: `settlement-stray:${txn.id}`,
      }),
    ]);

    world.refunds.fail = true;
    await expect(world.service.paymentSucceeded(txn.id, T0)).resolves.toBeUndefined();
  });

  it('falls back to the locked row when the paid charge cannot be re-read', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(chargeRow({ status: 'action_required' }));
    const txn = paymentFor(world);
    const find = world.store.findCharge.bind(world.store);
    world.store.findCharge = async (id: string) => {
      const row = await find(id);
      return row?.status === 'paid' ? null : row;
    };

    await world.service.paymentSucceeded(txn.id, T0);
    expect(world.announcer.receipts).toEqual([CHARGE_A]);
  });
});

describe('a failed or cancelled payment', () => {
  it('ignores a payment that is not a settlement’s', async () => {
    const world = build();
    const plain = world.ledger.row({ id: 'plain' });
    await world.service.paymentFailed(plain, 'card_declined', T0);
    await world.service.paymentCanceled(plain, T0);
    expect(world.ledger.advanced.map((entry) => entry.to)).toEqual(['cancelled']);
  });

  it('only keeps the code of a pay-link failure, leaving the intent open', async () => {
    const world = build();
    world.store.putCharge(chargeRow({ status: 'action_required' }));
    const txn = paymentFor(world, CHARGE_A, 'client');

    await world.service.paymentFailed(txn, 'x'.repeat(150), T0);

    expect(world.store.charge().lastFailureCode).toHaveLength(100);
    expect(world.ledger.advanced).toHaveLength(0);
  });

  it('fails an off-session attempt and asks the payer, if it is still the charge’s attempt', async () => {
    const world = build();
    processing(world);
    const txn = paymentFor(world);
    await world.service.paymentFailed(txn, 'insufficient_funds', T0);
    // The charge cites no transaction, so it is not this attempt's.
    expect(world.store.charge().status).toBe('processing');

    await world.store.patchCharge({}, CHARGE_A, { transactionId: txn.id });
    await world.service.paymentFailed(txn, 'insufficient_funds', T0);
    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'insufficient_funds',
    });
  });

  it('turns a cancelled off-session attempt into a link, and leaves a client one alone', async () => {
    const world = build();
    processing(world);
    const client = paymentFor(world, CHARGE_A, 'client');
    await world.service.paymentCanceled(client, T0);
    expect(world.store.charge().status).toBe('processing');

    const txn = paymentFor(world);
    await world.service.paymentCanceled(txn, T0);
    expect(world.store.charge().status).toBe('processing');

    await world.store.patchCharge({}, CHARGE_A, { transactionId: txn.id });
    await world.service.paymentCanceled(txn, T0);
    expect(world.store.charge()).toMatchObject({
      status: 'action_required',
      lastFailureCode: 'canceled',
    });
  });
});

describe('completing', () => {
  it('waits while anything is open, and completes only a collecting settlement', async () => {
    const world = build();
    await world.service.maybeComplete(SETTLEMENT, T0);

    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(chargeRow({ status: 'action_required' }));
    await world.service.maybeComplete(SETTLEMENT, T0);
    expect(world.store.settlement().status).toBe('collecting');

    await world.store.patchCharge({}, CHARGE_A, { status: 'unpaid' });
    await world.service.maybeComplete(SETTLEMENT, T0);
    expect(world.store.settlement().status).toBe('collected');
    expect(world.announcer.kinds()).toEqual(['collected']);
  });
});

describe('the sweep of one charge', () => {
  it('does nothing for a missing charge or one with nothing due', async () => {
    const world = build();
    await world.service.sweepCharge(CHARGE_A, T0);
    world.store.putCharge(chargeRow({ status: 'action_required', payBy: at(1) }));
    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.store.transitions).toHaveLength(0);
  });

  it('records a share unpaid when its window closed, cancelling its open intent', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    const open = world.ledger.row({ id: 'link', providerRef: null });
    world.store.putCharge(
      chargeRow({ status: 'action_required', payBy: at(-1), transactionId: open.id }),
    );

    await world.service.sweepCharge(CHARGE_A, T0);

    expect(world.store.charge().status).toBe('unpaid');
    expect(world.ledger.rows.get('link')?.status).toBe('cancelled');
    expect(world.announcer.changes).toContainEqual({
      id: SETTLEMENT,
      change: 'charge_unpaid',
      chargeId: CHARGE_A,
    });
    expect(world.store.settlement().status).toBe('collected');
  });

  it('records unpaid without an intent to cancel, and re-checks the window under the lock', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(chargeRow({ status: 'action_required', payBy: at(-1) }));
    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.store.charge().status).toBe('unpaid');

    const late = build();
    late.store.put(settlementRow({ status: 'collecting' }));
    late.store.putCharge(chargeRow({ status: 'action_required', payBy: at(-1) }));
    const lock = late.store.lockCharges.bind(late.store);
    late.store.lockCharges = async (manager: unknown, id: string) =>
      (await lock(manager, id)).map((row) => Object.assign({}, row, { payBy: at(5) }));
    await late.service.sweepCharge(CHARGE_A, T0);
    expect(late.store.charge().status).toBe('action_required');
  });

  it('retries a processing charge whose provider failed', async () => {
    const world = build();
    processing(world, { nextRetryAt: at(-1) });

    await world.service.sweepCharge(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({ status: 'paid', attempts: 2 });
  });

  it('retries a declined card while no link payment is open and attempts remain', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(
      chargeRow({ status: 'action_required', nextRetryAt: at(-1), attempts: 1, payBy: at(40) }),
    );
    world.billing.methods.set(PAYER, 'pm_card');

    await world.service.sweepCharge(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({ status: 'paid', attempts: 2 });
    expect(world.store.transitions.map((entry) => entry.reason)).toContain('retry');
  });

  it('drops the retry while the payer is paying through the link, or out of attempts', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    const link = world.ledger.row({ id: 'link', status: 'requires_action' });
    world.store.putCharge(
      chargeRow({
        status: 'action_required',
        nextRetryAt: at(-1),
        attempts: 1,
        payBy: at(40),
        transactionId: link.id,
      }),
    );
    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.store.charge()).toMatchObject({ status: 'action_required', nextRetryAt: null });

    const spent = build();
    spent.store.put(settlementRow({ status: 'collecting' }));
    spent.ledger.row({ id: 'failed', status: 'failed' });
    spent.store.putCharge(
      chargeRow({
        status: 'action_required',
        nextRetryAt: at(-1),
        attempts: 3,
        payBy: at(40),
        transactionId: 'failed',
      }),
    );
    await spent.service.sweepCharge(CHARGE_A, T0);
    expect(spent.store.charge()).toMatchObject({ status: 'action_required', nextRetryAt: null });
  });

  it('does not retry a charge that moved or lost its retry under the lock', async () => {
    const world = build();
    processing(world, { nextRetryAt: at(-1) });
    const lock = world.store.lockCharges.bind(world.store);
    world.store.lockCharges = async (manager: unknown, id: string) =>
      (await lock(manager, id)).map((row) => Object.assign({}, row, { nextRetryAt: null }));

    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('does not retry for a settlement that is gone', async () => {
    const world = build();
    world.store.putCharge(chargeRow({ status: 'processing', nextRetryAt: at(-1) }));
    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('sends a reminder with a fresh link and schedules the next', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(
      chargeRow({
        status: 'action_required',
        askedAt: at(-24),
        payBy: at(48),
        nextReminderAt: at(0),
        payTokenHash: 'old',
      }),
    );

    await world.service.sweepCharge(CHARGE_A, T0);

    expect(world.store.charge()).toMatchObject({ remindersSent: 1, nextReminderAt: at(36) });
    expect(world.store.charge().payTokenHash).not.toBe('old');
    expect(world.announcer.due).toEqual([
      { chargeId: CHARGE_A, token: expect.any(String), declined: false },
    ]);
  });

  it('sends no reminder that is no longer due under the lock, or without a settlement', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.putCharge(
      chargeRow({ status: 'action_required', askedAt: null, payBy: at(48), nextReminderAt: at(0) }),
    );
    await world.service.sweepCharge(CHARGE_A, T0);
    expect(world.announcer.due).toHaveLength(0);

    const orphan = build();
    orphan.store.putCharge(
      chargeRow({
        status: 'action_required',
        askedAt: at(-24),
        payBy: at(48),
        nextReminderAt: at(0),
      }),
    );
    await orphan.service.sweepCharge(CHARGE_A, T0);
    expect(orphan.announcer.due).toHaveLength(0);
  });
});

describe('holds', () => {
  it('holds an open settlement once, and never a closed one', async () => {
    const world = build();
    world.store.put(settlementRow());
    expect(await world.service.hold({} as never, world.store.settlement(), 'dispute')).toBe(true);
    expect(await world.service.hold({} as never, world.store.settlement(), 'dispute')).toBe(false);
    expect(
      await world.service.hold({} as never, settlementRow({ status: 'paid_out' }), 'dispute'),
    ).toBe(false);
  });

  it('refuses to release what does not exist, is not held, or has a dispute open', async () => {
    const world = build();
    const admin = { type: 'admin' as const, id: ORGANIZER };
    await expect(world.service.releaseHold(SETTLEMENT, admin, T0)).rejects.toMatchObject({
      reason: 'not_found',
    });

    world.store.put(settlementRow({ status: 'on_hold', heldFrom: null }));
    await expect(world.service.releaseHold(SETTLEMENT, admin, T0)).rejects.toMatchObject({
      reason: 'not_allowed',
    });

    world.store.put(
      settlementRow({ status: 'on_hold', heldFrom: 'collected', holdReason: 'dispute' }),
    );
    world.store.putCharge(chargeRow({ status: 'disputed' }));
    await expect(world.service.releaseHold(SETTLEMENT, admin, T0)).rejects.toBeInstanceOf(
      SettlementRejectedError,
    );
  });

  it('releases to collected, audits an administrator and schedules the payout', async () => {
    const world = build();
    world.store.put(
      settlementRow({ status: 'on_hold', heldFrom: 'collected', holdReason: 'venue_not_payable' }),
    );

    const row = await world.service.releaseHold(SETTLEMENT, { type: 'admin', id: ORGANIZER }, T0);

    expect(row).toMatchObject({ status: 'collected', holdReason: null, heldFrom: null });
    expect(world.audit.records).toEqual([
      expect.objectContaining({ action: 'settlement.release_hold', actorId: ORGANIZER }),
    ]);
    expect(world.announcer.kinds()).toEqual(['released']);
    expect(world.scheduler.payouts).toHaveLength(1);
  });

  it('re-drives a released collecting settlement to completion, and a scheduled one to its charge', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'on_hold', heldFrom: 'collecting' }));
    world.store.putCharge(chargeRow({ status: 'paid' }));
    await world.service.releaseHold(SETTLEMENT, { type: 'system', id: null }, T0);
    expect(world.store.settlement().status).toBe('collected');
    expect(world.audit.records).toHaveLength(0);

    const scheduled = build();
    scheduled.store.put(settlementRow({ status: 'on_hold', heldFrom: 'scheduled' }));
    scheduled.stripe.configured = false;
    await scheduled.service.releaseHold(SETTLEMENT, { type: 'admin', id: null }, T0);
    expect(scheduled.store.settlement().status).toBe('scheduled');
  });

  it('answers the released row when it cannot be re-read', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'on_hold', heldFrom: 'paid_out' }));
    const find = world.store.findById.bind(world.store);
    let reads = 0;
    world.store.findById = async (id: string) => {
      reads += 1;
      return reads > 0 && world.store.settlement().status === 'paid_out' ? null : find(id);
    };

    expect(
      await world.service.releaseHold(SETTLEMENT, { type: 'system', id: null }, T0),
    ).toMatchObject({ status: 'paid_out' });
  });
});

describe('disputes', () => {
  it('ignores a dispute on anything that is not a settlement charge', async () => {
    const world = build();
    world.ledger.row({ id: 'plain' });
    await world.service.disputeOpened('plain', 'dp_1');
    const txn = paymentFor(world);
    await world.service.disputeOpened(txn.id, 'dp_1');
    expect(world.filed).toHaveLength(0);
  });

  it('ignores a charge whose settlement is gone under the lock', async () => {
    const world = build();
    world.store.putCharge(chargeRow({ status: 'paid' }));
    const txn = paymentFor(world);
    await world.service.disputeOpened(txn.id, 'dp_1');
    expect(world.filed).toHaveLength(0);
  });

  it('disputes the charge, holds the settlement and files a case', async () => {
    const world = build({ trust: true });
    world.store.put(settlementRow({ status: 'collected', decidedByRps: true }));
    world.store.putCharge(chargeRow({ status: 'paid' }));
    const txn = paymentFor(world);

    await world.service.disputeOpened(txn.id, 'dp_1');

    expect(world.store.charge().status).toBe('disputed');
    expect(world.store.settlement()).toMatchObject({ status: 'on_hold', holdReason: 'dispute' });
    expect(world.metrics.payouts).toEqual(['held']);
    expect(world.filed).toEqual([
      expect.objectContaining({
        entityType: 'event',
        entityId: EVENT,
        reason: 'payment_dispute',
        detector: 'commerce.rps_loser_dispute',
      }),
    ]);
  });

  it('files a case even when the venue was already paid, under the settlement detector', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'paid_out' }));
    world.store.putCharge(chargeRow({ status: 'refunded' }));
    const txn = paymentFor(world);

    await world.service.disputeOpened(txn.id, 'dp_2');

    expect(world.store.charge().status).toBe('refunded');
    expect(world.announcer.changes).toHaveLength(0);
    expect(world.filed).toEqual([
      expect.objectContaining({ detector: 'commerce.settlement_dispute' }),
    ]);
  });

  it('files nothing without trust, and survives trust failing', async () => {
    const world = build({ trust: false });
    world.store.put(settlementRow({ status: 'collected' }));
    world.store.putCharge(chargeRow({ status: 'paid' }));
    await world.service.disputeOpened(paymentFor(world).id, 'dp_1');
    expect(world.store.charge().status).toBe('disputed');

    const failing = build({ trustFails: true });
    failing.store.put(settlementRow({ status: 'collected' }));
    failing.store.putCharge(chargeRow({ status: 'paid' }));
    await expect(
      failing.service.disputeOpened(paymentFor(failing).id, 'dp_1'),
    ).resolves.toBeUndefined();
  });

  it('stands a won charge again and releases the hold once no dispute is left', async () => {
    const world = build();
    world.store.put(
      settlementRow({ status: 'on_hold', heldFrom: 'collected', holdReason: 'dispute' }),
    );
    world.store.putCharge(chargeRow({ status: 'disputed' }));
    const txn = paymentFor(world);

    await world.service.disputeClosed(txn.id, true, T0);

    expect(world.store.charge().status).toBe('paid');
    expect(world.store.settlement().status).toBe('collected');
  });

  it('ends a lost charge and keeps the hold while another dispute is open', async () => {
    const world = build();
    world.store.put(
      settlementRow({ status: 'on_hold', heldFrom: 'collected', holdReason: 'dispute' }),
    );
    world.store.putCharge(
      chargeRow({ status: 'disputed' }),
      chargeRow({ id: CHARGE_B, status: 'disputed' }),
    );
    const txn = paymentFor(world);

    await world.service.disputeClosed(txn.id, false, T0);

    expect(world.store.charge().status).toBe('charged_back');
    expect(world.store.settlement().status).toBe('on_hold');
  });

  it('ignores a close for something that is not a disputed settlement charge', async () => {
    const world = build();
    world.ledger.row({ id: 'plain' });
    await world.service.disputeClosed('plain', true, T0);
    const txn = paymentFor(world);
    await world.service.disputeClosed(txn.id, true, T0);
    world.store.put(settlementRow({ status: 'collected' }));
    world.store.putCharge(chargeRow({ status: 'paid' }));
    await world.service.disputeClosed(txn.id, true, T0);
    expect(world.store.transitions).toHaveLength(0);
  });
});

describe('a moved event', () => {
  it('ignores a settlement that is gone or closed, and terms that are gone', async () => {
    const world = build();
    await world.service.eventRescheduled(EVENT, T0);
    world.store.put(settlementRow({ status: 'paid_out' }));
    await world.service.eventRescheduled(EVENT, T0);
    world.store.put(settlementRow());
    await world.service.eventRescheduled(EVENT, T0);
    expect(world.scheduler.charges).toHaveLength(0);
  });

  it('changes nothing when neither instant moves', async () => {
    const world = build();
    world.store.put(settlementRow({ chargeDueAt: at(-48), payoutDueAt: at(26) }));
    world.costShare.terms = termsOf();

    await world.service.eventRescheduled(EVENT, T0);
    expect(world.scheduler.charges).toHaveLength(0);
  });

  it('moves a scheduled settlement’s charge time with a T-24h policy', async () => {
    const world = build();
    world.store.put(settlementRow({ chargePolicy: 'T-24h', chargeDueAt: at(0) }));
    world.costShare.terms = termsOf({ startsAt: at(48), durationMin: null });

    await world.service.eventRescheduled(EVENT, T0);

    expect(world.store.settlement()).toMatchObject({
      chargeDueAt: at(24),
      payoutDueAt: at(48),
      eventStartsAt: at(48),
      eventEndsAt: null,
    });
    expect(world.scheduler.charges).toEqual([{ id: SETTLEMENT, at: at(24) }]);
  });

  it('moves only the payout of a collected settlement', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collected' }));
    world.costShare.terms = termsOf({ startsAt: at(100), durationMin: 60 });

    await world.service.eventRescheduled(EVENT, T0);

    expect(world.store.settlement()).toMatchObject({ chargeDueAt: at(-1), payoutDueAt: at(101) });
    expect(world.scheduler.payouts).toEqual([{ id: SETTLEMENT, at: at(101) }]);
    expect(world.scheduler.charges).toHaveLength(0);
  });

  it('moves nothing when the settlement vanished under the lock', async () => {
    const world = build();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.costShare.terms = termsOf({ startsAt: at(100) });
    world.store.lockSettlement = async () => null;

    await world.service.eventRescheduled(EVENT, T0);
    expect(world.store.settlement().payoutDueAt).toEqual(at(26));
  });
});

describe('the sweep', () => {
  it('charges, releases payable holds, works charges and completes, surviving each failure', async () => {
    const world = build();
    world.connect.payable();
    world.store.put(settlementRow({ status: 'collecting' }));
    world.store.dueCharge = [settlementRow({ id: 'gone' })];
    world.store.held = [
      settlementRow({ id: 'unpayable', venueBusinessId: null }),
      settlementRow({ id: 'missing-hold' }),
    ];
    world.store.workDue = [chargeRow({ id: 'missing-charge' })];
    world.store.collectingIds = [SETTLEMENT];
    world.store.findCharge = async () => {
      throw new Error('db blip');
    };

    expect(await world.service.sweep(T0, 10)).toBe(4);
    expect(world.store.settlement().status).toBe('collected');
  });
});

describe('small reads', () => {
  it('answers a title, or null when the terms cannot be read', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    expect(await world.service.titleOf(EVENT)).toBe('Friday dinner');
    world.costShare.terms = undefined;
    expect(await world.service.titleOf(EVENT)).toBeNull();
    world.costShare.failTerms = true;
    expect(await world.service.titleOf(EVENT)).toBeNull();
  });

  it('cancels only an open intent, and leaves the row when Stripe refuses', async () => {
    const world = build();
    await world.service.cancelOpenIntent('missing');
    world.ledger.row({ id: 'done', status: 'succeeded' });
    await world.service.cancelOpenIntent('done');
    world.ledger.row({ id: 'refused', providerRef: 'pi_x' });
    world.stripe.paymentIntents.set('pi_x', {
      id: 'pi_x',
      status: 'succeeded',
      clientSecret: 's',
      amount: 1,
    });
    await world.service.cancelOpenIntent('refused');

    expect(world.ledger.rows.get('done')?.status).toBe('succeeded');
    expect(world.ledger.rows.get('refused')?.status).toBe('pending');
  });
});
